import { describe, expect, it } from 'vitest';
import { classifyProviderError, isTransientProviderError, providerDisplayName, providerErrorCodeFromStatus } from './errors.js';
import { LLMError } from './types.js';
import { LLMError as LegacyLLMError } from './legacy/types.js';
import { createAnthropicProvider } from './legacy/anthropic.js';
import { createOllamaProvider } from './legacy/ollama.js';
import { createOpenAICompatProvider } from './legacy/openai-compat.js';
import { claudeCodeAssistantError } from './claude-code-sdk.js';

function apiCallError(statusCode: number, responseBody: string, url = 'https://api.openai.com/v1/responses') {
  const error = new Error(`HTTP ${statusCode}`) as Error & Record<string, unknown>;
  error.name = 'AI_APICallError';
  error.statusCode = statusCode;
  error.responseBody = responseBody;
  error.url = url;
  return error;
}

function fetchFailed(code: string) {
  return new TypeError('fetch failed', { cause: Object.assign(new Error(`connect ${code} 127.0.0.1:11434`), { code }) });
}

async function drain(iterable: AsyncIterable<unknown>): Promise<void> {
  for await (const _ of iterable) {
    // consume
  }
}

describe('providerErrorCodeFromStatus', () => {
  it.each([
    [401, '', 'auth'],
    [403, '', 'auth'],
    [429, '', 'rate_limited'],
    [404, '', 'model_not_found'],
    [400, '{"error":{"code":"model_not_found"}}', 'model_not_found'],
    [400, 'bad request', 'unknown'],
    [500, '', 'unknown'],
  ] as const)('%i %s → %s', (status, body, expected) => {
    expect(providerErrorCodeFromStatus(status, body)).toBe(expected);
  });
});

describe('classifyProviderError', () => {
  it('reads explicit LLMError codes (new and legacy surfaces)', () => {
    expect(classifyProviderError(new LLMError('not_configured', 'x')).code).toBe('not_configured');
    expect(classifyProviderError(new LegacyLLMError('auth', 'x', { status: 401 }))).toMatchObject({
      code: 'auth',
      status: 401,
    });
  });

  it('classifies AI SDK APICallError by status code', () => {
    expect(classifyProviderError(apiCallError(401, '{"error":"invalid key"}'))).toMatchObject({
      code: 'auth',
      status: 401,
      url: 'https://api.openai.com/v1/responses',
    });
    expect(classifyProviderError(apiCallError(429, '')).code).toBe('rate_limited');
    expect(
      classifyProviderError(apiCallError(404, '{"error":"model \\"llama3.1\\" not found, try pulling it first"}')).code,
    ).toBe('model_not_found');
  });

  it('unwraps RetryError.lastError', () => {
    const retry = Object.assign(new Error('Failed after 3 attempts'), {
      name: 'AI_RetryError',
      lastError: apiCallError(429, ''),
      errors: [apiCallError(429, '')],
    });
    expect(classifyProviderError(retry).code).toBe('rate_limited');
  });

  it('detects connection failures through the cause chain', () => {
    expect(classifyProviderError(fetchFailed('ECONNREFUSED')).code).toBe('unreachable');
    expect(classifyProviderError(fetchFailed('ENOTFOUND')).code).toBe('unreachable');
    const bunStyle = Object.assign(new Error('Unable to connect. Is the computer able to access the url?'), {
      code: 'ConnectionRefused',
    });
    expect(classifyProviderError(bunStyle).code).toBe('unreachable');
  });

  it('classifies AI SDK stream errors by message text', () => {
    const terminal = new Error('rate_limit_exceeded: slow down');
    terminal.name = 'AI_APICallError';
    expect(classifyProviderError(terminal).code).toBe('rate_limited');
  });

  it('does not blame the provider for unrelated errors', () => {
    expect(classifyProviderError(new Error('unauthorized write to /etc/passwd')).code).toBe('unknown');
    expect(classifyProviderError(new Error('boom')).code).toBe('unknown');
    expect(classifyProviderError('nope').code).toBe('unknown');
  });

  it('maps Claude Code SDK assistant error enums', () => {
    expect(classifyProviderError(claudeCodeAssistantError('authentication_failed')).code).toBe('auth');
    expect(classifyProviderError(claudeCodeAssistantError('rate_limit')).code).toBe('rate_limited');
    expect(classifyProviderError(new Error('wrapped', { cause: claudeCodeAssistantError('rate_limit') })).code).toBe(
      'rate_limited',
    );
  });
});

describe('legacy adapters classify HTTP and network failures', () => {
  const input = { messages: [{ role: 'user' as const, content: 'hi' }], model: 'm' };

  it('anthropic 401 → auth', async () => {
    const provider = createAnthropicProvider({
      apiKey: 'k',
      fetchImpl: (async () => new Response('{"error":"bad key"}', { status: 401 })) as unknown as typeof fetch,
    });
    await expect(drain(provider.stream(input))).rejects.toMatchObject({ code: 'auth', status: 401 });
  });

  it('openai-compat 429 → rate_limited', async () => {
    const provider = createOpenAICompatProvider({
      apiKey: 'k',
      fetchImpl: (async () => new Response('slow down', { status: 429 })) as unknown as typeof fetch,
    });
    await expect(drain(provider.stream(input))).rejects.toMatchObject({ code: 'rate_limited' });
  });

  it('ollama 404 → model_not_found, connection refused → unreachable', async () => {
    const missing = createOllamaProvider({
      fetchImpl: (async () =>
        new Response('{"error":"model \\"m\\" not found, try pulling it first"}', { status: 404 })) as unknown as typeof fetch,
    });
    await expect(drain(missing.stream(input))).rejects.toMatchObject({ code: 'model_not_found' });

    const down = createOllamaProvider({
      fetchImpl: (async () => {
        throw fetchFailed('ECONNREFUSED');
      }) as unknown as typeof fetch,
    });
    await expect(drain(down.stream(input))).rejects.toMatchObject({ code: 'unreachable' });
  });
});

describe('isTransientProviderError', () => {
  it.each([
    ['a dropped connection', new TypeError('terminated'), true],
    ['an overloaded provider', { type: 'error', error: { type: 'overloaded_error', message: 'Overloaded' } }, true],
    ['a server error as bare text', 'The server had an error: server_error', true],
    ['a 503 response', Object.assign(new Error('unavailable'), { statusCode: 503 }), true],
    ['a rejected key', Object.assign(new Error('nope'), { statusCode: 401 }), false],
    ['a bad request', Object.assign(new Error('invalid schema'), { statusCode: 400 }), false],
    ['a stopped run', new DOMException('This operation was aborted', 'AbortError'), false],
  ])('%s', (_name, error, expected) => {
    expect(isTransientProviderError(error)).toBe(expected);
  });
});

describe('providerDisplayName', () => {
  it('labels known kinds and falls back gracefully', () => {
    expect(providerDisplayName('ollama')).toBe('Ollama');
    expect(providerDisplayName('openai')).toBe('OpenAI');
    expect(providerDisplayName('custom')).toBe('custom');
    expect(providerDisplayName(undefined)).toBe('The model provider');
  });
});
