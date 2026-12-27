export interface VoiceAccount {
  /** The kind of the provider, such as `openai`. */
  provider: string;
  key: string;
  baseUrl?: string;
}

/** Sound is always PCM: 16 bit, little-endian, mono, with this many samples per second. */
export const SAMPLE_RATE = 24_000;

export interface VoiceEvents {
  /**
   * The person says something. Some models send parts as they come. The others say that the person starts, with an
   * empty text, and send the `whole` text when the person stops.
   */
  heard(text: string, whole: boolean): void;
  /** Everything the person said since the last whole text, while the person still talks. It can still change. */
  hearing(text: string): void;
  /** The voice says something. */
  said(text: string): void;
  /** The voice hands over work. Without a request, the words of the person are the request. */
  task(id: string, request?: string): void;
  /** What the call cost so far, in US cents. */
  cost(cents: number): void;
  /** Comes once. `dropped` when nobody asked for the end. */
  closed(dropped: boolean): void;
  /** The voice as sound. Comes only when the sound goes through the daemon. */
  sound?(pcm: Buffer): void;
  /** The person speaks, so sound that nobody heard yet is too late. Only when the sound goes through the daemon. */
  hush?(): void;
  /** The voice is done with an answer. Only when the sound goes through the daemon. */
  quiet?(): void;
}

export interface VoiceCall {
  /** The WebRTC answer for the browser. Absent when the sound goes through the daemon. */
  answer?: string;
  /** Takes the sound of the person when it goes through the daemon. */
  hear?(pcm: Buffer): void;
  /** Makes the voice say this in its own words. */
  tell(text: string, taskId?: string): void;
  /**
   * Something to know, about which the voice says nothing by itself. With `taskId` it says that this work needs no
   * result of its own. Absent when nobody knows whether the voice stays silent.
   */
  note?(text: string, taskId?: string): void;
  /** Gives the voice words of the conversation that it did not hear, and it answers. Only through the daemon. */
  ask?(text: string): void;
  /** Stops the answer that goes on. Not every voice can. */
  hush?(): void;
  close(): void;
}

export interface VoiceCallInput {
  account: VoiceAccount;
  model: string;
  voice: string;
  instructions: string;
  /** What to do as soon as the person is there. */
  opening: string;
  /** Nobody speaks to this voice. It gets the words of the others as text, with `ask`. Only through the daemon. */
  typed?: boolean;
  /** The language that the person most likely speaks, such as `en`. */
  language?: string;
  history: { from: 'person' | 'agent'; text: string }[];
  /** The WebRTC offer of the browser. Only OpenAI takes one. */
  offer?: string;
  events: VoiceEvents;
}

export interface ListenInput {
  account: VoiceAccount;
  model: string;
  /** Words that are hard to hear, such as names. */
  names: string[];
  /** The language that the person most likely speaks, such as `en`. */
  language?: string;
  offer?: string;
  events: VoiceEvents;
}

/** Whether somebody speaks in this sound. `level` is from 0 to 32,767. */
export const isAudible = (pcm: Buffer, level = 400) => {
  for (let at = 0; at + 1 < pcm.length; at += 16) if (Math.abs(pcm.readInt16LE(at)) > level) return true;
  return false;
};

export type ServerEvent = { type?: string; event_id?: string } & Record<string, unknown>;

/** The tool with which a voice hands work to its agent. */
export const HAND_OVER = {
  name: 'hand_over_work',
  description: 'Does real work with all your tools: apps and the browser on the computer of the person, files, commands, connected services, the web. Call it for every request to open, press, type, look up, check, write or change something. The result comes later. First say in a few words what you do. Call it again at once when the person changes, corrects or adds something while the work goes on, because the work does not hear the call.',
  parameters: {
    type: 'object',
    properties: { request: { type: 'string', description: 'What the person wants, complete, in the words of the person.' } },
    required: ['request'],
  },
};
