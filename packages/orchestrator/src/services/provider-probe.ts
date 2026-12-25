import { normalizeProviderKey } from '@ujima/framework';
import {
  PROVIDER_KINDS,
  getDefaultOpenAiCompatBaseUrl,
  isNetworkError,
  providerDisplayName,
  providerErrorCodeFromStatus,
  type ProviderKind,
} from '@ujima/llm';
import { isKeylessProviderKind } from '@ujima/shared';
import { friendlyProviderErrorMessage } from '../utils/error-message.js';
import { hasCodexAccessToken } from '../utils/codex-auth.js';
import { hasClaudeCodeLogin } from '../utils/claude-code-auth.js';

/** Codes a connection probe can fail with. */
export type ProviderProbeCode = 'auth' | 'unreachable' | 'rate_limited' | 'model_not_found' | 'unknown';

export type ProviderProbeResult =
  | { ok: true; message: string; models?: string[] }
  | { ok: false; code: ProviderProbeCode; message: string };

export interface ProviderProbeInput {
  /** Provider name/kind (`openai`, `Ollama`, `openai-codex`, ...). */
  provider: string;
  apiKey?: string;
  baseUrl?: string;
  /** When given and the provider lists models, verify this one exists. */
  model?: string;
  /** Test seam. */
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

function isProviderKind(value: string): value is ProviderKind {
  return (PROVIDER_KINDS as readonly string[]).includes(value);
}

function failure(code: ProviderProbeCode, message: string): ProviderProbeResult {
  return { ok: false, code, message };
}

/**
 * Live connectivity check for a provider: lists models with the given key.
 * Shared by Settings → Providers "Test" (saved credentials) and onboarding
 * (credentials typed into the wizard, before any organization exists).
 * Never throws.
 */
export async function probeProviderConnection(input: ProviderProbeInput): Promise<ProviderProbeResult> {
  const kind = normalizeProviderKey(input.provider);
  if (!isProviderKind(kind)) {
    return failure('unknown', `Unknown provider "${input.provider}".`);
  }
  const label = providerDisplayName(kind);

  if (kind === 'openai-codex') {
    return hasCodexAccessToken()
      ? { ok: true, message: 'Codex login configured' }
      : failure('auth', 'Codex login needed');
  }
  if (kind === 'anthropic-claude-code') {
    return hasClaudeCodeLogin()
      ? { ok: true, message: 'Claude Code login configured' }
      : failure('auth', 'Claude Code login needed');
  }

  const apiKey = input.apiKey?.trim() ?? '';
  if (!apiKey && !isKeylessProviderKind(kind)) {
    return failure('auth', `Enter an API key for ${label}.`);
  }

  const configuredBaseUrl = input.baseUrl?.trim().replace(/\/+$/, '') || undefined;
  const baseUrl = configuredBaseUrl ?? getDefaultOpenAiCompatBaseUrl(kind);
  const headers: Record<string, string> = { Accept: 'application/json' };
  let url: string | undefined;
  if (kind === 'anthropic') {
    url = configuredBaseUrl ? `${configuredBaseUrl}/models` : 'https://api.anthropic.com/v1/models?limit=1000';
    headers['x-api-key'] = apiKey;
    headers['anthropic-version'] = '2023-06-01';
  } else if (kind === 'google') {
    url = 'https://generativelanguage.googleapis.com/v1beta/models';
    headers['x-goog-api-key'] = apiKey;
  } else if (baseUrl) {
    url = `${baseUrl}/models`;
    if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
  }
  if (!url) return failure('unknown', `No test endpoint is available for ${label}.`);

  const context = { providerKind: kind, baseUrl: configuredBaseUrl, model: input.model };
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), input.timeoutMs ?? 15_000);
  try {
    const response = await (input.fetchImpl ?? fetch)(url, { headers, signal: controller.signal });
    if (!response.ok) {
      const body = await response.text().catch(() => '');
      // A 404 on the model *listing* endpoint means a wrong base URL, not a
      // missing model — don't reuse the chat-call mapping for it.
      const status = providerErrorCodeFromStatus(response.status, body);
      const code: ProviderProbeCode = status === 'model_not_found' || status === 'not_configured' ? 'unknown' : status;
      return failure(
        code,
        friendlyProviderErrorMessage(code, context) ??
          `${label} rejected the request (HTTP ${response.status}).`,
      );
    }
    const models = parseModelIds(await response.json().catch(() => null));
    const wanted = input.model?.trim();
    if (wanted && models.length > 0 && !models.some((id) => id === wanted || id === `${wanted}:latest`)) {
      return failure('model_not_found', friendlyProviderErrorMessage('model_not_found', { ...context, model: wanted }) ?? `Model "${wanted}" isn't available on ${label}.`);
    }
    return { ok: true, message: 'Provider connection verified', ...(models.length > 0 ? { models } : {}) };
  } catch (error) {
    if (controller.signal.aborted || isNetworkError(error)) {
      return failure('unreachable', friendlyProviderErrorMessage('unreachable', context) ?? `Can't reach ${label}. Check that it's running, then retry.`);
    }
    return failure('unknown', `${label} connection failed. Check the endpoint and network.`);
  } finally {
    clearTimeout(timeout);
  }
}

/** Model ids from an OpenAI-style `{data:[{id}]}` or Gemini-style `{models:[{name}]}` listing. */
function parseModelIds(body: unknown): string[] {
  if (!body || typeof body !== 'object') return [];
  const record = body as { data?: unknown; models?: unknown };
  const ids: string[] = [];
  if (Array.isArray(record.data)) {
    for (const entry of record.data) {
      const id = (entry as { id?: unknown })?.id;
      if (typeof id === 'string') ids.push(id);
    }
  }
  if (Array.isArray(record.models)) {
    for (const entry of record.models) {
      const name = (entry as { name?: unknown; model?: unknown })?.name ?? (entry as { model?: unknown })?.model;
      if (typeof name === 'string') ids.push(name.replace(/^models\//, ''));
    }
  }
  return ids;
}
