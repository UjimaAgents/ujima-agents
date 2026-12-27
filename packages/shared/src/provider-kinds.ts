export const PROVIDER_KINDS = [
  "anthropic",
  "openai",
  "google",
  "meta",
  "openrouter",
  "vercel",
  "requesty",
  "kilo",
  "poe",
  "edenai",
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

/**
 * Services with the models of many makers behind one account and one key. All of them take the chat format of OpenAI.
 */
export const ROUTERS = {
  openrouter: {
    label: "OpenRouter",
    baseUrl: "https://openrouter.ai/api/v1",
    keyPage: "https://openrouter.ai/settings/keys",
    creditPage: "https://openrouter.ai/settings/credits",
  },
  vercel: {
    label: "Vercel AI Gateway",
    baseUrl: "https://ai-gateway.vercel.sh/v1",
    keyPage: "https://vercel.com/d?to=%2F%5Bteam%5D%2F%7E%2Fai-gateway%2Fapi-keys",
    creditPage: "https://vercel.com/d?to=%2F%5Bteam%5D%2F%7E%2Fai-gateway",
  },
  requesty: {
    label: "Requesty",
    baseUrl: "https://router.requesty.ai/v1",
    keyPage: "https://app.requesty.ai/api-keys",
    creditPage: "https://app.requesty.ai/billing",
  },
  kilo: {
    label: "Kilo",
    baseUrl: "https://ai-gateway.kilo.ai/api/v1",
    keyPage: "https://app.kilo.ai/profile",
    creditPage: "https://app.kilo.ai/profile",
  },
  poe: {
    label: "Poe",
    baseUrl: "https://api.poe.com/v1",
    keyPage: "https://poe.com/api/keys",
    creditPage: "https://poe.com/purchase_points",
  },
  edenai: {
    label: "Eden AI",
    baseUrl: "https://api.edenai.run/v3",
    keyPage: "https://app.edenai.run/",
    creditPage: "https://app.edenai.run/",
  },
} as const satisfies Partial<Record<ProviderKind, Record<"label" | "baseUrl" | "keyPage" | "creditPage", string>>>;

export type RouterKind = keyof typeof ROUTERS;

export function isRouterKind(kind: string): kind is RouterKind {
  return Object.hasOwn(ROUTERS, kind);
}

/** Direct services use the same names in run summaries and billing links. */
export const DIRECT_BILLING = {
  anthropic: { label: "Anthropic", creditPage: "https://platform.claude.com/settings/billing" },
  openai: { label: "OpenAI", creditPage: "https://platform.openai.com/settings/organization/billing/overview" },
  google: { label: "Google Gemini", creditPage: "https://aistudio.google.com/app/billing" },
  meta: { label: "Meta", creditPage: "https://dev.meta.ai/billing" },
  deepseek: { label: "DeepSeek", creditPage: "https://platform.deepseek.com/top_up" },
  xai: { label: "xAI", creditPage: "https://console.x.ai/team/default/billing" },
  mistral: { label: "Mistral", creditPage: "https://admin.mistral.ai/organization/billing" },
  kimi: { label: "Kimi", creditPage: "https://platform.moonshot.ai/console/pay" },
  zhipu: { label: "Zhipu AI", creditPage: "https://open.bigmodel.cn/finance/pay" },
  "openai-codex": { label: "OpenAI Codex", creditPage: "https://chatgpt.com/codex/settings/usage" },
  "anthropic-claude-code": { label: "Claude Code", creditPage: "https://claude.ai/settings/usage" },
} satisfies Record<Exclude<ProviderKind, keyof typeof ROUTERS | "ollama">, { label: string; creditPage: string }>;

/** Providers that run on the user's machine and need no credential. */
export function isKeylessProviderKind(kind: string): boolean {
  return kind === "ollama";
}

export const PROVIDER_AUTH_MODES = ["apikey", "chatgpt", "claude-code"] as const;
export type ProviderAuthMode = (typeof PROVIDER_AUTH_MODES)[number];

export const DEFAULT_SPIRIT_TEMPERATURE = 0.2;

export const AGENT_KIND = 'agent' as const;

/** How much a model can be told to think, from light to heavy. Empty when it cannot be told. */
export interface ReasoningModes {
  modes: { id: string; description?: string }[];
  /** The mode that the model takes without a choice, when that is known. */
  standard?: string;
}

/** A model from a provider's own model list. Many providers give little more than the id. */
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
