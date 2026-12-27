import { openLine } from './line.js';
import { voicePrice } from './models.js';
import { REALTIME_TOOL, liveTalk, realtimeTalk } from './talk.js';
import type { ListenInput, VoiceAccount, VoiceCall, VoiceCallInput } from './types.js';

/*
 * OpenAI connects the browser itself, over WebRTC. The daemon opens the call with the key and reads along, so the
 * sound takes the shortest way and the browser needs no key.
 */

const OPENAI_URL = 'https://api.openai.com/v1';
/** Transcribes a call with a channel, where agents answer by themselves. */
const LISTENER = { model: 'gpt-realtime-2.1-mini', transcription: 'gpt-4o-transcribe', centsPerMinute: 0.6 };
const SPEAKER = { model: 'gpt-4o-mini-tts', centsPerCharacter: 0.0015 };
/** US cents per token. */
const MINI_CENTS = { textIn: 6e-5, audioIn: 1e-3, cached: 3e-5, textOut: 2.4e-4, audioOut: 2e-3 };
const FULL_CENTS = { textIn: 4e-4, audioIn: 3.2e-3, cached: 4e-5, textOut: 2.4e-3, audioOut: 6.4e-3 };

const REQUEST_TIMEOUT_MS = 15_000;
const CONNECT_ATTEMPTS = 5;

const urlOf = ({ baseUrl }: VoiceAccount) => (baseUrl ?? OPENAI_URL).replace(/\/$/, '');

/** The daemon's own connection to a call of the browser. */
const attach = (account: VoiceAccount, path: string) => ({
  url: `${urlOf(account).replace(/^http/, 'ws')}${path}`,
  headers: { Authorization: `Bearer ${account.key}` },
  attempts: CONNECT_ATTEMPTS,
});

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

/** A conversation with one agent. The voice talks by itself and hands work over. */
export const startCall = (input: VoiceCallInput): Promise<VoiceCall> =>
  input.model.startsWith('gpt-live') ? startLive(input) : startRealtime(input);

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
  const talk = liveTalk({ send: (event) => line.send(event), events, centsPerMinute: voicePrice('openai', model) });
  const line = openLine({
    ...attach(account, `/live/sessions/${encodeURIComponent(session.id)}/attach`),
    onEvent: (event) => talk.onEvent(event) && line.finish(),
    events,
  });
  return { answer: transport.sdp, tell: talk.tell, note: talk.note, close: () => line.close(talk.farewell) };
}

async function openRealtime(account: VoiceAccount, offer: string | undefined, session: object) {
  const body = new FormData();
  body.set('sdp', offer ?? '');
  body.set('session', JSON.stringify({ type: 'realtime', ...session }));
  const response = await post({ account, path: '/realtime/calls', body });
  const id = response.headers.get('location')?.split('/').at(-1);
  if (!id) throw new Error('The provider did not name the call.');
  return {
    answer: await response.text(),
    line: attach(account, `/realtime?call_id=${encodeURIComponent(id)}`),
    /** The end of a Realtime call is a request. Its connection then closes by itself. */
    hangUp: () =>
      void post({ account, path: `/realtime/calls/${encodeURIComponent(id)}/hangup`, body: {} }).catch(() => undefined),
  };
}

async function startRealtime({ account, model, voice, instructions, opening, history, offer, events }: VoiceCallInput): Promise<VoiceCall> {
  const { answer, line: connection, hangUp } = await openRealtime(account, offer, {
    model,
    instructions,
    audio: {
      input: {
        transcription: { model: 'gpt-4o-mini-transcribe' },
        turn_detection: { type: 'semantic_vad', create_response: true, interrupt_response: true },
      },
      output: { voice: voice.toLowerCase() },
    },
    tools: [REALTIME_TOOL],
  });
  let cents = 0;
  const talk = realtimeTalk({
    send: (event) => line.send(event),
    events,
    spent: (response) =>
      events.cost((cents += realtimeCents(model, (response as { usage?: RealtimeUsage } | undefined)?.usage))),
  });
  const line = openLine({ ...connection, onEvent: talk.onEvent, events });
  for (const { from, text } of history) {
    talk.message(from === 'person' ? 'user' : 'assistant', from === 'person' ? 'input_text' : 'output_text', text);
  }
  talk.ask(opening);
  return { answer, tell: talk.tell, note: talk.note, close: () => line.close(hangUp) };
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

function realtimeCents(model: string, usage: RealtimeUsage | undefined): number {
  const price = model.includes('mini') ? MINI_CENTS : FULL_CENTS;
  const input = usage?.input_token_details ?? {};
  const cached = input.cached_tokens_details ?? {};
  const output = usage?.output_token_details ?? {};
  return (
    ((input.text_tokens ?? 0) - (cached.text_tokens ?? 0)) * price.textIn +
    ((input.audio_tokens ?? 0) - (cached.audio_tokens ?? 0)) * price.audioIn +
    (input.cached_tokens ?? 0) * price.cached +
    (output.text_tokens ?? 0) * price.textOut +
    (output.audio_tokens ?? 0) * price.audioOut
  );
}

/** Only listens and writes down what the person says. Nothing answers here. */
export async function startListening({ account, names, offer, events }: ListenInput): Promise<VoiceCall> {
  const started = Date.now();
  const { answer, line: connection, hangUp } = await openRealtime(account, offer, {
    model: LISTENER.model,
    audio: {
      input: {
        transcription: { model: LISTENER.transcription, prompt: `A call with a team. Names: ${names.join(', ')}.` },
        turn_detection: { type: 'semantic_vad', create_response: false, interrupt_response: false },
      },
    },
  });
  let hearing = '';
  const line = openLine({
    ...connection,
    onEvent: (event) => {
      if (event.type === 'input_audio_buffer.speech_started') events.heard('', false);
      else if (event.type === 'conversation.item.input_audio_transcription.delta') events.hearing((hearing += String(event.delta ?? '')));
      else if (event.type === 'conversation.item.input_audio_transcription.completed') {
        events.cost(((Date.now() - started) / 60_000) * LISTENER.centsPerMinute);
        hearing = '';
        events.heard(String(event.transcript), true);
      }
    },
    events,
  });
  return { answer, tell: () => undefined, close: () => line.close(hangUp) };
}

/** Reads a text aloud. The answer is MP3 and starts before the whole text is spoken. */
export async function readAloud(account: VoiceAccount, voice: string, text: string, spent: (cents: number) => void): Promise<Response> {
  spent(text.length * SPEAKER.centsPerCharacter);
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
