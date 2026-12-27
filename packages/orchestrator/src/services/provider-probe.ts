import { generateText } from 'ai';
import { keepCodexModels, releaseDay, savedCodexModels, withReleases } from './model-releases.js';
import { normalizeProviderKey } from '@ujima/framework';
import {
  CODEX_BASE_URL,
  PROVIDER_KINDS,
  classifyProviderError,
  codexFetch,
  createClaudeCodeModel,
  getDefaultOpenAiCompatBaseUrl,
  isNetworkError,
  isVoiceModel,
  openRouterRealtimeUrl,
  providerDisplayName,
  providerErrorCodeFromStatus,
  type ProviderKind,
} from '@ujima/llm';
import { isKeylessProviderKind, isRouterKind, ROUTERS, type DiscoveredModel, type RouterKind } from '@ujima/shared';
import { describeRunFailure, friendlyProviderErrorMessage } from '../utils/error-message.js';
import { codexAccessToken, readCodexLogin } from '../utils/codex-auth.js';
import { hasClaudeCodeLogin } from '../utils/claude-code-auth.js';

/** Codes a connection probe can fail with. */
export type ProviderProbeCode = 'auth' | 'no_credit' | 'unreachable' | 'rate_limited' | 'model_not_found' | 'unknown';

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
  /** Lists the models for this job. Default: chat. */
  job?: 'chat' | 'calls';
  includeReleaseDates?: boolean;
  onboarding?: boolean;
  /** Test seam. */
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

/** The lists of routers have up to 4 MB, which takes some time on a slow line. */
const ROUTER_LIST_TIMEOUT_MS = 30_000;

function isProviderKind(value: string): value is ProviderKind {
  return (PROVIDER_KINDS as readonly string[]).includes(value);
}

function failure(code: ProviderProbeCode, message: string): ProviderProbeResult {
  return { ok: false, code, message };
}

/** Some services list their models for any key, so these requests ask about the key itself. They cost nothing. */
const KEY_CHECKS: Partial<Record<ProviderKind, (send: SendRequest, baseUrl: string) => Promise<Response>>> = {
  openrouter: (send, baseUrl) => send(`${baseUrl}/key`),
  // Kilo looks at the key first and then at the question. So a good key hears that the question is empty.
  kilo: async (send, baseUrl) => {
    const answer = await send(`${baseUrl}/systemone`, '{}');
    return answer.status === 400 || answer.status === 422 ? new Response() : answer;
  },
};

/** Only an answer shows that the login still works, so this asks the smallest model for one word. */
export async function testClaudeCode(): Promise<{ ok: boolean; message: string }> {
  if (!hasClaudeCodeLogin()) return { ok: false, message: 'Claude Code login needed' };
  try {
    await generateText({
      model: createClaudeCodeModel({ modelId: 'haiku', reasoningEffort: 'none' }),
      prompt: 'Answer with OK.',
      maxRetries: 0,
      abortSignal: AbortSignal.timeout(60_000),
    });
    return { ok: true, message: 'Claude answered' };
  } catch (error) {
    return { ok: false, message: describeRunFailure(error, { providerKind: 'anthropic-claude-code' }).message };
  }
}

/** Sends a GET, or a POST when there is a body. */
type SendRequest = (url: string, body?: string) => Promise<Response>;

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
    const login = readCodexLogin();
    if (login?.apiKey) return probeProviderConnection({ ...input, provider: 'openai', apiKey: login.apiKey, baseUrl: undefined });
    return login ? checkCodex(input) : failure('auth', 'Codex login needed');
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
    url = `${configuredBaseUrl ?? 'https://generativelanguage.googleapis.com/v1beta'}/models?pageSize=1000`;
    headers['x-goog-api-key'] = apiKey;
  } else if (baseUrl) {
    // OpenRouter lists the models for calls at another address.
    url = `${kind === 'openrouter' && input.job === 'calls' ? openRouterRealtimeUrl(baseUrl) : baseUrl}/models`;
    if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
  }
  if (!url) return failure('unknown', `No test endpoint is available for ${label}.`);

  const context = { providerKind: kind, baseUrl: configuredBaseUrl, model: input.model, onboarding: input.onboarding };
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), input.timeoutMs ?? (isRouterKind(kind) ? ROUTER_LIST_TIMEOUT_MS : 15_000));
  try {
    const send: SendRequest = (target, body) =>
      (input.fetchImpl ?? fetch)(target, {
        ...(body ? { method: 'POST', body } : {}),
        headers: body ? { ...headers, 'Content-Type': 'application/json' } : headers,
        signal: controller.signal,
      });
    // The list of models for calls refuses a wrong key itself.
    const keyCheck = baseUrl && !configuredBaseUrl && input.job !== 'calls' ? await KEY_CHECKS[kind]?.(send, baseUrl) : undefined;
    const response = keyCheck && !keyCheck.ok ? keyCheck : await send(url);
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
    const listed = parseModels(await response.json().catch(() => null), kind, input.job);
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

const CODEX_SIGN_IN_ENDED = 'Your ChatGPT sign-in has ended. Sign in again.';
/** The version of the Codex program whose models Ujima asks for when none is installed. */
const CODEX_VERSION = '0.179.0';

/** Account setup needs a live response. Cached models alone cannot confirm a sign-in. */
export async function verifyChatGPTLogin(): Promise<boolean> {
  if (!readCodexLogin()?.accessToken) return false;
  return (await checkCodex({ provider: 'openai-codex', timeoutMs: 10_000 }, true)).ok;
}

/** Asks Codex for its models, which costs nothing, and keeps the list. */
async function checkCodex({ baseUrl, timeoutMs = 15_000, includeReleaseDates }: ProviderProbeInput, verify = false): Promise<ProviderProbeResult> {
  const { client_version: version = CODEX_VERSION } = await savedCodexModels();
  const url = `${baseUrl?.trim().replace(/\/+$/, '') || CODEX_BASE_URL}/models?client_version=${encodeURIComponent(version)}`;
  try {
    const response = await codexFetch(codexAccessToken)(url, { signal: AbortSignal.timeout(timeoutMs) });
    if (response.status === 401) return failure('auth', CODEX_SIGN_IN_ENDED);
    if (verify && !response.ok) return failure('unreachable', 'Could not verify ChatGPT access.');
    keepCodexModels(response.ok ? await response.json().catch(() => null) : null);
    return {
      ok: true,
      // The list is not a public service, so without a refusal the login counts.
      message: response.ok ? 'Codex login works' : `Codex login found, but Codex answered with HTTP ${response.status}`,
      ...(includeReleaseDates ? { models: await withReleases('openai-codex', []) } : {}),
    };
  } catch (error) {
    if (classifyProviderError(error).code === 'auth') return failure('auth', CODEX_SIGN_IN_ENDED);
    return failure('unreachable', "Can't reach Codex. Check your internet connection, then retry.");
  }
}

/**
 * What a model is for. `decisions`: it answers questions with a probability and cannot chat.
 * `calls`: it listens and speaks live.
 */
export type ModelJob = 'chat' | 'decisions' | 'calls';

/** Models from an OpenAI-style `{data:[{id}]}` or Gemini-style `{models:[{name}]}` listing. */
function parseModels(body: unknown, kind: string, job: ModelJob = 'chat'): DiscoveredModel[] {
  const { data, models } = (body ?? {}) as { data?: unknown; models?: unknown };
  return [data, models].flatMap((list) => (Array.isArray(list) ? list : [])).flatMap((entry: ListedModel | null) => {
    const id = entry?.id ?? entry?.name ?? entry?.model;
    if (!entry || typeof id !== 'string' || !canDo(job, kind, entry)) return [];
    const { pricing, context_window: window } = entry;
    // Behind the kind `ollama` is any server of the person: its prices can be per million, its `created` the day of the download.
    const isOwnServer = kind === 'ollama';
    const created = isOwnServer || CREATED_IS_NO_RELEASE.includes(kind) ? undefined : (entry.created_at ?? entry.created);
    return [{
      id: id.replace(/^models\//, ''),
      releasedAt: releaseDay(entry.release_date ?? entry.released ?? created),
      name: entry.display_name ?? entry.displayName ?? entry.metadata?.display_name ?? (entry.id ? entry.name : undefined),
      contextLength:
        (entry.context_length ?? entry.max_input_tokens ?? entry.max_context_length ?? entry.inputTokenLimit ??
          (typeof window === 'number' ? window : undefined)) || undefined,
      inputPrice: pricePerMillion(
        pricing?.prompt ?? (isOwnServer ? undefined : (entry.input_price ?? pricing?.input ?? pricing?.input_cost_per_token)),
      ),
      outputPrice: pricePerMillion(
        pricing?.completion ?? (isOwnServer ? undefined : (entry.output_price ?? pricing?.output ?? pricing?.output_cost_per_token)),
      ),
      tools:
        // Some lists of OpenRouter have an object here.
        [entry.supported_parameters, entry.supported_features].find(Array.isArray)?.includes('tools') ??
        entry.supports_tool_calling ??
        entry.capabilities?.supports_function_calling,
    }];
  });
}

/** Vercel gives all models the same `created`. At Eden AI it is the day when the last host was added. */
const CREATED_IS_NO_RELEASE = ['vercel', 'edenai'];

/** Leaves out the models of a list that cannot do the job. */
function canDo(job: ModelJob, kind: string, entry: ListedModel): boolean {
  const { id, type, mode = 'chat', endpoints } = entry;
  if (job === 'calls') {
    const model = (id ?? entry.name ?? '').replace(/^models\//, '');
    if (!isVoiceModel(kind, model)) return false;
    // Vercel and Google say which models are live. The others show it only in the name.
    if (kind === 'vercel') return type === 'realtime';
    if (kind === 'openrouter') {
      const { input_modalities: hears, output_modalities: says } = entry;
      // https://openrouter.ai/docs/guides/overview/multimodal/realtime: each host names the protocol of its events.
      const protocols = (endpoints ?? []).flatMap((endpoint) => (endpoint as { event_schema?: string } | null)?.event_schema ?? []);
      if (protocols.length && !protocols.includes('openai_realtime') && !/^openai\/gpt-live/.test(model)) return false;
      return !hears || !says || [hears, says].every((list) => list.some((item) => (typeof item === 'string' ? item : item.type) === 'audio'));
    }
    return kind !== 'google' || (entry.supportedGenerationMethods?.includes('bidiGenerateContent') ?? /live/.test(model));
  }
  const path = job === 'chat' ? '/chat/completions' : '/decisions';
  // OpenRouter also lists models that only batch jobs can call. The endpoints of Eden AI are objects or an empty list.
  if (endpoints?.length && endpoints.every((endpoint) => typeof endpoint === 'string' && !endpoint.endsWith(path))) return false;
  // The ids with "-batch" answer only batch jobs.
  if (kind === 'vercel') return type === (job === 'chat' ? 'language' : 'evaluation') && !id?.endsWith('-batch');
  if (job === 'decisions') return true;
  if (kind === 'meta') return !/voice|image|video|^sam/.test(id ?? '');
  // Poe says of image and video bots too that they write text. All its chat models can use tools.
  if (kind === 'poe') return entry.supported_features?.includes('tools') ?? false;
  // Requesty calls some models for decisions chat models too. Those answer questions and cannot use tools.
  return mode === 'chat' && (!entry.supports_output_questions || entry.supports_tool_calling === true);
}

/**
 * The fields read from Anthropic (`max_input_tokens`), Mistral (`max_context_length`), Google (`inputTokenLimit`)
 * and the services in `ROUTERS`. All prices are USD per token.
 */
interface ListedModel {
  created?: number;
  created_at?: string;
  released?: number;
  release_date?: string;
  id?: string;
  name?: string;
  model?: string;
  display_name?: string;
  displayName?: string;
  metadata?: { display_name?: string };
  type?: string;
  mode?: string;
  context_length?: number | null;
  max_input_tokens?: number | null;
  max_context_length?: number;
  inputTokenLimit?: number;
  supportedGenerationMethods?: string[];
  context_window?: unknown;
  endpoints?: unknown[];
  input_modalities?: (string | { type?: string })[];
  output_modalities?: (string | { type?: string })[];
  supported_parameters?: string[] | Record<string, unknown> | null;
  supported_features?: string[];
  supports_tool_calling?: boolean;
  supports_output_questions?: boolean;
  capabilities?: { supports_function_calling?: boolean } | null;
  input_price?: Price;
  output_price?: Price;
  pricing?: Partial<
    Record<'prompt' | 'completion' | 'input' | 'output' | 'input_cost_per_token' | 'output_cost_per_token', Price>
  > | null;
}

/** Negative when the price depends on the request. */
type Price = string | number | null;

function pricePerMillion(perToken: Price | undefined): number | undefined {
  const price = Number(perToken ?? NaN) * 1_000_000;
  return price >= 0 ? Number(price.toPrecision(6)) : undefined;
}

/** Where a service lists its models for decisions. Kilo has no list and takes the ones of OpenRouter. */
const DECISION_LISTS: Partial<Record<RouterKind, string>> = {
  openrouter: `${ROUTERS.openrouter.baseUrl}/models?output_modalities=decisions`,
  vercel: `${ROUTERS.vercel.baseUrl}/models`,
  requesty: `${ROUTERS.requesty.baseUrl}/models/decision`,
  edenai: `${ROUTERS.edenai.baseUrl}/alpha/decisions/models`,
};

const routerIndex = new Map<string, { models: Promise<DiscoveredModel[]>; validUntil: number }>();

/** What a service lists today for everyone, so that Ujima never ships an old list. Empty when it has no such list. */
export function publicRouterModels(router: RouterKind, job: ModelJob = 'chat'): Promise<DiscoveredModel[]> {
  if (router === 'kilo' && job === 'decisions') return publicRouterModels('openrouter', job);
  const url = job === 'chat' ? `${ROUTERS[router].baseUrl}/models` : DECISION_LISTS[router];
  if (!url) return Promise.resolve([]);
  const key = `${router} ${job}`;
  const known = routerIndex.get(key);
  if (known && Date.now() < known.validUntil) return known.models;
  const models = fetch(url, {
    headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(job === 'chat' ? ROUTER_LIST_TIMEOUT_MS : 8_000),
  }).then(async response => {
    if (!response.ok) throw new Error('Public models unavailable');
    return withReleases(router, parseModels(await response.json(), router, job));
  }).catch(() => {
    entry.validUntil = Date.now() + 60_000;
    return [];
  });
  const entry = { models, validUntil: Date.now() + 15 * 60_000 };
  routerIndex.set(key, entry);
  return models;
}
