// Provider-error classification shared by every adapter (AI SDK, the
// Codex/Claude Code transports).
//
// Adapters surface failures in different shapes — `LLMError` with a code,
// AI SDK `APICallError` with a `statusCode`, `RetryError` wrapping the last
// attempt, bare `TypeError: fetch failed` with an errno-style `cause`, or a
// plain `Error` whose text is the only signal (Claude Code SDK). This module
// folds all of them into one small set of machine codes so callers can pick
// user-facing copy without re-parsing provider responses.

import { DIRECT_BILLING, ROUTERS } from '@ujima/shared';

export const PROVIDER_ERROR_CODES = [
  'auth',
  'no_credit',
  'unreachable',
  'rate_limited',
  'model_not_found',
  'not_configured',
  'unknown',
] as const;
export type ProviderErrorCode = (typeof PROVIDER_ERROR_CODES)[number];

export interface ClassifiedProviderError {
  code: ProviderErrorCode;
  /** HTTP status when the failure came from a provider response. */
  status?: number;
  /** Request URL when the adapter recorded one (AI SDK `APICallError.url`). */
  url?: string;
  /** Raw, unfriendly detail — for logs and run-step details only. */
  detail: string;
}

const NETWORK_ERROR_CODES = new Set([
  'ECONNREFUSED',
  'ENOTFOUND',
  'ECONNRESET',
  'EAI_AGAIN',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'ETIMEDOUT',
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_SOCKET',
  // Bun's fetch uses its own names.
  'ConnectionRefused',
  'ConnectionClosed',
  'FailedToOpenSocket',
]);

const NETWORK_MESSAGE_PATTERN =
  /fetch failed|ECONNREFUSED|ENOTFOUND|EAI_AGAIN|EHOSTUNREACH|ENETUNREACH|Unable to connect|connection refused|socket hang up|getaddrinfo|WebSocket connect (?:failed|timed out)/i;
const MODEL_NOT_FOUND_PATTERN =
  /model[^\n]{0,80}\bnot found\b|model_not_found|\bno such model\b|unknown model|model[^\n]{0,80}does not exist|try pulling it first/i;
const AUTH_PATTERN =
  /invalid[ _-]?api[ _-]?key|incorrect api key|invalid x-api-key|authentication[ _]error|\bunauthori[sz]ed\b|not logged in|login (?:needed|required)|invalid_api_key|\b401\b/i;
const NO_CREDIT_PATTERN = /\binsufficient_quota\b|credit balance is too low|\b(?:HTTP|returned) 402\b/i;
const RATE_LIMIT_PATTERN = /rate[ _-]?limit|too many requests|\b429\b/i;
// Text-only classification is restricted to errors that demonstrably came
// from a model transport, so an unrelated failure that happens to say
// "unauthorized" (a tool, the filesystem) is never blamed on the provider.
const PROVIDER_ORIGIN_PATTERN = /Claude Code|Codex|returned \d{3}\b|OpenAI|Anthropic|Ollama/i;

/** Classify an HTTP status (plus the response body, when known). */
export function providerErrorCodeFromStatus(status: number, body = ''): ProviderErrorCode {
  if (status === 402 || NO_CREDIT_PATTERN.test(body)) return 'no_credit';
  if (status === 401 || status === 403) return 'auth';
  if (status === 429) return 'rate_limited';
  if (status === 404) return 'model_not_found';
  if ((status === 400 || status === 422) && MODEL_NOT_FOUND_PATTERN.test(body)) return 'model_not_found';
  return 'unknown';
}

/** True when the error (or any cause) is a connection-level failure. */
export function isNetworkError(error: unknown): boolean {
  return walkErrorChain(error).some((link) => {
    const code = readString(link, 'code') ?? readString(link, 'errno');
    if (code && NETWORK_ERROR_CODES.has(code)) return true;
    const message = readString(link, 'message') ?? '';
    return NETWORK_MESSAGE_PATTERN.test(message);
  });
}

// How providers and HTTP clients describe a stream that ended early.
const BROKEN_STREAM_PATTERN =
  /\bterminated\b|other side closed|premature close|socket connection was closed|network error|overloaded|server_error|internal server error|service unavailable/i;

/** True when the same request can succeed a moment later. Takes a bare message too. */
export function isTransientProviderError(error: unknown): boolean {
  const failure = typeof error === 'string' ? { message: error } : error;
  const { code } = classifyProviderError(failure);
  if (code === 'unreachable' || code === 'rate_limited') return true;
  if (code !== 'unknown') return false;
  return walkErrorChain(failure).some((link) => {
    const status = readNumber(link, 'statusCode') ?? readNumber(link, 'status') ?? 0;
    if (status >= 500) return true;
    return ['type', 'code', 'message'].some((key) => BROKEN_STREAM_PATTERN.test(readString(link, key) ?? ''));
  });
}

const LLM_ERROR_CODE_MAP: Record<string, ProviderErrorCode> = {
  auth: 'auth',
  no_credit: 'no_credit',
  unreachable: 'unreachable',
  rate_limited: 'rate_limited',
  model_not_found: 'model_not_found',
  not_configured: 'not_configured',
};

/**
 * Fold any provider failure into a {@link ProviderErrorCode}. Never throws;
 * returns `code: 'unknown'` when nothing matched.
 */
export function classifyProviderError(error: unknown): ClassifiedProviderError {
  const chain = walkErrorChain(error);
  const detail = rawDetail(error);

  // A 429 can carry a permanent quota rejection inside the provider's error object.
  for (const link of chain) {
    const status = readNumber(link, 'statusCode') ?? readNumber(link, 'status');
    const noCredit = ['code', 'type', 'message', 'responseBody'].some((key) => NO_CREDIT_PATTERN.test(readString(link, key) ?? ''));
    if (status === 402 || noCredit) return { code: 'no_credit', status, url: readString(link, 'url'), detail };

    // Prefer an explicit code from one of our own adapters.
    if (readString(link, 'name') !== 'LLMError') continue;
    const mapped = LLM_ERROR_CODE_MAP[readString(link, 'code') ?? ''];
    if (mapped) {
      return { code: mapped, status: readNumber(link, 'status'), detail };
    }
  }

  // HTTP status from AI SDK APICallError (or anything shaped like it).
  for (const link of chain) {
    const status = readNumber(link, 'statusCode') ?? readNumber(link, 'status');
    if (status === undefined || status < 400) continue;
    const body = `${readString(link, 'responseBody') ?? ''} ${readString(link, 'message') ?? ''}`;
    const code = providerErrorCodeFromStatus(status, body);
    if (code !== 'unknown') {
      return { code, status, url: readString(link, 'url'), detail };
    }
  }

  // Connection failures.
  if (isNetworkError(error)) {
    const url = chain.map((link) => readString(link, 'url')).find(Boolean);
    return { code: 'unreachable', url, detail };
  }

  // Text-only signals (Claude Code SDK, Codex WebSocket, legacy text).
  const text = chain.map((link) => readString(link, 'message') ?? '').join('\n');
  const fromProvider = chain.some((link) => /^AI_/.test(readString(link, 'name') ?? ''))
    || PROVIDER_ORIGIN_PATTERN.test(text);
  if (!fromProvider) return { code: 'unknown', detail };
  if (MODEL_NOT_FOUND_PATTERN.test(text)) return { code: 'model_not_found', detail };
  if (RATE_LIMIT_PATTERN.test(text)) return { code: 'rate_limited', detail };
  if (AUTH_PATTERN.test(text)) return { code: 'auth', detail };

  return { code: 'unknown', detail };
}

const PROVIDER_DISPLAY_NAMES: Record<string, string> = {
  ...Object.fromEntries(Object.entries({ ...ROUTERS, ...DIRECT_BILLING }).map(([kind, { label }]) => [kind, label])),
  ollama: 'Ollama',
  'openai-compat': 'OpenAI-compatible provider',
};

/** Human label for a provider kind (`ollama` → `Ollama`). */
export function providerDisplayName(kind: string | undefined): string {
  if (!kind) return 'The model provider';
  const key = kind.trim().toLowerCase();
  return PROVIDER_DISPLAY_NAMES[key] ?? kind;
}

function walkErrorChain(error: unknown): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = [];
  const seen = new Set<unknown>();
  const queue: unknown[] = [error];
  while (queue.length > 0 && out.length < 16) {
    const current = queue.shift();
    if (!current || typeof current !== 'object' || seen.has(current)) continue;
    seen.add(current);
    const record = current as Record<string, unknown>;
    out.push(record);
    queue.push(record.cause, record.lastError, record.error, record.data);
    if (Array.isArray(record.errors)) queue.push(...record.errors);
  }
  return out;
}

function rawDetail(error: unknown): string {
  if (error instanceof Error) {
    const body = readString(error as unknown as Record<string, unknown>, 'responseBody');
    return body ? `${error.message}: ${body}` : error.message;
  }
  return String(error);
}

function readString(record: Record<string, unknown>, key: string): string | undefined {
  try {
    const value = record[key];
    return typeof value === 'string' && value.length > 0 ? value : undefined;
  } catch {
    return undefined;
  }
}

function readNumber(record: Record<string, unknown>, key: string): number | undefined {
  try {
    const value = record[key];
    return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
  } catch {
    return undefined;
  }
}
