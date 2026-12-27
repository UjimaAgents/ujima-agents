import { listenOnCall, sendSound } from "./api";

/*
 * The sound of a call that goes through the daemon, for providers that a browser cannot reach without the key.
 * Both ways carry PCM: 16 bit, 24 kHz, mono.
 */

export const SAMPLE_RATE = 24_000;
/** How often the microphone is sent. */
const SEND_MS = 50;
/** On a slow line, older sound is dropped instead of being heard late. */
const BACKLOG = SAMPLE_RATE * 2;
/** A reserve at the start of an answer, so that a late part leaves no gap. */
const RESERVE_S = 0.2;
/** Sound that stops at once cracks. */
const FADE_S = 0.015;
const RETRY_MS = 500;
/** While an agent speaks, anything quieter than this is its own echo or noise, and must not interrupt it. */
const YOU_SPEAK = 0.015;
/** How long you still count as speaking between two words. */
const WORD_GAP_MS = 600;
/** The length of the start of a WAV file, before the sound. */
const WAV_START = 44;

const MICROPHONE = `
registerProcessor("ujima-microphone", class extends AudioWorkletProcessor {
  constructor() {
    super();
    this.kept = [];
  }
  process([[samples]]) {
    if (samples) this.kept.push(samples.slice());
    if (this.kept.length >= 8) {
      this.port.postMessage(this.kept);
      this.kept = [];
    }
    return true;
  }
});`;

/** Changes the sample rate and gives 16-bit samples. Goes on where the last part ended. */
export function resampler(from: number): (samples: Float32Array) => Int16Array {
  const step = from / SAMPLE_RATE;
  let position = 0;
  let last = 0;
  return (samples) => {
    const out: number[] = [];
    // Between -1 and 0 lies the last sample of the part before.
    for (; Math.ceil(position) < samples.length; position += step) {
      const after = Math.ceil(position);
      const right = samples[after];
      const left = after > 0 ? samples[after - 1] : last;
      const value = left + (right - left) * (1 - (after - position));
      out.push(Math.round(Math.max(-1, Math.min(1, value)) * 32_767));
    }
    position -= samples.length;
    last = samples[samples.length - 1] ?? last;
    return Int16Array.from(out);
  };
}

/** Lets the microphone through, except for what is too quiet to be you while an agent speaks. */
export function echoGate(): (parts: Int16Array[], agentSpeaks: boolean, now: number) => void {
  let spokeAt = -Infinity;
  return (parts, agentSpeaks, now) => {
    let sum = 0;
    let count = 0;
    for (const part of parts) {
      for (const value of part) sum += (value / 32_768) ** 2;
      count += part.length;
    }
    if (Math.sqrt(sum / count) > YOU_SPEAK) spokeAt = now;
    if (agentSpeaks && now - spokeAt > WORD_GAP_MS) for (const part of parts) part.fill(0);
  };
}

/** Finds the parts in a stream: 4 bytes for the length, and then the sound. */
export function partReader(onPart: (part: Uint8Array) => void): (bytes: Uint8Array) => void {
  let rest = new Uint8Array();
  return (bytes) => {
    const all = new Uint8Array(rest.length + bytes.length);
    all.set(rest);
    all.set(bytes, rest.length);
    const view = new DataView(all.buffer);
    let at = 0;
    while (at + 4 <= all.length) {
      const end = at + 4 + view.getUint32(at, true);
      if (end > all.length) break;
      onPart(all.subarray(at + 4, end));
      at = end;
    }
    rest = all.slice(at);
  };
}

/** Takes the sound out of a WAV file that arrives in pieces. No sample is cut in two. */
export function wavReader(onSound: (sound: Uint8Array) => void): (bytes: Uint8Array) => void {
  let start = WAV_START;
  let half: number | undefined;
  return (bytes) => {
    const skipped = Math.min(start, bytes.length);
    start -= skipped;
    const sound = [...(half === undefined ? [] : [half]), ...bytes.subarray(skipped)];
    half = sound.length % 2 ? sound.pop() : undefined;
    if (sound.length) onSound(Uint8Array.from(sound));
  };
}

async function readAll(body: ReadableStream<Uint8Array>, onBytes: (bytes: Uint8Array) => void): Promise<void> {
  const reader = body.getReader();
  for (let next = await reader.read(); !next.done; next = await reader.read()) onBytes(next.value);
}

export function toBase64(samples: Int16Array): string {
  const bytes = new Uint8Array(samples.buffer, samples.byteOffset, samples.byteLength);
  let text = "";
  for (let at = 0; at < bytes.length; at += 0x8000) text += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
  return btoa(text);
}

/** Plays one part after the other, without gaps. The rate of `sound` must be `SAMPLE_RATE`, or every seam cracks. */
function speaker(sound: AudioContext) {
  const voice = sound.createAnalyser();
  voice.fftSize = 512;
  voice.connect(sound.destination);
  const playing = new Set<AudioBufferSourceNode>();
  let output: GainNode | undefined;
  let startedAt = 0;
  let nextAt = 0;
  return {
    voice,
    play(part: Uint8Array) {
      const samples = new Int16Array(part.slice().buffer, 0, part.length >> 1);
      // One sample alone only keeps the line open.
      if (samples.length < 2) return;
      const buffer = sound.createBuffer(1, samples.length, SAMPLE_RATE);
      buffer.copyToChannel(Float32Array.from(samples, (value) => value / 32_768), 0);
      const source = sound.createBufferSource();
      source.buffer = buffer;
      if (!output) {
        output = sound.createGain();
        output.connect(voice);
      }
      source.connect(output);
      if (nextAt < sound.currentTime) startedAt = nextAt = Math.ceil((sound.currentTime + RESERVE_S) * SAMPLE_RATE) / SAMPLE_RATE;
      source.start(nextAt);
      nextAt += buffer.duration;
      playing.add(source);
      source.onended = () => playing.delete(source);
    },
    hush() {
      const end = sound.currentTime + FADE_S;
      output?.gain.setValueAtTime(1, sound.currentTime);
      output?.gain.linearRampToValueAtTime(0, end);
      for (const source of playing) source.stop(end);
      playing.clear();
      output = undefined;
      nextAt = 0;
    },
    speaks: () => nextAt > sound.currentTime,
    progress: () => (nextAt > sound.currentTime ? { startedAt, share: Math.max(0, (sound.currentTime - startedAt) / (nextAt - startedAt)) } : undefined),
    /** Waits until everything was heard. */
    end: () => new Promise((resolve) => setTimeout(resolve, Math.max(0, nextAt - sound.currentTime) * 1000)),
  };
}

export interface Progress {
  startedAt: number;
  /** From 0 to 1. */
  share: number;
}

export interface RelayedSound {
  /** Everything that you hear, to see how loud it is. */
  voice: AnalyserNode;
  /** How much of the sound that is here you heard already. Nothing while it is silent. */
  progress: () => Progress | undefined;
  /** Plays a WAV file, and settles when it was heard or stopped. An audio element can wait 15 seconds for its file during a call. */
  read: (url: string) => Promise<void>;
  hush: () => void;
  stop: () => void;
}

/** Starts both ways. `onHush` tells that the person speaks and everybody else stops. */
export async function relaySound({ organizationId, callId, microphone, sound, playback, onHush }: {
  organizationId: string;
  callId: string;
  microphone: MediaStream;
  sound: AudioContext;
  /** Runs at `SAMPLE_RATE`. */
  playback: AudioContext;
  onHush: () => void;
}): Promise<RelayedSound> {
  const aborted = new AbortController();
  const { signal } = aborted;
  const { voice, play, speaks, progress, hush: silence, end } = speaker(playback);
  let reading: AbortController | undefined;
  const hush = () => {
    reading?.abort();
    silence();
  };

  const worklet = URL.createObjectURL(new Blob([MICROPHONE], { type: "text/javascript" }));
  await sound.audioWorklet.addModule(worklet).finally(() => URL.revokeObjectURL(worklet));
  await Promise.all([sound.resume(), playback.resume()]);
  const input = sound.createMediaStreamSource(microphone);
  const recorder = new AudioWorkletNode(sound, "ujima-microphone");
  const convert = resampler(sound.sampleRate);
  const gate = echoGate();
  let heard: Int16Array[] = [];
  let length = 0;
  recorder.port.onmessage = ({ data }: MessageEvent<Float32Array[]>) => {
    const parts = data.map(convert);
    gate(parts, speaks(), performance.now());
    for (const part of parts) {
      heard.push(part);
      length += part.length;
    }
    while (length > BACKLOG) length -= heard.shift()?.length ?? length;
  };
  input.connect(recorder);
  // It gives no sound, but a browser runs only what leads somewhere.
  recorder.connect(sound.destination);

  let busy = false;
  const timer = setInterval(() => {
    if (busy || !length) return;
    const samples = new Int16Array(length);
    let at = 0;
    for (const part of heard) {
      samples.set(part, at);
      at += part.length;
    }
    heard = [];
    length = 0;
    // One at a time, so that the parts arrive in order.
    busy = true;
    sendSound(organizationId, callId, toBase64(samples), signal)
      .catch(() => undefined)
      .finally(() => (busy = false));
  }, SEND_MS);

  const listen = async () => {
    while (!signal.aborted) {
      try {
        const read = partReader((part) => {
          if (part.length) return play(part);
          hush();
          onHush();
        });
        await readAll(await listenOnCall(organizationId, callId, signal), read);
      } catch {
        // The call is over, or the line broke for a moment. The state of the call says which.
      }
      await new Promise((resolve) => setTimeout(resolve, RETRY_MS));
    }
  };
  void listen();

  return {
    voice,
    progress,
    async read(url) {
      hush();
      const own = new AbortController();
      reading = own;
      try {
        const { ok, body } = await fetch(url, { signal: own.signal });
        if (!ok || !body) return;
        await readAll(body, wavReader(play));
        await end();
      } catch {
        // Stopped, or the line broke. The words stay on the screen and in the chat.
      }
    },
    hush,
    stop() {
      aborted.abort();
      clearInterval(timer);
      hush();
      input.disconnect();
      recorder.disconnect();
    },
  };
}
