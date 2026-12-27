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

/** What a call costs. */
export interface VoicePrice {
  centsPerMinute?: number;
  /** The provider counts tokens, so long calls cost more per minute. */
  priceRises?: boolean;
  /** US dollars per million audio tokens, when nobody says how many of them a minute has. */
  audioTokens?: { heard: number; spoken: number };
}

export interface VoiceModel {
  /** The kind of the provider. */
  provider: string;
  model: string;
  name: string;
  centsPerMinute?: number;
}

/**
 * The best choices, the best one of each provider first. They sort the list that a provider gives, and they stand in
 * when it gives none. The prices are from the price pages of the providers, and only count when `livePrice` has none.
 */
export const VOICE_MODELS: readonly VoiceModel[] = [
  { provider: 'openai', model: 'gpt-live-1.2', name: 'GPT-Live 1.2', centsPerMinute: 5 },
  { provider: 'openai', model: 'gpt-realtime-2.1-mini', name: 'GPT-Realtime 2.1 mini', centsPerMinute: 1.8 },
  { provider: 'google', model: 'gemini-live-1', name: 'Gemini Live 1', centsPerMinute: 1.4 },
  { provider: 'google', model: 'gemini-4-live', name: 'Gemini 4 Live', centsPerMinute: 1.4 },
  { provider: 'google', model: 'gemini-3.8-live', name: 'Gemini 3.8 Live', centsPerMinute: 1.4 },
  { provider: 'meta', model: 'muse-realtime-voice-1.0', name: 'Muse Realtime Voice 1.0', centsPerMinute: 2 },
  { provider: 'xai', model: 'grok-voice-latest', name: 'Grok Voice', centsPerMinute: 8 },
  { provider: 'zhipu', model: 'glm-realtime-flash', name: 'GLM-Realtime Flash' },
  { provider: 'zhipu', model: 'glm-realtime-air', name: 'GLM-Realtime Air' },
  { provider: 'openrouter', model: 'openai/gpt-live-1.2', name: 'GPT-Live 1.2', centsPerMinute: 5 },
  { provider: 'openrouter', model: 'openai/gpt-realtime-2.1-mini', name: 'GPT-Realtime 2.1 mini', centsPerMinute: 1.8 },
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

/** How many audio tokens a second has, heard and spoken. Only what the makers publish. */
const TOKENS_PER_SECOND: [family: RegExp, heard: number, spoken: number][] = [
  [/gpt-realtime/, 10, 20], // https://platform.openai.com/docs/guides/realtime-costs
  [/gemini/, 25, 25], // https://ai.google.dev/gemini-api/docs/live-api/best-practices
  [/qwen.*omni/, 7, 12.5], // https://www.alibabacloud.com/help/en/model-studio/realtime
  [/realtime-flash-1/, 12.5, 20], // https://learn.microsoft.com/en-us/azure/ai-services/speech-service/voice-live
];

/** The price that Ujima knows by itself. */
export const knownPrice = (provider: string, model: string): VoicePrice => {
  const centsPerMinute = voicePrice(provider, model);
  const rises = TOKENS_PER_SECOND.some(([family]) => family.test(model));
  return centsPerMinute === undefined ? {} : { centsPerMinute, ...(rises ? { priceRises: true } : {}) };
};

/**
 * The price of a live model from what OpenRouter publishes about it. For models that count time, `prompt` is the
 * price of a minute or an hour, and only the description says which. Nothing when it says neither.
 */
export function livePrice(model: string, { description = '', pricing }: LivePricing): VoicePrice | undefined {
  const dollars = (part: keyof NonNullable<typeof pricing>) => Number(pricing?.[part] ?? NaN);
  const [heard, spoken, time] = [dollars('audio'), dollars('audio_output'), dollars('prompt')];
  if (heard >= 0 && spoken >= 0) {
    const rate = TOKENS_PER_SECOND.find(([family]) => family.test(model));
    if (!rate) return { audioTokens: { heard: precise(heard * 1_000_000), spoken: precise(spoken * 1_000_000) } };
    // The model hears the whole minute and speaks for half of it.
    return { centsPerMinute: precise((rate[1] * 60 * heard + rate[2] * 30 * spoken) * 100), priceRises: true };
  }
  const minutes = /per (session[- ])?minute/i.test(description) ? 1 : /per (session[- ])?hour/i.test(description) ? 60 : undefined;
  if (!minutes || !(time > 0)) return undefined;
  return { centsPerMinute: precise((time * 100) / minutes), ...(/tokens/i.test(description) ? { priceRises: true } : {}) };
}
const precise = (value: number) => Number(value.toPrecision(3));

/** A part of https://openrouter.ai/api/v1/models/{model}/endpoints. All prices are US dollars. */
export interface LivePricing {
  description?: string;
  pricing?: Partial<Record<'prompt' | 'audio' | 'audio_output', string | number | null>>;
}
