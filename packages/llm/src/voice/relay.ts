import { randomUUID } from 'node:crypto';
import { getDefaultOpenAiCompatBaseUrl } from '../select.js';
import type { ProviderKind } from '../types.js';
import { openLine, refusalOf } from './line.js';
import { DEFAULT_VOICE, voicePrice } from './models.js';
import { REALTIME_TOOL, fromApp, liveTalk, readThis, realtimeTalk, sayThis, type Nudge } from './talk.js';
import { HAND_OVER, SAMPLE_RATE, isAudible, type ServerEvent, type VoiceAccount, type VoiceCall, type VoiceEvents } from './types.js';

/*
 * Calls whose sound goes through the daemon: browser, daemon, provider. These providers take a call only over a
 * WebSocket that needs the key, and the key stays on this side.
 */

export interface RelayInput {
  account: VoiceAccount;
  model: string;
  voice: string;
  instructions: string;
  events: VoiceEvents;
  /**
   * - `talk`: a conversation, which starts with `opening`.
   * - `listen`: nobody answers. `names` are words that are hard to hear.
   * - `read`: reads `opening` aloud.
   */
  job: 'talk' | 'listen' | 'read';
  opening: string;
  names?: string[];
  /** The words of the others come as text. */
  typed?: boolean;
  language?: string;
}

const GOOGLE_URL = 'https://generativelanguage.googleapis.com/v1beta';
const GOOGLE_LISTENER = 'gemini-transcribe-live-1';
/** It writes while the person talks. The other one only steps in when it is not there. */
const OPENROUTER_LISTENER = 'elevenlabs/scribe-v2-realtime';
const OPENROUTER_SECOND_LISTENER = 'openai/gpt-realtime-2.1-mini';
/** US cents for each minute, and for each minute in which the voice speaks. */
const GEMINI_CENTS = { listens: 0.5, speaks: 1.8 };
const GOOGLE_LISTENER_CENTS = 0.64;
const XAI_LISTENER_CENTS = 0.33;
const OPENROUTER_LISTENER_CENTS = 0.37;
/** Without a sign for the end of a sentence, this much silence is one. */
const PAUSE_MS = 900;

/** How long a provider has to say that it takes the setup. Not every one says it. */
const SETUP_TIMEOUT_MS = 2_000;
const LISTENER_TIMEOUT_MS = 4_000;
/** A listener that wrote nothing while somebody spoke for this long does not work. */
const DEAF_S = 6;
const SPEECH_LEVEL = 1_500;

const PCM = { type: 'audio/pcm', rate: SAMPLE_RATE };

const baseOf = ({ provider, baseUrl }: VoiceAccount) =>
  (baseUrl ?? (provider === 'google' ? GOOGLE_URL : getDefaultOpenAiCompatBaseUrl(provider as ProviderKind)) ?? '').replace(/\/$/, '');
const socketUrl = (url: string) => url.replace(/^http/, 'ws');
const bearer = ({ key }: VoiceAccount) => ({ Authorization: `Bearer ${key}` });
const query = (model: string) => `?model=${encodeURIComponent(model)}`;
/** The realtime service of OpenRouter is not part of its first version yet. */
export const openRouterRealtimeUrl = (baseUrl: string) => `${baseUrl.replace(/\/$/, '').replace(/\/v1$/, '/alpha')}/realtime`;

/** For a model that only listens: whatever it says or wants to do, nobody hears it. */
const silent = (events: VoiceEvents): VoiceEvents => ({ ...events, said: () => undefined, sound: () => undefined, task: () => undefined });

/** Counts minutes. Without a price, nobody claims to know the cost. */
function meter(events: VoiceEvents, centsPerMinute: number | undefined, centsPerSpokenMinute = 0) {
  const started = Date.now();
  let spoken = 0;
  return {
    sound: (pcm: Buffer) => void (spoken += pcm.length / 2 / SAMPLE_RATE / 60),
    count() {
      if (centsPerMinute !== undefined) events.cost(((Date.now() - started) / 60_000) * centsPerMinute + spoken * centsPerSpokenMinute);
    },
  };
}

export async function startRelay(input: RelayInput): Promise<VoiceCall> {
  switch (input.account.provider) {
    case 'xai':
      return input.job === 'listen' ? listenAtXai(input) : talkAtXai(input);
    case 'meta':
      return talkAtMeta(input);
    case 'zhipu':
      return talkAtZhipu(input);
    case 'google':
      return gemini(input);
    case 'vercel':
      return live(input, `${baseOf(input.account)}/live/sessions`);
    case 'openrouter': {
      if (input.job === 'listen') return listenForChannel(input);
      if (input.model.startsWith('openai/gpt-live')) return live(input, openRouterUrl(input.account, input.model));
      return input.job === 'talk' && !input.typed ? talkAtOpenRouter(input) : realtimeAtOpenRouter(input);
    }
    default:
      throw new Error('This provider has no voice for calls.');
  }
}

interface Realtime {
  url: string;
  headers?: Record<string, string>;
  /** Sets up the call. */
  hello: object;
  /**
   * For a provider that can refuse the setup and still go on, with a voice that knows nothing. Then the call takes the
   * first of these setups that the provider accepts, or fails.
   */
  otherwise?: object[];
  nudge?: Nudge;
  result?: (id: string, text: string) => object;
  resultSpeaks?: boolean;
  /** The message that makes the voice read a text exactly. Without one, it is asked to. */
  exactly?: (text: string) => object;
  /** Changes a message on its way to the provider, and an event on its way back. */
  wrap?: (event: Record<string, unknown>) => object;
  unwrap?: (event: ServerEvent) => ServerEvent;
  centsPerMinute?: number;
  /** False when nobody knows whether the voice stays silent after a message. */
  silentNotes?: boolean;
}

const READY = ['session.created', 'session.updated', 'openrouter.session.started'];
const same = <T>(event: T) => event;

/** A call in the Realtime protocol of OpenAI. */
async function realtime({ job, opening, ...input }: RelayInput, options: Realtime): Promise<VoiceCall> {
  const events = job === 'listen' ? silent(input.events) : input.events;
  const { url, headers, hello, otherwise, wrap = same, unwrap = same, exactly, centsPerMinute, silentNotes = true, ...style } = options;
  // Instructions for one answer replace those of the call, and the voice forgets them. What the others said has to stay.
  if (input.typed && style.nudge === 'instructions') style.nudge = 'user';
  const time = meter(events, centsPerMinute);
  const talk = realtimeTalk({ send: (event) => line.send(wrap(event as Record<string, unknown>)), events, ...style });
  let settle: ((refused?: Error) => void) | undefined;
  const accepted = otherwise && new Promise<void>((resolve, reject) => (settle = (refused) => (refused ? reject(refused) : resolve())));
  // When the line breaks first, nobody waits for this any more.
  accepted?.catch(() => undefined);
  const line = openLine({
    url,
    headers,
    hello,
    isReady: ({ type }) => READY.includes(type ?? ''),
    onEvent: (event) => {
      time.count();
      if (settle) {
        const refused = refusalOf(event);
        const next = refused && otherwise?.shift();
        if (next) line.send(next);
        else if (refused || event.type === 'session.updated') settle(refused);
      }
      if (event.type === 'openrouter.session.cost') events.cost(Number(event.cost_dollars) * 100 || 0);
      else talk.onEvent(unwrap(event));
    },
    events,
  });
  await line.ready;
  if (accepted) {
    const late = setTimeout(() => settle?.(), SETUP_TIMEOUT_MS);
    try {
      await accepted;
    } catch (error) {
      line.close();
      throw error;
    } finally {
      clearTimeout(late);
      settle = undefined;
    }
  }
  if (job === 'read' && exactly) line.send({ type: 'conversation.item.create', item: exactly(opening) });
  else if (job !== 'listen' && opening) talk.ask(job === 'read' ? readThis(opening) : opening);
  return {
    hear: (pcm) => line.stream(wrap({ type: 'input_audio_buffer.append', audio: pcm.toString('base64') })),
    tell: talk.tell,
    note: silentNotes ? talk.note : undefined,
    ask: talk.ask,
    hush: talk.hush,
    close() {
      time.count();
      line.close();
    },
  };
}

/** The voice, or nothing for a model with only one. */
const named = (voice: string) => (voice === DEFAULT_VOICE ? {} : { voice: voice.toLowerCase() });

/** https://docs.x.ai/developers/model-capabilities/audio/speech-to-speech */
const talkAtXai = (input: RelayInput) =>
  realtime(input, {
    url: `${socketUrl(baseOf(input.account))}/realtime${query(input.model)}`,
    headers: bearer(input.account),
    hello: {
      type: 'session.update',
      session: {
        ...named(input.voice),
        instructions: input.instructions,
        turn_detection: { type: 'server_vad' },
        audio: { input: { format: PCM }, output: { format: PCM } },
        tools: input.job === 'talk' ? [REALTIME_TOOL] : [],
      },
    },
    nudge: 'instructions',
    exactly: (text) => ({ type: 'force_message', role: 'assistant', content: [{ type: 'output_text', text }] }),
    centsPerMinute: voicePrice('xai', input.model),
  });

/** https://docs.x.ai/developers/model-capabilities/audio/speech-to-text */
async function listenAtXai({ account, names = [], events }: RelayInput): Promise<VoiceCall> {
  const time = meter(events, XAI_LISTENER_CENTS);
  const terms = names.slice(0, 100).map((name) => `&keyterm=${encodeURIComponent(name.slice(0, 50))}`).join('');
  let talking = false;
  const line = openLine({
    url: `${socketUrl(baseOf(account))}/stt?sample_rate=${SAMPLE_RATE}&encoding=pcm&interim_results=true&endpointing=700${terms}`,
    headers: bearer(account),
    isReady: ({ type }) => type === 'transcript.created',
    onEvent: ({ type, text, speech_final: whole }) => {
      if (type !== 'transcript.partial' || !String(text ?? '').trim()) return;
      time.count();
      if (!talking) {
        talking = true;
        events.hush?.();
        events.heard('', false);
      }
      if (!whole) return events.hearing(String(text));
      talking = false;
      events.heard(String(text), true);
    },
    events,
  });
  await line.ready;
  return {
    hear: (pcm) => line.stream(pcm),
    tell: () => undefined,
    close() {
      time.count();
      line.close(() => line.send({ type: 'audio.done' }));
    },
  };
}

/** https://dev.meta.ai/docs/muse-realtime-voice. Every message of this provider is in an envelope. */
const talkAtMeta = (input: RelayInput) =>
  realtime(input, {
    url: `${socketUrl(baseOf(input.account))}/voice/realtime`,
    hello: {
      model: input.model,
      authorization: { access_token: input.account.key },
      session: {
        instructions: input.instructions,
        audio: {
          input: {
            format: PCM,
            turn_detection: {
              create_response: input.job === 'talk',
              vad_settings: { type: 'native_vad', endpointing_delay_ms: 600 },
            },
          },
          output: { format: PCM, ...named(input.voice) },
        },
        ...(input.job === 'talk' ? { delegation: { type: 'CLIENT' } } : {}),
      },
    },
    result: (id, text) => ({
      type: 'commentary',
      role: 'delegation_output',
      delegation_id: id,
      content: [{ type: 'input_text', text }],
    }),
    wrap: (event) => {
      const item = event.item as { type?: string } | undefined;
      const message = item?.type === 'message' ? { ...event, item: { ...item, type: 'instruction', role: 'developer' } } : event;
      return { event_id: randomUUID(), type: event.type, message };
    },
    unwrap: ({ event_id: id, message, ...event }) => ({ ...event, event_id: id, ...(message as object | undefined) }),
    centsPerMinute: voicePrice('meta', input.model),
  });

/** https://docs.bigmodel.cn/cn/guide/models/sound-and-video/glm-realtime */
const talkAtZhipu = (input: RelayInput) =>
  realtime(input, {
    url: `${socketUrl(baseOf(input.account))}/realtime`,
    headers: bearer(input.account),
    hello: {
      type: 'session.update',
      session: {
        model: input.model,
        modalities: ['text', 'audio'],
        instructions: input.instructions,
        ...named(input.voice),
        input_audio_format: 'pcm24',
        output_audio_format: 'pcm',
        turn_detection: { type: 'server_vad', create_response: input.job === 'talk', interrupt_response: true },
        ...(input.job === 'talk' ? { tools: [REALTIME_TOOL] } : {}),
        beta_fields: { chat_mode: 'audio', tts_source: 'e2e' },
      },
    },
    // The calls of this provider have no id.
    result: (_id, text) => ({ type: 'function_call_output', output: text }),
  });

const openRouterUrl = (account: VoiceAccount, model: string) => {
  // Other hosts of this model refuse to write down what the person says. An account that may not use this host still gets
  // another one: with `only`, OpenRouter refuses the whole call with 403.
  const host = model.startsWith('openai/gpt-realtime') ? `&provider=${encodeURIComponent(JSON.stringify({ order: ['openai'] }))}` : '';
  return `${openRouterRealtimeUrl(baseOf(account))}${query(model)}${host}`;
};

/** What the families of models at OpenRouter differ in. */
const OPENROUTER_FAMILIES: [family: RegExp, style: Pick<Realtime, 'nudge' | 'result' | 'resultSpeaks' | 'silentNotes'> & { transcription?: object }][] = [
  [/^openai\//, { transcription: { model: 'gpt-transcribe' } }],
  [/^x-ai\//, { transcription: {}, nudge: 'instructions' }],
  [/^elevenlabs\//, { transcription: {}, nudge: 'user' }],
  [/^google\//, { transcription: {}, nudge: 'instructions', resultSpeaks: true, silentNotes: false }],
  [/^qwen\//, { nudge: 'instructions' }],
  [
    /^meta\//,
    { transcription: {}, result: (id, text) => ({ type: 'delegation_output', delegation_id: id, output: text }), resultSpeaks: true },
  ],
];

/** The number of the setup that the host of a model took. The next call starts with it. */
const takenSetups = new Map<string, number>();

/** https://openrouter.ai/docs/guides/overview/multimodal/realtime */
async function realtimeAtOpenRouter(input: RelayInput): Promise<VoiceCall> {
  const { account, model, voice, instructions, job, typed } = input;
  const { transcription, ...style } = OPENROUTER_FAMILIES.find(([family]) => family.test(model))?.[1] ?? {};
  const hello = (hears: object) => ({
    type: 'session.update',
    session: {
      type: 'realtime',
      instructions,
      output_modalities: ['audio'],
      audio: {
        input: { format: PCM, turn_detection: { type: 'server_vad', create_response: job === 'talk' }, ...hears },
        output: { format: PCM, ...named(voice) },
      },
      ...(job !== 'talk' ? {} : model.startsWith('meta/') ? { delegation: { type: 'client' } } : { tools: [REALTIME_TOOL] }),
    },
  });
  const written = transcription && { transcription };
  // Fewer interruptions by noise and by the voice itself, and an answer as soon as a sentence is complete.
  const calm = model.startsWith('openai/') && {
    turn_detection: { type: 'semantic_vad', eagerness: 'high', create_response: job === 'talk' },
    noise_reduction: { type: 'far_field' },
  };
  const talks = job === 'talk';
  // The best one first. A host refuses a whole setup for one part that it does not know.
  const setups = (
    typed || job === 'read'
      ? [{}]
      : [
          { ...written, ...calm },
          // Who only listens needs the words. In a conversation the voice still hears them.
          ...(talks && written && calm ? [calm] : []),
          ...(calm && !talks ? [{ ...written }] : []),
          ...(talks && (written || calm) ? [{}] : []),
        ]
  ).map(hello);
  const url = socketUrl(openRouterUrl(account, model));
  const id = [url, account.key, job, typed].join(' ');
  const [first = setups[0], ...otherwise] = setups.slice(takenSetups.get(id));
  const call = await realtime(input, { url, headers: bearer(account), hello: first as object, otherwise, ...style });
  takenSetups.set(id, setups.length - 1 - otherwise.length);
  return call;
}

/** The voice talks, and a second model writes down what the person says while the person still talks. */
async function talkAtOpenRouter(input: RelayInput): Promise<VoiceCall> {
  const { events } = input;
  const cents = { voice: 0, ears: 0 };
  const cost = (part: keyof typeof cents) => (value: number) => {
    cents[part] = value;
    events.cost(cents.voice + cents.ears);
  };
  let ears: VoiceCall | undefined;
  let over = false;
  /** The second model proved that it writes. Until then the words of the voice count. */
  let writes = false;
  /** The voice said that the person started, and nobody wrote the words yet. */
  let begun = false;
  const voice = await realtimeAtOpenRouter({
    ...input,
    events: {
      ...events,
      cost: cost('voice'),
      heard(text, whole) {
        const starts = !text && !whole;
        if (writes || (starts && begun)) return;
        begun = starts;
        events.heard(text, whole);
      },
      hearing: (text) => writes || events.hearing(text),
    },
  });
  // The call does not wait for it, and goes on without it.
  listenAtOpenRouter({
    ...input,
    events: {
      ...silent(events),
      hush: undefined,
      cost: cost('ears'),
      heard(text, whole) {
        writes = true;
        // The line that the voice started is the one for these words.
        if (!begun || text || whole) events.heard(text, whole);
        begun = false;
      },
      closed() {
        ears = undefined;
        writes = false;
      },
    },
  }).then(
    (call) => (over ? call.close() : (ears = call)),
    (error) => console.warn('voice: no live text of the person', error),
  );
  return {
    ...voice,
    hear(pcm) {
      voice.hear?.(pcm);
      ears?.hear?.(pcm);
    },
    close() {
      over = true;
      ears?.close();
      voice.close();
    },
  };
}

/** The words of the person decide who answers, so another model takes over when the first one does not work. */
async function listenForChannel(input: RelayInput): Promise<VoiceCall> {
  const { events } = input;
  let over = false;
  const second = () => realtimeAtOpenRouter({ ...input, model: OPENROUTER_SECOND_LISTENER });
  const closed = () => {
    if (over) return events.closed(false);
    console.warn('voice: another model listens from now on');
    second().then(
      (next) => (over ? next.close() : (call = next)),
      () => events.closed(true),
    );
  };
  let call: VoiceCall = await listenAtOpenRouter({ ...input, events: { ...events, closed } }).catch((error) => {
    console.warn('voice: another model listens', error);
    return second();
  });
  return {
    hear: (pcm) => call.hear?.(pcm),
    tell: () => undefined,
    close() {
      over = true;
      call.close();
    },
  };
}

/**
 * Closes by itself when it does not work.
 * https://elevenlabs.io/docs/api-reference/speech-to-text/v-1-speech-to-text-realtime
 */
async function listenAtOpenRouter({ account, language, events }: RelayInput): Promise<VoiceCall> {
  const time = meter(events, OPENROUTER_LISTENER_CENTS);
  let talking = false;
  let wrote = false;
  let spoken = 0;
  const line = openLine({
    url: `${socketUrl(openRouterUrl(account, OPENROUTER_LISTENER))}&audio_format=pcm_${SAMPLE_RATE}&commit_strategy=vad&vad_silence_threshold_secs=0.7${language ? `&language_code=${language}` : ''}`,
    headers: bearer(account),
    isReady: ({ message_type: type }) => type === 'session_started',
    readyTimeoutMs: LISTENER_TIMEOUT_MS,
    onEvent: ({ message_type: type, text, error }) => {
      time.count();
      if (error) {
        console.warn('voice: the listener has a problem', type, error);
        return line.finish();
      }
      const words = String(text ?? '').trim();
      if (!words || (type !== 'partial_transcript' && type !== 'committed_transcript')) return;
      wrote = true;
      if (!talking) {
        events.hush?.();
        events.heard('', false);
      }
      talking = type === 'partial_transcript';
      if (talking) events.hearing(words);
      else events.heard(words, true);
    },
    events,
  });
  await line.ready;
  return {
    hear(pcm) {
      line.stream({ message_type: 'input_audio_chunk', audio_base_64: pcm.toString('base64'), commit: false, sample_rate: SAMPLE_RATE });
      if (wrote || !isAudible(pcm, SPEECH_LEVEL)) return;
      spoken += pcm.length / 2 / SAMPLE_RATE;
      if (spoken > DEAF_S) line.finish();
    },
    tell: () => undefined,
    close() {
      time.count();
      line.close();
    },
  };
}

/** https://vercel.com/docs/ai-gateway/modalities/realtime/gpt-live */
async function live({ account, model, voice, instructions, job, opening, events }: RelayInput, url: string): Promise<VoiceCall> {
  const listens = job === 'listen';
  let words = '';
  let pause: ReturnType<typeof setTimeout> | undefined;
  const talk = liveTalk({
    send: (event) => line.send(event),
    centsPerMinute: voicePrice(account.provider, model),
    // This model cannot be told only to listen, so nobody hears what it says.
    events: listens
      ? {
          ...silent(events),
          heard(text) {
            if (!words) {
              events.hush?.();
              events.heard('', false);
            }
            words += text;
            events.hearing(words);
            clearTimeout(pause);
            pause = setTimeout(() => {
              events.heard(words, true);
              words = '';
            }, PAUSE_MS);
          },
        }
      : events,
  });
  const line = openLine({
    url: socketUrl(url),
    headers: bearer(account),
    hello: {
      type: 'session.start',
      session: {
        model,
        store: false,
        delegation: { type: 'client' },
        audio: { format: PCM, output: named(voice) },
        instructions: listens ? 'Only listen. Never speak and never delegate.' : instructions,
      },
    },
    isReady: ({ type }) => type === 'session.started',
    onEvent: (event) => {
      if (event.type === 'openrouter.session.cost') events.cost(Number(event.cost_dollars) * 100 || 0);
      else if (talk.onEvent(event)) line.finish();
    },
    events,
  });
  await line.ready;
  const ask = (text: string) => line.send({ type: 'session.instructions.append', delegation_id: null, content: text });
  if (job === 'read') talk.tell(opening);
  else if (!listens && opening) ask(opening);
  return {
    hear: (pcm) => line.stream({ type: 'session.input_audio.append', audio: pcm.toString('base64') }),
    tell: talk.tell,
    note: talk.note,
    ask,
    close() {
      clearTimeout(pause);
      line.close(talk.farewell);
    },
  };
}

type Line = ReturnType<typeof openLine>;

interface GeminiContent {
  modelTurn?: { parts?: { inlineData?: { data?: string } }[] };
  interrupted?: boolean;
  turnComplete?: boolean;
  inputTranscription?: { text?: string };
  interimInputTranscription?: { text?: string };
  outputTranscription?: { text?: string };
}

/** https://ai.google.dev/api/live. One connection lasts about ten minutes, so a long call goes on in the next one. */
async function gemini({ account, model, voice, instructions, job, opening, events }: RelayInput): Promise<VoiceCall> {
  const listens = job === 'listen';
  const known = voicePrice('google', model) !== undefined;
  const time = listens ? meter(events, GOOGLE_LISTENER_CENTS) : meter(events, known ? GEMINI_CENTS.listens : undefined, GEMINI_CENTS.speaks);
  const url = `${socketUrl(new URL(baseOf(account)).origin)}/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent?key=${encodeURIComponent(account.key)}`;
  let handle: string | undefined;
  let talking = false;
  let works = 0;
  let over = false;
  let moving = false;
  /** A message stops the answer that goes on, so notes wait for its end. */
  let speaking = false;
  let notes: string[] = [];

  const setup = () => ({
    setup: listens
      ? { model: `models/${GOOGLE_LISTENER}`, generationConfig: { responseModalities: ['TEXT'] }, inputAudioTranscription: {} }
      : {
          model: `models/${model}`,
          generationConfig: {
            responseModalities: ['AUDIO'],
            ...(voice === DEFAULT_VOICE ? {} : { speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: voice } } } }),
          },
          systemInstruction: { parts: [{ text: instructions }] },
          ...(job === 'talk' ? { tools: [{ functionDeclarations: [HAND_OVER] }] } : {}),
          inputAudioTranscription: {},
          outputAudioTranscription: {},
          contextWindowCompression: { slidingWindow: {} },
          sessionResumption: handle ? { handle } : {},
        },
  });
  const onContent = ({ modelTurn, interrupted, turnComplete, ...words }: GeminiContent) => {
    if (interrupted) events.hush?.();
    if (modelTurn) speaking = true;
    if (interrupted || turnComplete) {
      speaking = false;
      sendNotes();
    }
    for (const { inlineData } of modelTurn?.parts ?? []) {
      if (!inlineData?.data) continue;
      const pcm = Buffer.from(inlineData.data, 'base64');
      time.sound(pcm);
      events.sound?.(pcm);
    }
    const final = words.inputTranscription?.text ?? '';
    if (!listens) {
      if (final) events.heard(final, false);
    } else if (final.trim() || words.interimInputTranscription?.text?.trim()) {
      if (!talking) {
        events.hush?.();
        events.heard('', false);
      }
      talking = !final.trim();
      if (talking) events.hearing(words.interimInputTranscription?.text ?? '');
      else events.heard(final, true);
    }
    if (words.outputTranscription?.text) events.said(words.outputTranscription.text);
    if (turnComplete) events.quiet?.();
  };
  const connect = (): Line => {
    const next = openLine({
      url,
      hello: setup(),
      isReady: (event) => 'setupComplete' in event,
      onEvent: (event) => {
        time.count();
        const { newHandle, resumable } = (event.sessionResumptionUpdate ?? {}) as { newHandle?: string; resumable?: boolean };
        if (resumable && newHandle) handle = newHandle;
        for (const { id, args } of (event.toolCall as { functionCalls?: { id?: string; args?: { request?: string } }[] } | undefined)?.functionCalls ?? []) {
          // Some models say nothing until they have a result, so the work counts as started and its result comes as text.
          next.send({ toolResponse: { functionResponses: [{ id, name: HAND_OVER.name, response: { result: 'The work started. Its result comes later.' } }] } });
          events.task(id ?? `work_${++works}`, args?.request);
        }
        if (event.serverContent) onContent(event.serverContent as GeminiContent);
        if (event.goAway && next === line && !moving) void moveOn();
      },
      events: { closed: (dropped) => next === line && !over && events.closed(dropped) },
    });
    return next;
  };
  const moveOn = async () => {
    moving = true;
    const old = line;
    const next = connect();
    try {
      await next.ready;
      line = next;
      old.close();
      if (over) next.close();
    } catch (error) {
      // The old connection still works for some seconds, and its end is the end of the call.
      console.warn('voice: could not go on in a new connection', error);
    }
    moving = false;
  };
  const say = (text: string) => line.send({ realtimeInput: { text } });
  const ask = (text: string) => say(fromApp(text));
  const sendNotes = () => {
    if (!notes.length || speaking) return;
    line.send({ clientContent: { turns: [{ role: 'user', parts: [{ text: fromApp(notes.join('\n')) }] }], turnComplete: false } });
    notes = [];
  };

  let line: Line = connect();
  await line.ready;
  if (job === 'read') say(readThis(opening));
  else if (!listens && opening) ask(opening);
  return {
    hear: (pcm) => line.stream({ realtimeInput: { audio: { data: pcm.toString('base64'), mimeType: `audio/pcm;rate=${SAMPLE_RATE}` } } }),
    tell: (text) => ask(sayThis(text)),
    // https://ai.google.dev/gemini-api/docs/live-guide#incremental-updates
    note(text) {
      notes.push(text);
      sendNotes();
    },
    ask,
    close() {
      time.count();
      over = true;
      line.close();
      events.closed(false);
    },
  };
}
