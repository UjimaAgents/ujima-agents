import { listenOnCall, sendSound } from "./api";

/*
 * The sound of a call that goes through the daemon, for providers that a browser cannot reach without the key.
 * Both ways carry PCM: 16 bit, 24 kHz, mono.
 */

export const SAMPLE_RATE = 24_000;
/** How often the microphone is sent. */
const SEND_MS = 50;
/** On a slow line, older sound is dropped instead of being heard late. */
const BACKLOG = SAMPLE_RATE / 2;
/** A reserve at the start of an answer, so that a late part leaves no gap. */
const RESERVE_S = 0.06;
const MAX_RESERVE_S = 0.2;
/** Sound that stops at once cracks. */
const FADE_S = 0.015;
const RETRY_MS = 500;
/** The length of the start of a WAV file, before the sound. */
const WAV_START = 44;

const MICROPHONE = `
registerProcessor("ujima-microphone", class extends AudioWorkletProcessor {
  constructor() {
    super();
    this.kept = [];
    this.generation = 0;
    this.port.onmessage = ({ data }) => {
      this.kept = [];
      this.generation = data;
    };
  }
  process([[samples]]) {
    if (samples) this.kept.push(samples.slice());
    if (this.kept.length >= 8) {
      this.port.postMessage({ parts: this.kept, generation: this.generation });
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
    const out = new Int16Array(Math.ceil(samples.length / step) + 1);
    let written = 0;
    // Between -1 and 0 lies the last sample of the part before.
    for (; Math.ceil(position) < samples.length; position += step) {
      const after = Math.ceil(position);
      const right = samples[after];
      const left = after > 0 ? samples[after - 1] : last;
      const value = left + (right - left) * (1 - (after - position));
      out[written++] = Math.round(Math.max(-1, Math.min(1, value)) * 32_767);
    }
    position -= samples.length;
    last = samples[samples.length - 1] ?? last;
    return out.subarray(0, written);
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
    let sound = bytes.subarray(skipped);
    if (half !== undefined && sound.length) {
      const joined = new Uint8Array(sound.length + 1);
      joined[0] = half;
      joined.set(sound, 1);
      half = undefined;
      sound = joined;
    }
    if (sound.length % 2) {
      half = sound[sound.length - 1];
      sound = sound.subarray(0, -1);
    }
    if (sound.length) onSound(sound);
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
  let reserve = RESERVE_S;
  return {
    voice,
    play(part: Uint8Array) {
      const samples = new Int16Array(part.slice().buffer, 0, part.length >> 1);
      // One sample alone only keeps the line open.
      if (!samples.length) return;
      const buffer = sound.createBuffer(1, samples.length, SAMPLE_RATE);
      const channel = buffer.getChannelData(0);
      for (let index = 0; index < samples.length; index++) channel[index] = samples[index] / 32_768;
      const source = sound.createBufferSource();
      source.buffer = buffer;
      if (!output) {
        output = sound.createGain();
        output.connect(voice);
      }
      source.connect(output);
      if (!nextAt || nextAt < sound.currentTime) {
        // Start promptly, then absorb short network gaps without taxing the next answer.
        const gap = sound.currentTime - nextAt;
        reserve = nextAt && gap < 0.4 ? Math.min(MAX_RESERVE_S, reserve + gap) : RESERVE_S;
        startedAt = nextAt = Math.ceil((sound.currentTime + reserve) * SAMPLE_RATE) / SAMPLE_RATE;
      }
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
  resetInput: () => void;
  setMicrophone: (stream: MediaStream) => void;
  stop: () => void;
}

/** Starts both ways. `onHush` tells that the person speaks and everybody else stops. */
export async function relaySound({ organizationId, callId, microphone, sound, playback, onHush, onConnection }: {
  organizationId: string;
  callId: string;
  microphone: MediaStream;
  sound: AudioContext;
  /** Runs at `SAMPLE_RATE`. */
  playback: AudioContext;
  onHush: () => void;
  onConnection: (connected: boolean) => void;
}): Promise<RelayedSound> {
  const aborted = new AbortController();
  const { signal } = aborted;
  const { voice, play, progress, hush: silence, end } = speaker(playback);
  let reading: AbortController | undefined;
  const hush = () => {
    reading?.abort();
    silence();
  };

  const worklet = URL.createObjectURL(new Blob([MICROPHONE], { type: "text/javascript" }));
  await sound.audioWorklet.addModule(worklet).finally(() => URL.revokeObjectURL(worklet));
  await Promise.all([sound.resume(), playback.resume()]);
  let input = sound.createMediaStreamSource(microphone);
  const recorder = new AudioWorkletNode(sound, "ujima-microphone");
  let convert = resampler(sound.sampleRate);
  let heard: Int16Array[] = [];
  let length = 0;
  let generation = 0;
  let sending: AbortController | undefined;
  const resetInput = () => {
    // Mute also discards audio still waiting to be posted on either thread.
    sending?.abort();
    heard = [];
    length = 0;
    convert = resampler(sound.sampleRate);
    recorder.port.postMessage(++generation);
  };
  recorder.port.onmessage = ({ data }: MessageEvent<{ parts: Float32Array[]; generation: number }>) => {
    if (signal.aborted || data.generation !== generation) return;
    for (const part of data.parts.map(convert)) {
      heard.push(part);
      length += part.length;
    }
    while (length > BACKLOG) length -= heard.shift()?.length ?? length;
  };
  input.connect(recorder);
  // It gives no sound, but a browser runs only what leads somewhere.
  recorder.connect(sound.destination);

  let failures = 0;
  let listening = true;
  let connected = true;
  const report = () => {
    const ok = listening && failures < 2;
    if (connected !== ok && !signal.aborted) onConnection(ok);
    connected = ok;
  };
  const timer = setInterval(() => {
    if (sending || !length) return;
    const samples = new Int16Array(length);
    let at = 0;
    for (const part of heard) {
      samples.set(part, at);
      at += part.length;
    }
    heard = [];
    length = 0;
    // One at a time, so that the parts arrive in order.
    const packet = new AbortController();
    sending = packet;
    const timeout = setTimeout(() => packet.abort("timeout"), 2_000);
    sendSound(organizationId, callId, toBase64(samples), packet.signal)
      .then(() => { failures = 0; }, () => {
        if (!packet.signal.aborted || packet.signal.reason === "timeout") failures++;
      })
      .finally(() => {
        clearTimeout(timeout);
        sending = undefined;
        report();
      });
  }, SEND_MS);

  const listen = async () => {
    while (!signal.aborted) {
      try {
        const stream = new AbortController();
        const stop = () => stream.abort();
        signal.addEventListener("abort", stop, { once: true });
        // Even a silent call gets a heartbeat from the daemon every 20 seconds.
        let timeout = setTimeout(stop, 8_000);
        const read = partReader((part) => {
          clearTimeout(timeout);
          timeout = setTimeout(stop, 30_000);
          if (signal.aborted) return;
          listening = true;
          report();
          if (part.length === 2) return; // Relay keepalive.
          if (part.length) return play(part);
          hush();
          onHush();
        });
        try {
          await readAll(await listenOnCall(organizationId, callId, stream.signal), read);
        } finally {
          clearTimeout(timeout);
          signal.removeEventListener("abort", stop);
        }
      } catch {
        // The call is over, or the line broke for a moment. The state of the call says which.
      }
      if (signal.aborted) return;
      listening = false;
      report();
      await new Promise((resolve) => setTimeout(resolve, RETRY_MS));
    }
  };
  void listen();

  return {
    voice,
    progress,
    resetInput,
    setMicrophone(stream) {
      const next = sound.createMediaStreamSource(stream);
      input.disconnect();
      resetInput();
      input = next;
      input.connect(recorder);
    },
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
      sending?.abort();
      recorder.port.close();
      clearInterval(timer);
      hush();
      input.disconnect();
      recorder.disconnect();
    },
  };
}
