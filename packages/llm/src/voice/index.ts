import { voicesOf } from './models.js';
import * as openai from './openai.js';
import { startRelay } from './relay.js';
import { SAMPLE_RATE, isAudible, type ListenInput, type VoiceAccount, type VoiceCall, type VoiceCallInput, type VoiceEvents } from './types.js';

export { VOICE_MODELS, isVoiceModel, knownPrice, livePrice, voicesOf, type LivePricing, type VoiceModel, type VoicePrice } from './models.js';
export { openRouterRealtimeUrl } from './relay.js';
export type { VoiceAccount, VoiceCall, VoiceEvents } from './types.js';

/** Whether the browser and the provider exchange the sound themselves. Otherwise it goes through the daemon. */
export const isDirect = (provider: string) => provider === 'openai';

/** A conversation with one agent. The voice talks by itself and hands work over. */
export function startVoiceCall(input: VoiceCallInput): Promise<VoiceCall> {
  if (isDirect(input.account.provider)) return openai.startCall(input);
  const { history, instructions, ...call } = input;
  const before = history.map(({ from, text }) => `${from === 'person' ? 'Person' : 'You'}: ${text}`).join('\n');
  return startRelay({
    ...call,
    job: 'talk',
    // Not every model takes earlier messages, but every model takes instructions.
    instructions: before ? `${instructions}\n\nWhat you two wrote before this call:\n${before}` : instructions,
  });
}

/** Only listens and writes down what the person says. Nothing answers here. */
export const startListening = (input: ListenInput): Promise<VoiceCall> =>
  isDirect(input.account.provider)
    ? openai.startListening(input)
    : startRelay({
        ...input,
        job: 'listen',
        voice: voicesOf(input.model)[0],
        instructions: `Only listen. Names: ${input.names.join(', ')}.`,
        opening: '',
      });

/** No text that is read aloud takes longer. */
const READ_LIMIT_MS = 120_000;
/** The voice stops for this long only when it is done. */
const SILENCE_MS = 2_000;
/** A voice that did not start until then says nothing. */
const FIRST_SOUND_MS = 15_000;

/** The start of a WAV file whose length nobody knows yet. */
function wavHeader(): Buffer {
  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(0xffffffff, 4);
  header.write('WAVEfmt ', 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(SAMPLE_RATE, 24);
  header.writeUInt32LE(SAMPLE_RATE * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(0xffffffff, 40);
  return header;
}

export interface Speech {
  file: Response;
  sound(pcm: Buffer): void;
  end(): void;
}

/**
 * What a voice says once, as a WAV file that starts before its end is known. It ends when the voice is silent.
 * `onEnd` comes once.
 */
export function openSpeech(onEnd: () => void): Speech {
  let over = false;
  let out: ReadableStreamDefaultController<Uint8Array> | undefined;
  const finish = (cancelled = false) => {
    if (over) return;
    over = true;
    clearTimeout(silence);
    clearTimeout(limit);
    if (!cancelled) out?.close();
    onEnd();
  };
  let silence = setTimeout(finish, FIRST_SOUND_MS);
  const limit = setTimeout(finish, READ_LIMIT_MS);
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      out = controller;
      controller.enqueue(wavHeader());
    },
    cancel: () => finish(true),
  });
  return {
    file: new Response(body, { headers: { 'content-type': 'audio/wav' } }),
    sound(pcm: Buffer) {
      if (over) return;
      out?.enqueue(pcm);
      if (!isAudible(pcm)) return;
      clearTimeout(silence);
      silence = setTimeout(finish, SILENCE_MS);
    },
    end: () => finish(),
  };
}

/**
 * Reads a text aloud. The answer starts before the whole text is spoken. `spent` gets the cost in US cents.
 * Where the sound goes through the daemon, the same live voice reads it in a short call of its own, so an agent sounds
 * the same everywhere.
 */
export async function readAloud(
  input: { account: VoiceAccount; model: string; voice: string; text: string },
  spent: (cents: number) => void = () => undefined,
): Promise<Response> {
  const { account, model, voice, text } = input;
  if (isDirect(account.provider)) return openai.readAloud(account, voice, text, spent);
  let call: VoiceCall | undefined;
  let cents = 0;
  let over = false;
  const speech = openSpeech(() => {
    over = true;
    call?.close();
    spent(cents);
  });
  const events: VoiceEvents = {
    heard: () => undefined,
    hearing: () => undefined,
    said: () => undefined,
    task: () => undefined,
    cost: (value) => void (cents = value),
    closed: speech.end,
    quiet: speech.end,
    sound: speech.sound,
  };
  try {
    call = await startRelay({
      account,
      model,
      voice,
      events,
      job: 'read',
      instructions: 'You read texts aloud. Say exactly the words of the text, in a natural, clear and calm voice, and nothing else.',
      opening: text,
    });
  } catch (error) {
    speech.end();
    throw error;
  }
  // The page went away in the meantime.
  if (over) call.close();
  return speech.file;
}
