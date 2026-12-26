export interface ProviderModelOption {
  value: string;
  label: string;
}

function normalizeProviderToken(value: string) {
  return value.trim().toLowerCase().replace(/[\s_]+/g, "-");
}

const sameLabel = (...ids: string[]): readonly ProviderModelOption[] => ids.map((id) => ({ value: id, label: id }));

const CLAUDE_MODELS = sameLabel(
  "claude-fable-5-2",
  "claude-opus-5-6",
  "claude-sonnet-5-6",
  "claude-haiku-5-5",
  "claude-fable-5",
  "claude-opus-4-8",
  "claude-opus-4-7",
  "claude-sonnet-4-6",
  "claude-haiku-4-5",
);

/** OpenRouter, Vercel and Kilo use the same ids. */
const ROUTED_MODELS: readonly ProviderModelOption[] = [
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
];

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
  meta: sameLabel("muse-spark-1.3", "muse-wonder-1.0", "muse-ember-1.1", "muse-spark-1.2"),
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
  openrouter: ROUTED_MODELS,
  vercel: ROUTED_MODELS,
  kilo: ROUTED_MODELS,
  requesty: sameLabel(
    "openai/gpt-5.6-sol",
    "openai/gpt-5.6-terra",
    "openai/gpt-5.6-luna",
    "openai/gpt-5.5",
    "openai/gpt-5.4",
    "anthropic/claude-fable-5.2",
    "anthropic/claude-opus-5-6",
    "anthropic/claude-sonnet-5-6",
    "anthropic/claude-haiku-5-5",
    "google/gemini-3.5-flash",
  ),
  poe: sameLabel(
    "gpt-5.4",
    "gpt-5.4-mini",
    "claude-opus-5.6",
    "claude-sonnet-5.6",
    "claude-haiku-5.5",
    "gemini-3.5-flash",
  ),
  edenai: sameLabel(
    "gpt-5.6-sol",
    "gpt-5.6-terra",
    "gpt-5.6-luna",
    "gpt-5.5",
    "gpt-5.4",
    "claude-fable-5-2",
    "claude-opus-5-6",
    "claude-sonnet-5-6",
    "claude-haiku-5.5",
    "gemini-3.5-flash",
  ),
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
  meta: "muse-spark-1.3",
  mistral: "mistral-large-latest",
  deepseek: "deepseek-v4-flash",
  xai: "grok-4.3",
  kimi: "kimi-k2.5",
  zhipu: "glm-4.5",
  "openai-codex": "gpt-5.4",
  "anthropic-claude-code": "claude-sonnet-4-6",
  openrouter: "openai/gpt-5.4",
  vercel: "openai/gpt-5.4",
  kilo: "openai/gpt-5.4",
  requesty: "openai/gpt-5.4",
  poe: "gpt-5.4",
  edenai: "gpt-5.4",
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
  meta: "muse-ember-1.1",
  mistral: "mistral-small-4",
  deepseek: "deepseek-v4-flash",
  poe: "claude-haiku-5.5",
};

/** The model for background work: a cheap one from the same provider, or `mainModel` when there is none. */
export function backgroundModelFor(
  provider: { kind: string; baseUrl?: string; models?: readonly string[] },
  mainModel: string,
): string {
  const cheap = BACKGROUND_MODEL_BY_PROVIDER[normalizeProviderToken(provider.kind)];
  const alreadySmall = /-(mini|nano|haiku|flash|lite|small|ember)\b/.test(mainModel);
  // An empty list means the operator set no limit. A custom endpoint may not serve the catalogue.
  const unavailable = provider.baseUrl || (provider.models?.length && !provider.models.includes(cheap ?? ""));
  return !cheap || alreadySmall || unavailable ? mainModel : cheap;
}
