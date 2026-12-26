export const PROVIDER_KINDS = [
  "anthropic",
  "openai",
  "google",
  "openrouter",
  "ollama",
  "deepseek",
  "xai",
  "mistral",
  "kimi",
  "zhipu",
  "openai-codex",
  "anthropic-claude-code",
] as const;

export type ProviderKind = (typeof PROVIDER_KINDS)[number];

/** Providers that run on the user's machine and need no credential. */
export function isKeylessProviderKind(kind: string): boolean {
  return kind === "ollama";
}

export const PROVIDER_AUTH_MODES = ["apikey", "chatgpt", "claude-code"] as const;
export type ProviderAuthMode = (typeof PROVIDER_AUTH_MODES)[number];

export const DEFAULT_SPIRIT_TEMPERATURE = 0.2;

export const AGENT_KIND = 'agent' as const;

/** A model from a provider's own model list. Providers other than OpenRouter give little more than the id. */
export interface DiscoveredModel {
  releasedAt?: string;
  id: string;
  name?: string;
  /** Tokens. */
  contextLength?: number;
  /** USD per million tokens. */
  inputPrice?: number;
  outputPrice?: number;
  /** False when the provider says that the model cannot call tools, which every agent needs. */
  tools?: boolean;
}
