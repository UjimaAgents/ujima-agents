type Voices = [string, ...string[]];

/** The voices that every OpenAI voice service knows, so an agent sounds the same on every call. */
const OPENAI_VOICES: Voices = ['Marin', 'Cedar', 'Ash', 'Coral', 'Ballad', 'Echo', 'Sage', 'Shimmer', 'Verse', 'Alloy'];

/** The voices by the family of the model. A family that is not here speaks with its default voice. */
const VOICES: [family: RegExp, voices: Voices][] = [
  [/gpt-/, OPENAI_VOICES],
  [/grok/, ['Eve', 'Rex', 'Ara', 'Leo', 'Sal']],
  [/gemini/, ['Kore', 'Puck', 'Zephyr', 'Charon', 'Leda', 'Fenrir', 'Aoede', 'Orus', 'Callirrhoe', 'Enceladus']],
  [/muse/, ['Jade', 'Amber', 'Bell', 'Coffee', 'Cello', 'Flute', 'Merino', 'Iron', 'Medal', 'Gold']],
  [/glm/, ['tongtong', 'xiaochen', 'female-tianmei', 'male-qn-jingying', 'female-shaonv', 'male-qn-daxuesheng', 'lovely_girl']],
];
export const DEFAULT_VOICE = 'Default';
export const voicesOf = (model: string): Voices => VOICES.find(([family]) => family.test(model))?.[1] ?? [DEFAULT_VOICE];

export interface VoiceModel {
  /** The kind of the provider. */
  provider: string;
  model: string;
  name: string;
  /** Only when the provider publishes a price per minute. */
  centsPerMinute?: number;
}

/**
 * The best choices, the best one of each provider first. They sort the list that a provider gives, and they stand in
 * when it gives none. The prices are from the price pages of the providers.
 */
export const VOICE_MODELS: readonly VoiceModel[] = [
  { provider: 'openai', model: 'gpt-live-1.2', name: 'GPT-Live 1.2', centsPerMinute: 5 },
  { provider: 'openai', model: 'gpt-realtime-2.1-mini', name: 'GPT-Realtime 2.1 mini', centsPerMinute: 2 },
  // Half a cent for each minute, and 1.8 cents for each minute in which the voice speaks.
  { provider: 'google', model: 'gemini-live-1', name: 'Gemini Live 1', centsPerMinute: 2.3 },
  { provider: 'google', model: 'gemini-4-live', name: 'Gemini 4 Live', centsPerMinute: 2.3 },
  { provider: 'google', model: 'gemini-3.8-live', name: 'Gemini 3.8 Live', centsPerMinute: 2.3 },
  { provider: 'meta', model: 'muse-realtime-voice-1.0', name: 'Muse Realtime Voice 1.0', centsPerMinute: 2 },
  { provider: 'xai', model: 'grok-voice-latest', name: 'Grok Voice', centsPerMinute: 8 },
  { provider: 'zhipu', model: 'glm-realtime-flash', name: 'GLM-Realtime Flash' },
  { provider: 'zhipu', model: 'glm-realtime-air', name: 'GLM-Realtime Air' },
  { provider: 'openrouter', model: 'openai/gpt-live-1.2', name: 'GPT-Live 1.2', centsPerMinute: 5 },
  { provider: 'openrouter', model: 'openai/gpt-realtime-2.1-mini', name: 'GPT-Realtime 2.1 mini', centsPerMinute: 2 },
  { provider: 'openrouter', model: 'x-ai/grok-voice', name: 'Grok Voice', centsPerMinute: 8 },
  { provider: 'openrouter', model: 'meta/muse-realtime-voice-1.0', name: 'Muse Realtime Voice 1.0', centsPerMinute: 2 },
  { provider: 'vercel', model: 'openai/gpt-live-1.2', name: 'GPT-Live 1.2', centsPerMinute: 5 },
];

/**
 * The models that hold a conversation in a way that Ujima speaks. Models that only write down or translate are out,
 * and so are models that nobody can tell what to say.
 */
const TALKS: Record<string, RegExp> = {
  openai: /^gpt-(live|realtime)/,
  // The one with "thinking" wants a setting that Ujima does not send: https://vercel.com/docs/ai-gateway/modalities/realtime
  google: /^gemini-(?!.*(duplex|robotics|thinking))/,
  meta: /realtime-voice/,
  xai: /^grok-voice/,
  zhipu: /^glm-realtime/,
  // Its list says which models hear and speak.
  openrouter: /\//,
  vercel: /^openai\/gpt-live/,
};
export const isVoiceModel = (provider: string, model: string): boolean =>
  !!TALKS[provider]?.test(model) && !/transcri|translat|whisper|tts|stt|scribe|duplex/.test(model);

export const voicePrice = (provider: string, model: string): number | undefined =>
  VOICE_MODELS.find((item) => item.provider === provider && item.model === model)?.centsPerMinute ??
  // Every GPT-Live has the same price.
  (/^(openai\/)?gpt-live/.test(model) ? 5 : undefined);
