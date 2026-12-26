import { releaseDay, withReleases } from './model-releases.js';
import { normalizeProviderKey } from '@ujima/framework';
import {
  PROVIDER_KINDS,
  getDefaultOpenAiCompatBaseUrl,
  isNetworkError,
  providerDisplayName,
  providerErrorCodeFromStatus,
  type ProviderKind,
} from '@ujima/llm';
import { isKeylessProviderKind, type DiscoveredModel } from '@ujima/shared';
import { friendlyProviderErrorMessage } from '../utils/error-message.js';
import { hasCodexAccessToken } from '../utils/codex-auth.js';
import { hasClaudeCodeLogin } from '../utils/claude-code-auth.js';

/** Codes a connection probe can fail with. */
export type ProviderProbeCode = 'auth' | 'unreachable' | 'rate_limited' | 'model_not_found' | 'unknown';

export type ProviderProbeResult =
  | { ok: true; message: string; models?: DiscoveredModel[] }
  | { ok: false; code: ProviderProbeCode; message: string };

export interface ProviderProbeInput {
  /** Provider name/kind (`openai`, `Ollama`, `openai-codex`, ...). */
  provider: string;
  apiKey?: string;
  baseUrl?: string;
  /** When given and the provider lists models, verify this one exists. */
  model?: string;
  includeReleaseDates?: boolean;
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
 * Shared by the model fields and Settings → Providers "Test" (saved
 * credentials) and onboarding (credentials typed into the wizard, before any
 * organization exists).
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
      ? { ok: true, message: 'Codex login configured', ...(input.includeReleaseDates ? { models: await withReleases(kind, []) } : {}) }
      : failure('auth', 'Codex login needed');
  }
  if (kind === 'anthropic-claude-code') {
    return hasClaudeCodeLogin()
      ? { ok: true, message: 'Claude Code login configured', ...(input.includeReleaseDates ? { models: await withReleases(kind, []) } : {}) }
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
    url = 'https://generativelanguage.googleapis.com/v1beta/models?pageSize=1000';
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
    const get = (target: string) => (input.fetchImpl ?? fetch)(target, { headers, signal: controller.signal });
    // OpenRouter lists its models for any key, so ask about the key first.
    const keyCheck = kind === 'openrouter' && !configuredBaseUrl ? await get(`${baseUrl}/key`) : null;
    const response = keyCheck && !keyCheck.ok ? keyCheck : await get(url);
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
    const listed = parseModels(await response.json().catch(() => null), kind);
    const models = input.includeReleaseDates ? await withReleases(kind, listed) : listed;
    const wanted = input.model?.trim();
    if (wanted && models.length > 0 && !models.some(({ id }) => id === wanted || id === `${wanted}:latest`)) {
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

/** Models from an OpenAI-style `{data:[{id}]}` or Gemini-style `{models:[{name}]}` listing. */
function parseModels(body: unknown, kind: string, endpoint = '/chat/completions'): DiscoveredModel[] {
  const { data, models } = (body ?? {}) as { data?: unknown; models?: unknown };
  return [data, models].flatMap((list) => (Array.isArray(list) ? list : [])).flatMap((entry: ListedModel | null) => {
    const id = entry?.id ?? entry?.name ?? entry?.model;
    if (!entry || typeof id !== 'string') return [];
    // OpenRouter also lists models that only batch jobs can call.
    if (entry.endpoints && !entry.endpoints.some((path) => path.endsWith(endpoint))) return [];
    const contextLength =
      entry.context_length ?? entry.max_input_tokens ?? entry.max_context_length ?? entry.inputTokenLimit;
    return [{
      id: id.replace(/^models\//, ''),
      // Local servers often report the pull or build timestamp as created.
      releasedAt: releaseDay(entry.release_date) ?? (kind === 'ollama' ? undefined : releaseDay(entry.created_at ?? entry.created)),
      name: entry.display_name ?? entry.displayName ?? (entry.id ? entry.name : undefined),
      contextLength: contextLength || undefined,
      inputPrice: pricePerMillion(entry.pricing?.prompt),
      outputPrice: pricePerMillion(entry.pricing?.completion),
      tools: entry.supported_parameters?.includes('tools'),
    }];
  });
}

/** The fields read from OpenRouter, Anthropic (`max_input_tokens`), Mistral (`max_context_length`) and Google. */
interface ListedModel {
  created?: number;
  created_at?: string;
  release_date?: string;
  id?: string;
  name?: string;
  model?: string;
  display_name?: string;
  displayName?: string;
  context_length?: number;
  max_input_tokens?: number | null;
  max_context_length?: number;
  inputTokenLimit?: number;
  endpoints?: string[];
  supported_parameters?: string[];
  /** USD per token, as text. Negative when the price depends on the request. */
  pricing?: { prompt?: string; completion?: string };
}

function pricePerMillion(perToken: string | undefined): number | undefined {
  const price = Number(perToken ?? NaN) * 1_000_000;
  return price >= 0 ? Number(price.toPrecision(6)) : undefined;
}

const routerIndex = new Map<RouterModelKind, { models: Promise<DiscoveredModel[]>; validUntil: number }>();

/** `decisions`: models that answer questions with a probability. They cannot chat. */
export type RouterModelKind = 'chat' | 'decisions';

/** What OpenRouter lists today, so that Ujima never ships an old list. */
export function publicRouterModels(kind: RouterModelKind = 'chat'): Promise<DiscoveredModel[]> {
  const known = routerIndex.get(kind);
  if (known && Date.now() < known.validUntil) return known.models;
  const decisions = kind === 'decisions';
  const models = fetch(`https://openrouter.ai/api/v1/models${decisions ? '?output_modalities=decisions' : ''}`, {
    headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(8000),
  }).then(async response => {
    if (!response.ok) throw new Error('Public models unavailable');
    const listed = parseModels(await response.json(), 'openrouter', decisions ? '/decisions' : undefined);
    return withReleases('openrouter', listed);
  }).catch(() => {
    entry.validUntil = Date.now() + 60_000;
    return [];
  });
  const entry = { models, validUntil: Date.now() + 15 * 60_000 };
  routerIndex.set(kind, entry);
  return models;
}
