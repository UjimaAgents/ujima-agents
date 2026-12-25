import { LLMError, type LLMErrorCode } from './types.js';
import { isNetworkError, providerErrorCodeFromStatus } from '../errors.js';

/**
 * `fetch` that turns connection failures (ECONNREFUSED, ENOTFOUND, `fetch
 * failed`) into `LLMError('unreachable')`. Aborts are rethrown untouched.
 */
export async function fetchProvider(
  fetchImpl: typeof fetch,
  providerLabel: string,
  url: string,
  init: RequestInit,
): Promise<Response> {
  try {
    return await fetchImpl(url, init);
  } catch (error) {
    if (isNetworkError(error)) {
      throw new LLMError('unreachable', `${providerLabel} is unreachable at ${url}`, { cause: error });
    }
    throw error;
  }
}

/** Build a classified `LLMError` from a non-OK provider response. */
export function responseError(providerLabel: string, status: number, body: string): LLMError {
  const classified = providerErrorCodeFromStatus(status, body);
  const code: LLMErrorCode = classified === 'unknown' ? 'bad_response' : classified;
  return new LLMError(code, `${providerLabel} returned ${status}: ${body}`, { status });
}
