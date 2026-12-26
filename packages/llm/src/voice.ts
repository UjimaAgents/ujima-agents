import WebSocket from 'ws';

/** The voices that every OpenAI voice service knows, so an agent sounds the same on every call. */
export const VOICES = ['Marin', 'Cedar', 'Ash', 'Coral', 'Ballad', 'Echo', 'Sage', 'Shimmer', 'Verse', 'Alloy'] as const;

/** The models that hold a conversation, by the kind of their provider. The first one is the best choice. */
export const VOICE_MODELS = [
  { provider: 'openai', model: 'gpt-live-1.2', name: 'GPT-Live 1.2', centsPerMinute: 5 },
  { provider: 'openai', model: 'gpt-realtime-2.1-mini', name: 'GPT-Realtime 2.1 mini', centsPerMinute: 2 },
] as const;

const OPENAI_URL = 'https://api.openai.com/v1';
/** Transcribes a call with a channel, where agents answer by themselves. */
const LISTENER = { model: 'gpt-realtime-2.1-mini', transcription: 'gpt-4o-transcribe', centsPerMinute: 0.6 };
const SPEAKER = { model: 'gpt-4o-mini-tts', centsPerCharacter: 0.0015 };
/** US cents per token of gpt-realtime-2.1-mini. */
const REALTIME_CENTS = { textIn: 6e-5, audioIn: 1e-3, cached: 3e-5, textOut: 2.4e-4, audioOut: 2e-3 };

const REQUEST_TIMEOUT_MS = 15_000;
const CONNECT_TIMEOUT_MS = 5_000;
const CONNECT_ATTEMPTS = 5;
/** How long the provider has to confirm the end of a call. */
const CLOSE_TIMEOUT_MS = 2_000;

export interface VoiceAccount {
  key: string;
  baseUrl?: string;
}

export interface VoiceEvents {
  /**
   * The person says something. OpenAI Live sends parts as they come. The other models say that the person starts,
   * with an empty text, and send the `whole` text when the person stops.
   */
  heard(text: string, whole: boolean): void;
  /** The voice says something. */
  said(text: string): void;
  /** The voice hands over work. OpenAI Live gives no text: the words of the person are the request. */
  task(id: string, request?: string): void;
  /** What the call cost so far, in US cents. */
  cost(cents: number): void;
  /** Comes once. `dropped` when nobody asked for the end. */
  closed(dropped: boolean): void;
}

export interface VoiceCall {
  /** The WebRTC answer for the browser. */
  answer: string;
  /** Makes the voice say this in its own words. */
  tell(text: string, taskId?: string): void;
  close(): void;
}

export interface VoiceCallInput {
  account: VoiceAccount;
  model: string;
  voice: string;
  instructions: string;
  /** What to do as soon as the person is there. */
  opening: string;
  history: { from: 'person' | 'agent'; text: string }[];
  offer: string;
  events: VoiceEvents;
}

type ServerEvent = { type?: string; event_id?: string } & Record<string, unknown>;

const urlOf = ({ baseUrl }: VoiceAccount) => (baseUrl ?? OPENAI_URL).replace(/\/$/, '');

async function post({ account, path, body }: { account: VoiceAccount; path: string; body: object }) {
  const form = body instanceof FormData;
  const response = await fetch(`${urlOf(account)}${path}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${account.key}`, ...(form ? {} : { 'Content-Type': 'application/json' }) },
    body: form ? body : JSON.stringify(body),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (response.ok) return response;
  const text = await response.text().catch(() => '');
  let message = text;
  try {
    message = (JSON.parse(text) as { error?: { message?: string } }).error?.message ?? text;
  } catch {
    // The body is not JSON, so it is the message.
  }
  throw Object.assign(new Error(message || `HTTP ${response.status}`), { statusCode: response.status });
}

/**
 * The daemon's own connection to a call. The sound goes between the browser and the provider, and the daemon
 * reads along here, so the browser needs no key.
 */
function attach(account: VoiceAccount, path: string, onEvent: (event: ServerEvent) => void, events: VoiceEvents) {
  let socket: WebSocket | undefined;
  let over = false;
  let asked = false;
  let retry: ReturnType<typeof setTimeout> | undefined;
  const waiting: string[] = [];
  const seen = new Set<string>();

  const finish = () => {
    if (over) return;
    over = true;
    clearTimeout(retry);
    socket?.close();
    events.closed(!asked);
  };
  const connect = (attempt: number) => {
    let opened = false;
    const next = new WebSocket(`${urlOf(account).replace(/^http/, 'ws')}${path}`, {
      headers: { Authorization: `Bearer ${account.key}` },
      handshakeTimeout: CONNECT_TIMEOUT_MS,
    });
    socket = next;
    next.on('open', () => {
      opened = true;
      for (const text of waiting.splice(0)) next.send(text);
    });
    next.on('message', (data: WebSocket.RawData) => {
      let event: ServerEvent;
      try {
        event = JSON.parse((data as Buffer).toString()) as ServerEvent;
      } catch {
        return;
      }
      // A connection starts with the events of the last seconds again.
      if (event.event_id && seen.has(event.event_id)) return;
      if (event.event_id) seen.add(event.event_id);
      if (!over) onEvent(event);
    });
    // "close" always follows, also when no connection was made.
    next.on('error', () => undefined);
    next.on('close', () => {
      // The call can need a moment until it accepts a second connection.
      if (!opened && !over && !asked && attempt < CONNECT_ATTEMPTS) {
        retry = setTimeout(() => connect(attempt + 1), 200 * 2 ** attempt);
      } else finish();
    });
  };
  connect(1);

  return {
    send(event: object) {
      const text = JSON.stringify(event);
      if (socket?.readyState === WebSocket.OPEN) socket.send(text);
      else if (!over) waiting.push(text);
    },
    finish,
    /** Ends the call after `farewell` reached the provider. */
    close(farewell: () => void) {
      if (over || asked) return;
      asked = true;
      farewell();
      setTimeout(finish, CLOSE_TIMEOUT_MS).unref();
    },
  };
}

/** A conversation with one agent. The voice talks by itself and hands work over. */
export function startVoiceCall(input: VoiceCallInput): Promise<VoiceCall> {
  return input.model.startsWith('gpt-live') ? startLive(input) : startRealtime(input);
}

async function startLive({ account, model, voice, instructions, opening, history, offer, events }: VoiceCallInput): Promise<VoiceCall> {
  const response = await post({
    account,
    path: '/live/sessions',
    body: {
      session: {
        model,
        instructions,
        input: [
          ...history.map(({ from, text }) =>
            from === 'person'
              ? { type: 'message', role: 'user', content: [{ type: 'input_text', text }] }
              : { type: 'message', role: 'assistant', content: [{ type: 'output_text', text }] },
          ),
          { type: 'message', role: 'developer', content: [{ type: 'input_text', text: opening }] },
        ],
        audio: { output: { voice: voice.toLowerCase() } },
        delegation: { type: 'client' },
        // The daemon steers the call. The page only carries the sound.
        client: { data_channel: { allowed_client_events: [], allowed_server_events: [] } },
      },
      transport: { type: 'webrtc', sdp: offer },
    },
  });
  const { session, transport } = (await response.json()) as { session: { id: string }; transport: { sdp: string } };
  const started = Date.now();
  const cost = (seconds: number | undefined) => {
    if (seconds !== undefined) events.cost((seconds / 60) * VOICE_MODELS[0].centsPerMinute);
  };
  const usage = (event: ServerEvent) => cost((event.usage as { seconds?: number } | undefined)?.seconds);
  const line = attach(account, `/live/sessions/${encodeURIComponent(session.id)}/attach`, (event) => {
    if (event.type === 'session.input_transcript.delta') events.heard(String(event.delta), false);
    else if (event.type === 'session.output_transcript.delta') events.said(String(event.delta));
    else if (event.type === 'session.delegation.created') events.task((event.delegation as { id: string }).id);
    else if (event.type === 'session.usage.updated') usage(event);
    else if (event.type === 'session.closed') {
      usage(event);
      line.finish();
    } else if (event.type === 'error') console.warn('voice: the provider refused an event', event.error);
  }, events);
  return {
    answer: transport.sdp,
    tell: (text, taskId) =>
      line.send({ type: 'session.commentary.append', delegation_id: taskId ?? null, content: text }),
    close: () => {
      // The provider counts the last seconds too late for the card in the chat.
      cost((Date.now() - started) / 1_000);
      line.close(() => line.send({ type: 'session.close' }));
    },
  };
}

async function openRealtime(account: VoiceAccount, offer: string, session: object) {
  const body = new FormData();
  body.set('sdp', offer);
  body.set('session', JSON.stringify({ type: 'realtime', ...session }));
  const response = await post({ account, path: '/realtime/calls', body });
  const id = response.headers.get('location')?.split('/').at(-1);
  if (!id) throw new Error('The provider did not name the call.');
  return { answer: await response.text(), id, path: `/realtime?call_id=${encodeURIComponent(id)}` };
}

/** The end of a Realtime call is a request. Its connection then closes by itself. */
const hangUp = (account: VoiceAccount, id: string) => () =>
  void post({ account, path: `/realtime/calls/${encodeURIComponent(id)}/hangup`, body: {} }).catch(() => undefined);

async function startRealtime({ account, model, voice, instructions, opening, history, offer, events }: VoiceCallInput): Promise<VoiceCall> {
  const { answer, id, path } = await openRealtime(account, offer, {
    model,
    instructions,
    audio: {
      input: {
        transcription: { model: 'gpt-4o-mini-transcribe' },
        turn_detection: { type: 'semantic_vad', create_response: true, interrupt_response: true },
      },
      output: { voice: voice.toLowerCase() },
    },
    tools: [
      {
        type: 'function',
        name: 'hand_over_work',
        description: 'Starts work that needs facts, files or tools. The result comes later. First say in a few words what you do.',
        parameters: {
          type: 'object',
          properties: { request: { type: 'string', description: 'What the person wants, complete, in the words of the person.' } },
          required: ['request'],
        },
      },
    ],
  });
  let cents = 0;
  let speaking = false;
  let more = false;
  // The provider refuses a new reply while another one goes on.
  const reply = () => {
    if (speaking) more = true;
    else line.send({ type: 'response.create' });
  };
  const message = (role: string, type: string, text: string) =>
    line.send({ type: 'conversation.item.create', item: { type: 'message', role, content: [{ type, text }] } });
  const line = attach(account, path, (event) => {
    if (event.type === 'input_audio_buffer.speech_started') events.heard('', false);
    else if (event.type === 'conversation.item.input_audio_transcription.completed') events.heard(String(event.transcript), true);
    else if (event.type === 'response.output_audio_transcript.delta') events.said(String(event.delta));
    else if (event.type === 'response.function_call_arguments.done') {
      let request: string | undefined;
      try {
        request = (JSON.parse(String(event.arguments)) as { request?: string }).request;
      } catch {
        // Then the words of the person are the request.
      }
      events.task(String(event.call_id), request);
    } else if (event.type === 'response.created') speaking = true;
    else if (event.type === 'response.done') {
      speaking = false;
      events.cost((cents += realtimeCents((event.response as { usage?: RealtimeUsage } | undefined)?.usage)));
      if (more) {
        more = false;
        reply();
      }
    } else if (event.type === 'error') console.warn('voice: the provider refused an event', event.error);
  }, events);
  for (const { from, text } of history) {
    message(from === 'person' ? 'user' : 'assistant', from === 'person' ? 'input_text' : 'output_text', text);
  }
  message('system', 'input_text', opening);
  reply();
  return {
    answer,
    tell(text, taskId) {
      if (taskId) line.send({ type: 'conversation.item.create', item: { type: 'function_call_output', call_id: taskId, output: text } });
      else message('system', 'input_text', `Say this to the person now, in your own words: ${text}`);
      reply();
    },
    close: () => line.close(hangUp(account, id)),
  };
}

interface TokenDetails {
  text_tokens?: number;
  audio_tokens?: number;
  cached_tokens?: number;
  cached_tokens_details?: TokenDetails;
}
interface RealtimeUsage {
  input_token_details?: TokenDetails;
  output_token_details?: TokenDetails;
}

function realtimeCents(usage: RealtimeUsage | undefined): number {
  const input = usage?.input_token_details ?? {};
  const cached = input.cached_tokens_details ?? {};
  const output = usage?.output_token_details ?? {};
  return (
    ((input.text_tokens ?? 0) - (cached.text_tokens ?? 0)) * REALTIME_CENTS.textIn +
    ((input.audio_tokens ?? 0) - (cached.audio_tokens ?? 0)) * REALTIME_CENTS.audioIn +
    (input.cached_tokens ?? 0) * REALTIME_CENTS.cached +
    (output.text_tokens ?? 0) * REALTIME_CENTS.textOut +
    (output.audio_tokens ?? 0) * REALTIME_CENTS.audioOut
  );
}

/** Only listens and writes down what the person says. Nothing answers here. */
export async function startListening(input: {
  account: VoiceAccount;
  /** Words that are hard to hear, such as names. */
  names: string[];
  offer: string;
  events: VoiceEvents;
}): Promise<VoiceCall> {
  const { account, names, offer, events } = input;
  const started = Date.now();
  const { answer, id, path } = await openRealtime(account, offer, {
    model: LISTENER.model,
    audio: {
      input: {
        transcription: { model: LISTENER.transcription, prompt: `A call with a team. Names: ${names.join(', ')}.` },
        turn_detection: { type: 'semantic_vad', create_response: false, interrupt_response: false },
      },
    },
  });
  const line = attach(account, path, (event) => {
    if (event.type === 'input_audio_buffer.speech_started') events.heard('', false);
    else if (event.type === 'conversation.item.input_audio_transcription.completed') {
      events.cost(((Date.now() - started) / 60_000) * LISTENER.centsPerMinute);
      events.heard(String(event.transcript), true);
    } else if (event.type === 'error') console.warn('voice: the provider refused an event', event.error);
  }, events);
  return { answer, tell: () => undefined, close: () => line.close(hangUp(account, id)) };
}

export const speechCents = (text: string) => text.length * SPEAKER.centsPerCharacter;

/** Reads a text aloud. The answer is MP3 and starts before the whole text is spoken. */
export async function readAloud(account: VoiceAccount, voice: string, text: string): Promise<Response> {
  return post({
    account,
    path: '/audio/speech',
    body: {
      model: SPEAKER.model,
      voice: voice.toLowerCase(),
      input: text,
      response_format: 'mp3',
      instructions: 'Talk like a friendly colleague on a call: natural, clear and calm.',
    },
  });
}
