import { ROUTERS, type RouterKind } from '@ujima/shared';
import { generateText, jsonSchema, stepCountIs, tool } from 'ai';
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
async function requestSentBy(
  input: Parameters<typeof selectLanguageModel>[0],
  settings: Partial<Omit<Parameters<typeof generateText>[0], 'model' | 'prompt' | 'messages'>> = {},
) {
  const fetchMock = vi.fn(async (_url: string, _init: RequestInit) => new Response('{}', { status: 400 }));
  vi.stubGlobal('fetch', fetchMock);
  await generateText({ model: selectLanguageModel(input), prompt: 'hi', maxRetries: 0, ...settings }).catch(() => undefined);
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

  // An address that is ignored sends the key and the text to a server that the person did not choose.
  it.each(PROVIDER_KINDS.filter((kind) => kind !== 'anthropic-claude-code'))('calls %s at the address that a person entered', async (kind) => {
    const { url } = await requestSentBy({ kind, modelId: 'm', apiKey: 'k', baseUrl: 'https://own.test/v1' });
    expect(url).toMatch(/^https:\/\/own\.test\/v1\//);
  });

  it.each<[ProviderKind, string]>([
    ['anthropic', 'https://api.anthropic.com/v1/messages'],
    ['openai', 'https://api.openai.com/v1/responses'],
    ['meta', 'https://api.meta.ai/v1/responses'],
    ['openrouter', 'https://openrouter.ai/api/v1/chat/completions'],
    ['vercel', 'https://ai-gateway.vercel.sh/v1/chat/completions'],
    ['requesty', 'https://router.requesty.ai/v1/chat/completions'],
    ['kilo', 'https://ai-gateway.kilo.ai/api/v1/chat/completions'],
    ['poe', 'https://api.poe.com/v1/chat/completions'],
    ['edenai', 'https://api.edenai.run/v3/chat/completions'],
    ['deepseek', 'https://api.deepseek.com/v1/chat/completions'],
    ['xai', 'https://api.x.ai/v1/chat/completions'],
    ['mistral', 'https://api.mistral.ai/v1/chat/completions'],
    ['kimi', 'https://api.moonshot.ai/v1/chat/completions'],
    ['zhipu', 'https://open.bigmodel.cn/api/paas/v4/chat/completions'],
  ])('sends %s requests to its own endpoint', async (kind, expected) => {
    expect((await requestSentBy({ kind, modelId: 'm', apiKey: 'k' })).url).toBe(expected);
  });

  it.each([
    ['openai', 'gpt-6-luna', 'max', { reasoning: { effort: 'max' } }],
    ['openai', 'gpt-6-luna', 'none', { reasoning: { effort: 'none' } }],
    ['openai-codex', 'gpt-6.3-astra', 'disabled', { reasoning: { effort: 'disabled' } }],
    ['anthropic', 'claude-opus-5-6', 'xhigh', { output_config: { effort: 'xhigh' } }],
    ['anthropic', 'claude-opus-4-6', 'max', { output_config: { effort: 'max' } }],
    ['google', 'gemini-4-hydrogen', 'low', { generationConfig: { thinkingConfig: { thinkingLevel: 'low' } } }],
  ] as const)('sends %s %s the effort %s as it is', async (kind, modelId, reasoningEffort, expected) => {
    expect((await requestSentBy({ kind, modelId, apiKey: 'k', reasoningEffort })).body).toMatchObject(expected);
  });

  describe('services with the models of many makers', () => {
    const kinds = (Object.keys(ROUTERS) as RouterKind[]).filter((kind) => kind !== 'openrouter');
    const agentCall = { system: 'You are Ines.', temperature: 0.2, maxOutputTokens: 512, tools: { look: tool({ inputSchema: jsonSchema({ type: 'object' }) }) } };

    it.each(kinds)('sends %s the same plain request for every model', async (kind) => {
      for (const modelId of ['gpt-5.4', 'openai/gpt-5.4']) {
        const { body } = await requestSentBy({ kind, modelId, apiKey: 'k', reasoningEffort: 'high' }, agentCall);
        expect(Object.keys(body).sort()).toEqual(['max_tokens', 'messages', 'model', 'tool_choice', 'tools']);
        expect(body).toMatchObject({ model: modelId, max_tokens: 512, messages: [{ role: 'system', content: 'You are Ines.' }, { role: 'user' }] });
      }
    });

    it.each<[RouterKind, object]>([
      ['vercel', { caching: 'auto' }],
      ['requesty', { requesty: { auto_cache: true } }],
      ['kilo', {}],
      ['poe', {}],
      ['edenai', {}],
    ])('asks %s to cache the prompt of a Claude agent, where it has to be asked', async (kind, extra) => {
      const input = { kind, modelId: 'anthropic/claude-sonnet-5-6', apiKey: 'k' };
      const plain = await requestSentBy(input, { maxOutputTokens: 512 });
      const { body } = await requestSentBy(input, agentCall);
      expect(Object.keys(plain.body).sort()).toEqual(['max_tokens', 'messages', 'model']);
      expect(Object.keys(body).sort()).toEqual([...Object.keys(plain.body), 'tools', 'tool_choice', ...Object.keys(extra)].sort());
      // Room to think before a short answer, as for a direct Claude model.
      expect(body).toMatchObject({ ...extra, max_tokens: 16_512 });
    });
  });

  describe('Meta', () => {
    const input = { kind: 'meta', modelId: 'muse-spark-1.3', apiKey: 'k' } as const;

    it('sends the effort, and room to think before a short answer', async () => {
      const { body } = await requestSentBy({ ...input, reasoningEffort: 'max' }, { temperature: 0.2, maxOutputTokens: 512 });
      expect(body).toMatchObject({ reasoning: { effort: 'max' }, store: false, max_output_tokens: 16_512 });
      expect(body.temperature).toBeUndefined();
    });

    it('leaves the effort to the model without a choice', async () => {
      expect((await requestSentBy(input)).body.reasoning).toBeUndefined();
    });

    it('sends the thinking back with the next step', async () => {
      const output = [
        { type: 'reasoning', id: 'r1', encrypted_content: 'sealed', summary: [] },
        { type: 'function_call', id: 'f1', call_id: 'c1', name: 'look', arguments: '{}' },
      ];
      const fetchMock = vi.fn(async (_url: string, _init: RequestInit) =>
        Response.json({ id: 'x', created_at: 1, model: input.modelId, output, usage: { input_tokens: 1, output_tokens: 1 } }));
      vi.stubGlobal('fetch', fetchMock);
      const look = tool({ inputSchema: jsonSchema({ type: 'object' }), execute: async () => 'seen' });
      await generateText({ model: selectLanguageModel(input), prompt: 'hi', tools: { look }, stopWhen: stepCountIs(2) });
      const [first, second] = fetchMock.mock.calls.map(([, init]) => JSON.parse(String(init.body)) as Record<string, unknown>);
      expect(first!.include).toEqual(['reasoning.encrypted_content']);
      expect(second!.input).toMatchObject([
        { role: 'user' },
        { type: 'reasoning', encrypted_content: 'sealed', summary: [] },
        { type: 'function_call', call_id: 'c1' },
        { type: 'function_call_output', call_id: 'c1' },
      ]);
    });
  });

  describe('Claude request limits', () => {
    const settings = { temperature: 0.2, maxOutputTokens: 512 };
    const bodyFor = async (modelId: string, limits = {}) =>
      (await requestSentBy({ kind: 'anthropic', modelId, apiKey: 'k' }, limits)).body;

    it.each(['claude-fable-5-2', 'claude-opus-5-6', 'claude-sonnet-5-6', 'claude-haiku-5-5', 'claude-fable-5'])(
      'sends %s no temperature, and room to think before a short answer',
      async (modelId) => {
        const body = await bodyFor(modelId, settings);
        expect(body.temperature).toBeUndefined();
        expect(body.max_tokens).toBe(16_512);
        expect((await bodyFor(modelId)).max_tokens).toBe(128_000);
      },
    );

    it('leaves requests to an older Claude model as they are', async () => {
      expect(await bodyFor('claude-haiku-4-5', settings)).toMatchObject({ temperature: 0.2, max_tokens: 512 });
    });
  });
});
