// Thin shim: classification lives in @ujima/agent-core's error-classification
// (owned by the agent loop). This module only renders messages and must keep
// its exported `errorMessage` signature stable.

import { isContextLengthExceededError } from '@ujima/agent-core';
import { normalizeProviderKey } from '@ujima/framework';
import {
  classifyProviderError,
  getDefaultOpenAiCompatBaseUrl,
  providerDisplayName,
  type ProviderErrorCode,
  type ProviderKind,
} from '@ujima/llm';

const CONTEXT_WINDOW_EXCEEDED_MESSAGE =
  'Context window exceeded — the conversation is too long for this model. Archive the conversation or choose a model with a larger context window in Settings → Team.';

export function errorMessage(error: unknown): string {
  if (error instanceof Error) {
    const cause = causeMessage(error);
    if (cause) return cause;
    return error.message || 'Unknown error';
  }
  return String(error);
}

function causeMessage(error: Error): string | null {
  if (isContextLengthExceededError(error)) {
    return CONTEXT_WINDOW_EXCEEDED_MESSAGE;
  }
  const cause = (error as { cause?: unknown }).cause;
  if (cause instanceof Error) {
    return causeMessage(cause);
  }
  if (cause && typeof cause === 'object') {
    const record = cause as Record<string, unknown>;
    if (typeof record.message === 'string' && typeof record.code === 'string') {
      return `${record.code}: ${record.message}`;
    }
  }
  return null;
}
// ── Provider failures → actionable copy ──────────────────────────────────
//
// Classification lives in @ujima/llm (`classifyProviderError`). This half
// renders it for humans: the run summary gets the friendly sentence, the
// raw provider text stays in logs and the run's error step detail.

export interface RunFailureContext {
  /** During setup the connection is edited right on the form. */
  onboarding?: boolean;
  /** Display name of the agent whose turn failed. */
  agentName?: string;
  /** Provider kind (`openai`, `ollama`, ...) the agent is configured for. */
  providerKind?: string;
  /** Configured base URL; falls back to the kind's default. */
  baseUrl?: string;
  /** Model id the agent is configured for. */
  model?: string;
}

export interface RunFailure {
  /** User-facing copy for `run.summary`. */
  message: string;
  /** Machine code for `run.errorCode`; absent for unclassified failures. */
  code?: ProviderErrorCode;
  /** Raw provider detail for logs / run-step details. */
  detail: string;
}

const PROVIDERS_SETTINGS_PATH = 'Settings → Providers';

/** Providers that use a sign-in on this computer, with the way to renew it. */
const SIGN_IN_AGAIN: Record<string, string> = {
  'openai-codex': `Reconnect it in ${PROVIDERS_SETTINGS_PATH}`,
  'anthropic-claude-code': 'Run "claude auth login"',
};

const DEFAULT_PROVIDER_ORIGINS: Record<string, string> = {
  anthropic: 'https://api.anthropic.com',
  google: 'https://generativelanguage.googleapis.com',
};

function displayBaseUrl(kind: string | undefined, configured: string | undefined, fromError: string | undefined): string | undefined {
  const raw =
    configured ??
    (kind ? getDefaultOpenAiCompatBaseUrl(kind as ProviderKind) ?? DEFAULT_PROVIDER_ORIGINS[kind] : undefined) ??
    originOf(fromError);
  return raw?.replace(/\/+$/, '').replace(/\/v1$/, '');
}

function originOf(url: string | undefined): string | undefined {
  if (!url) return undefined;
  try {
    return new URL(url).origin;
  } catch {
    return undefined;
  }
}

/** Friendly copy for a classified provider failure, or null when unclassified. */
export function friendlyProviderErrorMessage(
  code: ProviderErrorCode,
  context: RunFailureContext & { url?: string } = {},
): string | null {
  const kind = context.providerKind?.trim().toLowerCase() || undefined;
  const provider = providerDisplayName(kind);
  const isOllama = kind === 'ollama';
  const signInAgain = SIGN_IN_AGAIN[kind ?? ''];
  switch (code) {
    case 'no_credit':
      return `${provider} has no credit left.`;
    case 'auth':
      if (context.onboarding) return `${provider} rejected the API key. Check it and try again.`;
      if (signInAgain) return `${provider} rejected your sign-in. ${signInAgain}, then retry.`;
      return `${provider} rejected the API key. Update it in ${PROVIDERS_SETTINGS_PATH}, then retry.`;
    case 'unreachable': {
      const baseUrl = displayBaseUrl(kind, context.baseUrl, context.url);
      const action = isOllama ? 'Start it with "ollama serve"' : "Check that it's running";
      const next = context.baseUrl && !context.onboarding ? ` or change its address in ${PROVIDERS_SETTINGS_PATH}` : ', then retry';
      return `Can't reach ${provider}${baseUrl ? ` at ${baseUrl}` : ''}. ${action}${next}.`;
    }
    case 'rate_limited':
      if (signInAgain && !context.onboarding) return `${provider} is limiting your usage. Choose a fallback model in ${PROVIDERS_SETTINGS_PATH}.`;
      return `${provider} is rate-limiting requests. Wait a minute, then retry.`;
    case 'not_configured':
      return `No model provider is connected for ${context.agentName ?? 'this agent'}. Add one in ${PROVIDERS_SETTINGS_PATH}.`;
    case 'model_not_found': {
      const model = context.model ? `Model "${context.model}"` : 'The selected model';
      const base = `${model} isn't available on ${provider}. Pick another model${context.onboarding ? "" : " in Settings → Team"}`;
      return isOllama && context.model ? `${base}, or run: ollama pull ${context.model}` : `${base}.`;
    }
    default:
      return null;
  }
}

/**
 * Turn a failed agent turn's error into `{ message, code, detail }`.
 * Unclassified errors keep the existing {@link errorMessage} text.
 */
export function describeRunFailure(error: unknown, context: RunFailureContext = {}): RunFailure {
  const classified = classifyProviderError(error);
  const friendly = friendlyProviderErrorMessage(classified.code, { ...context, url: classified.url });
  if (!friendly) {
    return { message: errorMessage(error), detail: classified.detail };
  }
  // A plan's usage limit can last for hours, and only the provider's own words say so.
  const showReason =
    classified.code !== 'no_credit' && classified.code !== 'unreachable' && SIGN_IN_AGAIN[context.providerKind ?? ''] !== undefined;
  return {
    message: showReason ? `${friendly} (${errorMessage(error)})` : friendly,
    code: classified.code,
    detail: classified.detail,
  };
}

/**
 * Resolve the provider/model an agent is configured for, for error copy.
 * Best-effort: any lookup failure yields a partial context.
 */
export function runFailureContextForMember(
  team: {
    getAgent(name: string): { roleName: string } | undefined;
    getRole(name: string): { provider?: string; model?: string } | undefined;
    getProvider(name: string): { kind: string; baseUrl?: string; defaultModel?: string } | undefined;
  } | null | undefined,
  member: { id: string; name: string; llm?: string; model?: string; roleName?: string } | null | undefined,
): RunFailureContext {
  if (!member) return {};
  const context: RunFailureContext = { agentName: member.name };
  try {
    const agent = team?.getAgent(member.id) ?? team?.getAgent(member.name);
    const role = team?.getRole(agent?.roleName ?? member.roleName ?? '');
    const providerName = (member.llm ?? role?.provider ?? '').trim();
    if (!providerName) return context;
    const provider = team?.getProvider(normalizeProviderKey(providerName));
    context.providerKind = provider?.kind ?? normalizeProviderKey(providerName);
    context.baseUrl = provider?.baseUrl;
    context.model = member.model ?? role?.model ?? provider?.defaultModel;
  } catch {
    // Partial context still yields useful copy.
  }
  return context;
}
