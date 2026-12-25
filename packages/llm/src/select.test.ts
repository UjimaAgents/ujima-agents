import { generateText } from 'ai';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { selectLanguageModel } from './select.js';
import { PROVIDER_KINDS, type ProviderKind } from './types.js';

// The SDKs read these, and a developer's shell may set them.
beforeEach(() => {
  vi.stubEnv('ANTHROPIC_BASE_URL', undefined);
  vi.stubEnv('OPENAI_BASE_URL', undefined);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

/** Sends one request through the model and returns where it went. */
async function requestSentBy(input: Parameters<typeof selectLanguageModel>[0]) {
  const fetchMock = vi.fn(async (_url: string, _init: RequestInit) => new Response('{}', { status: 400 }));
  vi.stubGlobal('fetch', fetchMock);
  await generateText({ model: selectLanguageModel(input), prompt: 'hi', maxRetries: 0 }).catch(() => undefined);
  const [url, init] = fetchMock.mock.calls[0]!;
  return { url, headers: new Headers(init.headers), body: JSON.parse(String(init.body)) as Record<string, unknown> };
}

describe('selectLanguageModel', () => {
  it('calls a local Ollama server when no key is saved', async () => {
    const { url } = await requestSentBy({ kind: 'ollama', modelId: 'llama3.1' });
    expect(url).toBe('http://127.0.0.1:11434/v1/chat/completions');
  });

  it.each(PROVIDER_KINDS.filter((kind) => !['ollama', 'openai-codex', 'anthropic-claude-code'].includes(kind)))(
    'refuses hosted provider %s without a key',
    (kind) => {
      expect(() => selectLanguageModel({ kind, modelId: 'm' })).toThrow(`${kind} provider requires apiKey`);
    },
  );

  it.each<[ProviderKind, string]>([
    ['anthropic', 'https://api.anthropic.com/v1/messages'],
    ['openai', 'https://api.openai.com/v1/responses'],
    ['openrouter', 'https://openrouter.ai/api/v1/chat/completions'],
    ['deepseek', 'https://api.deepseek.com/v1/chat/completions'],
    ['xai', 'https://api.x.ai/v1/chat/completions'],
    ['mistral', 'https://api.mistral.ai/v1/chat/completions'],
    ['kimi', 'https://api.moonshot.ai/v1/chat/completions'],
    ['zhipu', 'https://open.bigmodel.cn/api/paas/v4/chat/completions'],
  ])('sends %s requests to its own endpoint', async (kind, expected) => {
    expect((await requestSentBy({ kind, modelId: 'm', apiKey: 'k' })).url).toBe(expected);
  });
});
