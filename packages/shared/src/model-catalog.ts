import type { DiscoveredModel } from "./provider-kinds.js";
export interface ProviderModelOption {
  value: string;
  label: string;
}

function normalizeProviderToken(value: string) {
  return value.trim().toLowerCase().replace(/[\s_]+/g, "-");
}

const CLAUDE_MODELS: readonly ProviderModelOption[] = [
  "claude-fable-5-2",
  "claude-opus-5-6",
  "claude-sonnet-5-6",
  "claude-haiku-5-5",
  "claude-fable-5",
  "claude-opus-4-8",
  "claude-opus-4-7",
  "claude-sonnet-4-6",
  "claude-haiku-4-5",
].map((id) => ({ value: id, label: id }));

/** Matches direct ids such as `claude-opus-5-6` and routed ones such as `anthropic/claude-opus-5-6`. */
export function isClaude5OrLater(modelId: string): boolean {
  return /claude-[a-z]+-([5-9]|\d{2})/.test(modelId);
}

export const MODEL_OPTIONS_BY_PROVIDER: Record<string, readonly ProviderModelOption[]> = {
  anthropic: CLAUDE_MODELS,
  openai: [
    { value: "gpt-5.6-sol", label: "gpt-5.6-sol" },
    { value: "gpt-5.6-terra", label: "gpt-5.6-terra" },
    { value: "gpt-5.6-luna", label: "gpt-5.6-luna" },
    { value: "gpt-5.5", label: "gpt-5.5" },
    { value: "gpt-5.4", label: "gpt-5.4" },
    { value: "gpt-5.4-mini", label: "gpt-5.4-mini" },
    { value: "gpt-5.4-nano", label: "gpt-5.4-nano" },
  ],
  google: [
    { value: "gemini-3.5-flash", label: "gemini-3.5-flash" },
    { value: "gemini-3.1-pro", label: "gemini-3.1-pro" },
    { value: "gemini-3.1-flash-lite", label: "gemini-3.1-flash-lite" },
    { value: "gemini-3-flash", label: "gemini-3-flash" },
  ],
  mistral: [
    { value: "mistral-large-latest", label: "mistral-large-latest" },
    { value: "mistral-small-4", label: "mistral-small-4" },
    { value: "mistral-medium-3-5", label: "mistral-medium-3-5" },
    { value: "mistral-large-3", label: "mistral-large-3" },
    { value: "ministral-3-14b", label: "ministral-3-14b" },
    { value: "ministral-3-8b", label: "ministral-3-8b" },
    { value: "devstral-2", label: "devstral-2" },
    { value: "codestral-2501", label: "codestral-2501" },
    { value: "pixtral-large-2411", label: "pixtral-large-2411" },
  ],
  deepseek: [
    { value: "deepseek-v4-pro", label: "deepseek-v4-pro (text-only)" },
    { value: "deepseek-v4-flash", label: "deepseek-v4-flash (text-only)" },
  ],
  xai: [
    { value: "grok-4.20", label: "grok-4.20" },
    { value: "grok-4.20-reasoning", label: "grok-4.20-reasoning" },
    { value: "grok-4.20-multi-agent", label: "grok-4.20-multi-agent" },
    { value: "grok-4.5", label: "grok-4.5" },
    { value: "grok-4.3", label: "grok-4.3" },
    { value: "grok-4-1-fast", label: "grok-4-1-fast" },
    { value: "grok-4-fast-non-reasoning", label: "grok-4-fast-non-reasoning" },
    { value: "grok-4-fast-reasoning", label: "grok-4-fast-reasoning" },
    { value: "grok-4-0709", label: "grok-4-0709" },
    { value: "grok-build-0.1", label: "grok-build-0.1" },
    { value: "grok-3", label: "grok-3" },
    { value: "grok-3-mini", label: "grok-3-mini" },
  ],
  kimi: [
    { value: "kimi-k2.7-code", label: "kimi-k2.7-code" },
    { value: "kimi-k2.7-code-highspeed", label: "kimi-k2.7-code-highspeed" },
    { value: "kimi-k2.6", label: "kimi-k2.6" },
    { value: "kimi-k2.5", label: "kimi-k2.5" },
  ],
  zhipu: [
    { value: "glm-5.2", label: "glm-5.2" },
    { value: "glm-5v-turbo", label: "glm-5v-turbo" },
    { value: "glm-5.1", label: "glm-5.1" },
    { value: "glm-5", label: "glm-5" },
    { value: "glm-5-turbo", label: "glm-5-turbo" },
    { value: "glm-4.7", label: "glm-4.7" },
    { value: "glm-4.7-flashx", label: "glm-4.7-flashx" },
    { value: "glm-4.6", label: "glm-4.6" },
    { value: "glm-4.6v", label: "glm-4.6v" },
    { value: "glm-4.5", label: "glm-4.5" },
    { value: "glm-4.5-air", label: "glm-4.5-air" },
    { value: "glm-4.5-airx", label: "glm-4.5-airx" },
  ],
  "openai-codex": [
    { value: "gpt-5.6-sol", label: "gpt-5.6-sol" },
    { value: "gpt-5.6-terra", label: "gpt-5.6-terra" },
    { value: "gpt-5.6-luna", label: "gpt-5.6-luna" },
    { value: "gpt-5.5", label: "gpt-5.5" },
    { value: "gpt-5.4", label: "gpt-5.4" },
    { value: "gpt-5.4-mini", label: "gpt-5.4-mini" },
    { value: "gpt-5.4-nano", label: "gpt-5.4-nano" },
  ],
  "anthropic-claude-code": CLAUDE_MODELS,
  openrouter: [
    { value: "openai/gpt-5.6-sol", label: "openai/gpt-5.6-sol" },
    { value: "openai/gpt-5.6-terra", label: "openai/gpt-5.6-terra" },
    { value: "openai/gpt-5.6-luna", label: "openai/gpt-5.6-luna" },
    { value: "openai/gpt-5.5", label: "openai/gpt-5.5" },
    { value: "openai/gpt-5.4", label: "openai/gpt-5.4" },
    { value: "anthropic/claude-fable-5.2", label: "anthropic/claude-fable-5.2" },
    { value: "anthropic/claude-opus-5.6", label: "anthropic/claude-opus-5.6" },
    { value: "anthropic/claude-sonnet-5.6", label: "anthropic/claude-sonnet-5.6" },
    { value: "google/gemini-3.5-flash", label: "google/gemini-3.5-flash" },
    { value: "deepseek/deepseek-v4-pro", label: "deepseek/deepseek-v4-pro (text-only)" },
    { value: "deepseek/deepseek-v4-flash", label: "deepseek/deepseek-v4-flash (text-only)" },
  ],
  ollama: [
    { value: "mistral-small3.1", label: "mistral-small3.1" },
    { value: "qwen2.5", label: "qwen2.5" },
    { value: "llama3.1", label: "llama3.1" },
  ],
};

export function getModelOptionsForProvider(provider: string): readonly ProviderModelOption[] {
  const options = MODEL_OPTIONS_BY_PROVIDER[normalizeProviderToken(provider)];
  return options ?? [];
}

const DEFAULT_MODEL_BY_PROVIDER: Record<string, string> = {
  anthropic: "claude-sonnet-4-6",
  openai: "gpt-5.4",
  google: "gemini-3.1-pro",
  mistral: "mistral-large-latest",
  deepseek: "deepseek-v4-flash",
  xai: "grok-4.3",
  kimi: "kimi-k2.5",
  zhipu: "glm-4.5",
  "openai-codex": "gpt-5.4",
  "anthropic-claude-code": "claude-sonnet-4-6",
  openrouter: "openai/gpt-5.4",
  ollama: "llama3.1",
};

export function defaultModelForProvider(provider: string): string {
  const normalized = normalizeProviderToken(provider);
  return DEFAULT_MODEL_BY_PROVIDER[normalized] ?? "";
}

/** Catalogue model for summaries and reviews, for provider kinds that have a clear cheap one. */
const BACKGROUND_MODEL_BY_PROVIDER: Record<string, string> = {
  anthropic: "claude-haiku-4-5",
  openai: "gpt-5.4-mini",
  google: "gemini-3.1-flash-lite",
  mistral: "mistral-small-4",
  deepseek: "deepseek-v4-flash",
};

/** Models with these words cannot chat, and the lists of some providers do not say so. */
const CANNOT_CHAT = /embed|image|audio|tts|speech|voice|realtime|live|transcri|whisper|moderation|rerank|ocr|dall-e|sora|veo/i;

/** Services with an address for yes or no decisions, and the model to use there until the person chooses one. */
export const DECISION_SERVICES: Partial<Record<string, { url: string; model: string }>> = {
  openrouter: { url: "https://openrouter.ai/api/v1/decisions", model: "~typesafe/jev-latest" },
  // Vercel's /v1/decisions takes another format. This address takes the same one as the others.
  vercel: { url: "https://ai-gateway.vercel.sh/typesafe/v1/systemone", model: "typesafe-ai/jev" },
  requesty: { url: "https://router.requesty.ai/v1/decisions", model: "typesafe/jev-1.16.0" },
  kilo: { url: "https://ai-gateway.kilo.ai/api/v1/systemone", model: "typesafe/jev-1.16" },
  edenai: { url: "https://api.edenai.run/v3/alpha/decisions", model: "jev-latest" },
};

/** OpenAI has one model that decides, and it also chats. */
export const OPENAI_DECISIONS = { url: "https://api.openai.com/v1/decisions", model: "gpt-6-luna" };

/** Which models can make small yes or no decisions, the best choice first. */
export function decisionModels(provider: string, listed: readonly DiscoveredModel[]): DiscoveredModel[] {
  const kind = normalizeProviderToken(provider);
  const service = kind === "openai" ? OPENAI_DECISIONS : DECISION_SERVICES[kind];
  const best = service?.model ?? BACKGROUND_MODEL_BY_PROVIDER[kind];
  const isSmall = ({ id }: DiscoveredModel) => /\b(mini|nano|haiku|flash|lite|small|ministral|air|fast|luna)\b/i.test(id);
  const rank = (model: DiscoveredModel) => (model.id === best ? 0 : isSmall(model) ? 1 : 2);
  return listed
    .filter(({ id }) => !CANNOT_CHAT.test(id))
    .sort((a, b) => rank(a) - rank(b) || (b.releasedAt ?? "").localeCompare(a.releasedAt ?? ""));
}

/** The model that decides until the person chooses one. `listed` can be empty or hold only chat models. */
export function defaultDecisionModel(provider: string, listed: readonly DiscoveredModel[]): string {
  const kind = normalizeProviderToken(provider);
  const service = DECISION_SERVICES[kind];
  if (service) return service.model;
  return decisionModels(kind, listed)[0]?.id ?? BACKGROUND_MODEL_BY_PROVIDER[kind] ?? defaultModelForProvider(kind);
}

/** The model for background work: a cheap one from the same provider, or `mainModel` when there is none. */
export function backgroundModelFor(
  provider: { kind: string; baseUrl?: string; models?: readonly string[] },
  mainModel: string,
): string {
  const cheap = BACKGROUND_MODEL_BY_PROVIDER[normalizeProviderToken(provider.kind)];
  const alreadySmall = /-(mini|nano|haiku|flash|lite|small)\b/.test(mainModel);
  // An empty list means the operator set no limit. A custom endpoint may not serve the catalogue.
  const unavailable = provider.baseUrl || (provider.models?.length && !provider.models.includes(cheap ?? ""));
  return !cheap || alreadySmall || unavailable ? mainModel : cheap;
}
