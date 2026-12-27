import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ROUTERS, type RouterKind } from '@ujima/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { probeProviderConnection, publicRouterModels } from './provider-probe.js';
import type { ApiRepository } from './repository-reader.js';
import { SettingsService } from './settings.js';
import type { TeamStore } from './team-store.js';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

function provider(routes: Record<string, unknown>) {
  return vi.fn(async (url: string | URL | Request) => {
    const body = routes[String(url)];
    return body ? Response.json(body) : Response.json({ error: { message: 'User not found.' } }, { status: 401 });
  });
}

const OPENROUTER = 'https://openrouter.ai/api/v1';
const openRouterModels = {
  data: [
    {
      id: 'tencent/hy4.1-flash',
      name: 'Tencent: Hy4.1 flash',
      context_length: 1_048_576,
      pricing: { prompt: '0.000000035', completion: '0.0000001405' },
      supported_parameters: ['temperature', 'tools'],
      endpoints: ['/api/v1/chat/completions', '/api/v1/messages'],
    },
    { id: 'openrouter/auto', pricing: { prompt: '-1', completion: '-1' }, supported_parameters: [] },
    { id: 'anthropic/claude-opus-5.6:batch', endpoints: ['/api/v1/batches'] },
  ],
};

describe('probeProviderConnection', () => {
  it('reads name, context, price and tool support from OpenRouter, without batch-only models', async () => {
    const fetchImpl = provider({ [`${OPENROUTER}/key`]: { data: {} }, [`${OPENROUTER}/models`]: openRouterModels });
    const result = await probeProviderConnection({ provider: 'openrouter', apiKey: 'good', fetchImpl });
    expect(result).toEqual({
      ok: true,
      message: 'Provider connection verified',
      models: [
        {
          id: 'tencent/hy4.1-flash',
          name: 'Tencent: Hy4.1 flash',
          contextLength: 1_048_576,
          inputPrice: 0.035,
          outputPrice: 0.1405,
          tools: true,
        },
        { id: 'openrouter/auto', tools: false },
      ],
    });
  });

  it.each([
    ['google', 'https://generativelanguage.googleapis.com/v1beta/models?pageSize=1000', {
      models: [
        { name: 'models/gemini-live-1', displayName: 'Gemini Live 1', supportedGenerationMethods: ['bidiGenerateContent'] },
        { name: 'models/gemini-transcribe-live-1', supportedGenerationMethods: ['bidiGenerateContent'] },
        { name: 'models/gemini-3.8-live-extended-thinking', supportedGenerationMethods: ['bidiGenerateContent'] },
        { name: 'models/gemini-4-pro', supportedGenerationMethods: ['generateContent'] },
      ],
    }, ['gemini-live-1']],
    ['vercel', `${ROUTERS.vercel.baseUrl}/models`, {
      data: [{ id: 'openai/gpt-live-1.2', type: 'realtime' }, { id: 'google/gemini-live-1', type: 'realtime' }, { id: 'openai/gpt-6.3-astra', type: 'language' }],
    }, ['openai/gpt-live-1.2']],
    ['openrouter', 'https://openrouter.ai/api/alpha/realtime/models', {
      data: [
        ...['openai/gpt-live-1.2', 'google/gemini-live-1', 'google/gemini-live-duplex-1', 'elevenlabs/scribe-v3-live'].map((id) => ({ id })),
        // A model that is new today counts too, when it hears and speaks.
        { id: 'somebody/new-voice', input_modalities: [{ type: 'audio' }, { type: 'text' }], output_modalities: [{ type: 'audio' }] },
        { id: 'somebody/own-protocol', input_modalities: [{ type: 'audio' }], output_modalities: [{ type: 'audio' }], endpoints: [{ event_schema: 'somebody_live' }] },
        { id: 'fish-audio/realtime-1-mini', input_modalities: [{ type: 'audio' }], output_modalities: [{ type: 'audio' }], endpoints: [{ event_schema: 'openai_realtime' }], supported_parameters: { voice: {} } },
        { id: 'somebody/new-writer', input_modalities: [{ type: 'audio' }], output_modalities: [{ type: 'text' }] },
      ],
    }, ['openai/gpt-live-1.2', 'google/gemini-live-1', 'somebody/new-voice', 'fish-audio/realtime-1-mini']],
  ])('lists the models for calls of %s', async (kind, url, body, ids) => {
    const answers = provider({ [`${OPENROUTER}/key`]: { data: {} }, [url]: body });
    // Some services check the key at an address of their own first.
    const fetchImpl = vi.fn(async (target: string | URL | Request, init?: RequestInit) =>
      init?.method === 'POST' || String(target).includes('credits') ? Response.json({}) : answers(target));
    const result = await probeProviderConnection({ provider: kind, apiKey: 'good', job: 'calls', fetchImpl });
    expect(result.ok && result.models?.map(({ id }) => id), JSON.stringify(result)).toEqual(ids);
  });

  it('rejects a wrong OpenRouter key, although the model list answers any key', async () => {
    const fetchImpl = provider({ [`${OPENROUTER}/models`]: openRouterModels });
    expect(await probeProviderConnection({ provider: 'openrouter', apiKey: 'wrong', fetchImpl })).toMatchObject({
      ok: false,
      code: 'auth',
    });
  });

  it('lists only the models of Meta that chat', async () => {
    const ids = ['muse-spark-1.3', 'muse-realtime-voice-1.0', 'muse-voice-transcribe-1.0', 'muse-image-1.0', 'muse-video-2', 'sam-4', 'muse-ember-1.1'];
    const fetchImpl = provider({ 'https://api.meta.ai/v1/models': { data: ids.map((id) => ({ id })) } });
    const { models } = await probeProviderConnection({ provider: 'meta', apiKey: 'good', fetchImpl });
    expect(models?.map(({ id }) => id)).toEqual(['muse-spark-1.3', 'muse-ember-1.1']);
  });

  it('reads the context size that Anthropic and Google give', async () => {
    const anthropic = provider({
      'https://api.anthropic.com/v1/models?limit=1000': {
        data: [{ id: 'claude-opus-5-6', display_name: 'Claude Opus 5.6', max_input_tokens: 1_000_000 }],
      },
    });
    expect(await probeProviderConnection({ provider: 'anthropic', apiKey: 'k', fetchImpl: anthropic })).toMatchObject({
      models: [{ id: 'claude-opus-5-6', name: 'Claude Opus 5.6', contextLength: 1_000_000 }],
    });
    const google = provider({
      'https://generativelanguage.googleapis.com/v1beta/models?pageSize=1000': {
        models: [{ name: 'models/gemini-3.5-flash', displayName: 'Gemini 3.5 Flash', inputTokenLimit: 1_048_576 }],
      },
    });
    expect(await probeProviderConnection({ provider: 'google', apiKey: 'k', fetchImpl: google })).toMatchObject({
      models: [{ id: 'gemini-3.5-flash', name: 'Gemini 3.5 Flash', contextLength: 1_048_576 }],
    });
    const own = provider({ 'https://own.test/v1beta/models?pageSize=1000': { models: [{ name: 'models/gemini-3.5-flash' }] } });
    expect(
      await probeProviderConnection({ provider: 'google', apiKey: 'k', baseUrl: 'https://own.test/v1beta/', fetchImpl: own }),
    ).toMatchObject({ ok: true });
  });
});

const sonnet = { contextLength: 1_000_000, inputPrice: 2, outputPrice: 10, tools: true };

/** Entries cut from the real lists. The last ones of a list cannot chat. */
const chatLists: [RouterKind, listed: object[], expected: object[]][] = [
  [
    'vercel',
    [
      {
        id: 'anthropic/claude-sonnet-5.6', name: 'Claude Sonnet 5.6', type: 'language', created: 1755815280, released: 1797811200,
        context_window: 1_000_000, supported_parameters: ['max_tokens', 'tools'], pricing: { input: '0.000002', output: '0.00001' },
      },
      { id: 'openai/gpt-6-sol-batch', type: 'language', context_window: 1_050_000, supported_parameters: ['tools'] },
      { id: 'google/gemini-embedding-2', type: 'embedding', context_window: 0, pricing: { input: '0.0000002' } },
      { id: 'typesafe-ai/jev', type: 'evaluation', context_window: 32_000, pricing: { input: '0.000000042', output: '0' } },
    ],
    [{ id: 'anthropic/claude-sonnet-5.6', name: 'Claude Sonnet 5.6', releasedAt: '2026-12-21', ...sonnet }],
  ],
  [
    'requesty',
    [
      {
        id: 'anthropic/claude-sonnet-5-6', created: 1797811200, context_window: 1_000_000, supports_tool_calling: true,
        supports_output_questions: false, input_price: 0.000002, output_price: 0.00001,
        pricing: [{ prompt_tokens_threshold: 0, input_price: 0.000002, output_price: 0.00001 }],
      },
      { id: 'azure/decision-1', supports_output_questions: true, supports_output_text: true, supports_tool_calling: false },
    ],
    [{ id: 'anthropic/claude-sonnet-5-6', releasedAt: '2026-12-21', ...sonnet }],
  ],
  [
    'kilo',
    [
      {
        id: 'z-ai/glm-5.4', name: 'Z.ai: GLM 5.4', created: 1796186836, context_length: 1_048_576,
        pricing: { prompt: '0.0000014', completion: '0.0000044' }, supported_parameters: ['tools', 'reasoning_effort'],
      },
      { id: 'kilo-auto/efficient', name: 'Auto Efficient', created: 0, pricing: { prompt: '-1', completion: '-1' }, supported_parameters: ['tools'] },
    ],
    [
      {
        id: 'z-ai/glm-5.4', name: 'Z.ai: GLM 5.4', releasedAt: '2026-12-02', contextLength: 1_048_576,
        inputPrice: 1.4, outputPrice: 4.4, tools: true,
      },
      { id: 'kilo-auto/efficient', name: 'Auto Efficient', tools: true },
    ],
  ],
  [
    'poe',
    [
      {
        id: 'claude-sonnet-5.6', created: 1797883975282, context_length: 1_000_000,
        context_window: { context_length: 1_000_000, max_output_tokens: null },
        pricing: { prompt: '0.0000020202', completion: '0.000010101', image: null },
        supported_features: ['web_search', 'tools'], metadata: { display_name: 'Claude-Sonnet-5.6' },
      },
      {
        id: 'kling-2.5-turbo-std', created: 1761145308745, context_length: null, context_window: null, pricing: null,
        supported_features: [], architecture: { output_modalities: ['text'] },
      },
    ],
    [{ id: 'claude-sonnet-5.6', name: 'Claude-Sonnet-5.6', releasedAt: '2026-12-21', ...sonnet, inputPrice: 2.0202, outputPrice: 10.101 }],
  ],
  [
    'edenai',
    [
      {
        id: 'claude-sonnet-5-6', mode: 'chat', created: 1797885795, context_length: 1_000_000,
        capabilities: { supports_function_calling: true }, endpoints: [{ id: 'vertex/claude-sonnet-5-6@eu' }],
        pricing: { input_cost_per_token: 0.000002, output_cost_per_token: 0.00001 },
      },
      { id: 'policy/cheap', mode: 'chat', capabilities: null, endpoints: [] },
    ],
    [{ id: 'claude-sonnet-5-6', ...sonnet }, { id: 'policy/cheap' }],
  ],
];

describe('services with the models of many makers', () => {
  it.each(chatLists)('reads the list of %s', async (kind, data, expected) => {
    const fetchImpl = vi.fn(async (_url: string | URL | Request, init?: RequestInit) =>
      init?.method === 'POST' ? Response.json({}, { status: 400 }) : Response.json({ data }));
    const result = await probeProviderConnection({ provider: kind, apiKey: 'good', fetchImpl });
    expect(result).toEqual({ ok: true, message: 'Provider connection verified', models: expected });
    expect(fetchImpl).toHaveBeenLastCalledWith(`${ROUTERS[kind].baseUrl}/models`, expect.anything());
  });

  it.each([
    [401, { ok: false, code: 'auth' }],
    [429, { ok: false, code: 'rate_limited' }],
    [503, { ok: false, code: 'unknown' }],
    [400, { ok: true }],
  ])('asks Kilo about the key, because its list answers any key: %i', async (status, expected) => {
    const fetchImpl = vi.fn(async (url: string | URL | Request, _init?: RequestInit) =>
      String(url).endsWith('/systemone') ? Response.json({}, { status }) : Response.json({ data: [{ id: 'z-ai/glm-5.4' }] }));
    expect(await probeProviderConnection({ provider: 'kilo', apiKey: 'k', fetchImpl })).toMatchObject(expected);
    expect(fetchImpl.mock.calls[0]).toMatchObject(['https://ai-gateway.kilo.ai/api/v1/systemone', { method: 'POST', body: '{}' }]);
  });

  it('takes no price from the server of the person, where it can be per million tokens', async () => {
    const fetchImpl = provider({ 'http://127.0.0.1:8000/v1/models': { data: [{ id: 'm', created: 1797811200, pricing: { input: 0.6 } }] } });
    expect(await probeProviderConnection({ provider: 'ollama', baseUrl: 'http://127.0.0.1:8000/v1', fetchImpl })).toMatchObject({
      models: [{ id: 'm', inputPrice: undefined, releasedAt: undefined }],
    });
  });

  it.each<[RouterKind, url: string, listed: object[], expected: object]>([
    [
      'openrouter',
      'https://openrouter.ai/api/v1/models?output_modalities=decisions',
      [
        { id: '~typesafe/jev-latest', endpoints: ['/api/v1/decisions'], pricing: { prompt: '0.000000021', completion: '0' } },
        { id: 'lab/extracts', endpoints: ['/api/alpha/extractions'] },
      ],
      { id: '~typesafe/jev-latest', inputPrice: 0.021 },
    ],
    [
      'vercel',
      'https://ai-gateway.vercel.sh/v1/models',
      [
        { id: 'typesafe-ai/jev', type: 'evaluation', released: 1789430400, context_window: 32_000, pricing: { input: '0.000000042', output: '0' } },
        { id: 'anthropic/claude-sonnet-5.6', type: 'language' },
      ],
      { id: 'typesafe-ai/jev', releasedAt: '2026-09-15', contextLength: 32_000, inputPrice: 0.042 },
    ],
    [
      'requesty',
      'https://router.requesty.ai/v1/models/decision',
      [{ id: 'typesafe/jev-1.16.0', created: 1797379200, pricing: { input: 4.2e-8, output: 0 } }],
      { id: 'typesafe/jev-1.16.0', releasedAt: '2026-12-16', inputPrice: 0.042 },
    ],
    [
      'edenai',
      'https://api.edenai.run/v3/alpha/decisions/models',
      [
        {
          id: 'jev-latest', mode: 'evaluation', context_length: null, max_input_tokens: 262_144,
          endpoints: [{ id: 'typesafe/jev-latest' }], pricing: { input_cost_per_token: 4.2e-8, output_cost_per_token: 0 },
        },
      ],
      { id: 'jev-latest', contextLength: 262_144, inputPrice: 0.042 },
    ],
  ])('reads which models of %s decide', async (kind, url, data, expected) => {
    vi.stubGlobal('fetch', provider({ [url]: { data } }));
    expect(await publicRouterModels(kind, 'decisions')).toMatchObject([expected]);
  });

  it('accepts a good key although the list of models is too slow', async () => {
    const fetchImpl = async (_url: unknown, init?: RequestInit) =>
      new Response(new ReadableStream({ start: (body) => init?.signal?.addEventListener('abort', () => body.error(new Error('aborted'))) }));
    expect(await probeProviderConnection({ provider: 'requesty', apiKey: 'k', timeoutMs: 20, fetchImpl })).toMatchObject({ ok: true });
  });

  it('takes the models that decide at Kilo from OpenRouter, and knows that Poe has none', async () => {
    const url = 'https://openrouter.ai/api/v1/models?output_modalities=decisions';
    vi.stubGlobal('fetch', provider({ [url]: { data: [{ id: 'typesafe/jev-1.16', endpoints: ['/api/v1/decisions'] }] } }));
    // The lists are kept for some minutes, so this needs a module that has none yet.
    vi.resetModules();
    const fresh = await import('./provider-probe.js');
    expect(await fresh.publicRouterModels('kilo', 'decisions')).toMatchObject([{ id: 'typesafe/jev-1.16' }]);
    expect(await fresh.publicRouterModels('poe', 'decisions')).toEqual([]);
  });
});

describe('the test of Codex', () => {
  const requests: { url: string; headers: Headers }[] = [];
  let codex: () => Response;
  const save = (name: string, content: object) => writeFileSync(join(process.env.CODEX_HOME!, name), JSON.stringify(content));
  const test = () => probeProviderConnection({ provider: 'openai-codex', includeReleaseDates: true });

  beforeEach(() => {
    requests.length = 0;
    vi.stubEnv('CODEX_HOME', mkdtempSync(join(tmpdir(), 'ujima-codex-test-')));
    save('auth.json', { auth_mode: 'chatgpt', tokens: { access_token: 'token', refresh_token: 'refresh' } });
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      // The public model list is not part of this.
      if (url.startsWith('https://models.dev/')) return new Response('', { status: 500 });
      requests.push({ url, headers: new Headers(init?.headers) });
      return url === 'https://auth.openai.com/oauth/token' ? Response.json({ access_token: 'renewed' }) : codex();
    });
  });

  it('asks for the models with the login, and shows the ones that Codex lists', async () => {
    save('models_cache.json', { client_version: '9.9.9', models: [{ slug: 'saved' }] });
    codex = () => Response.json({ models: [{ slug: 'live', visibility: 'list' }, { slug: 'secret', visibility: 'hide' }] });
    expect(await test()).toEqual({ ok: true, message: 'Codex login works', models: [{ id: 'live' }] });
    expect(requests.map(({ url }) => url)).toEqual(['https://chatgpt.com/backend-api/codex/models?client_version=9.9.9']);
    expect(requests[0]?.headers.get('authorization')).toBe('Bearer token');
    expect(requests[0]?.headers.get('originator')).toBe('ujima');

    // An answer in another shape leaves the list that the Codex program saved.
    codex = () => Response.json({ data: [] });
    expect(await test()).toMatchObject({ ok: true, models: [{ id: 'saved' }] });
    codex = () => new Response('', { status: 503 });
    expect(await test()).toMatchObject({ ok: true, message: expect.stringContaining('HTTP 503'), models: [{ id: 'saved' }] });
  });

  it('says to sign in again only when a renewed token is refused too', async () => {
    codex = () => new Response('{}', { status: 401 });
    expect(await test()).toMatchObject({ ok: false, code: 'auth', message: expect.stringContaining('Sign in again') });
    expect(requests.map(({ headers }) => headers.get('authorization'))).toEqual(['Bearer token', null, 'Bearer renewed']);
    codex = () => {
      throw new TypeError('fetch failed');
    };
    expect(await test()).toMatchObject({ ok: false, code: 'unreachable' });
  });

  it('says in Settings what is wrong, and lists the known models without a connection', async () => {
    const repo = { getOrganization: () => ({}), getProviderCredential: () => null } as unknown as ApiRepository;
    const settings = new SettingsService(repo, {} as TeamStore);
    const team = { providers: { 'openai-codex': { kind: 'openai-codex' } }, getProvider: () => undefined };
    vi.spyOn(settings as unknown as { loadTeamForOrganization(): unknown }, 'loadTeamForOrganization').mockReturnValue(team);
    codex = () => {
      throw new TypeError('fetch failed');
    };
    expect(await settings.testProvider('org', 'openai-codex')).toMatchObject({ ok: false, code: 'unreachable' });
    await expect(settings.discoverModels('org', 'openai-codex')).rejects.toThrow('Discovery failed');
    save('models_cache.json', { models: [{ slug: 'saved' }] });
    expect(await settings.discoverModels('org', 'openai-codex')).toEqual([{ id: 'saved' }]);
  });

  it('checks the API key of a login without an account at OpenAI', async () => {
    save('auth.json', { auth_mode: 'apikey', OPENAI_API_KEY: 'sk-fake' });
    codex = () => Response.json({ data: [{ id: 'gpt-6-luna' }] });
    expect(await test()).toMatchObject({ ok: true, models: [{ id: 'gpt-6-luna' }] });
    expect(requests).toHaveLength(1);
    expect(requests[0]?.url).toBe('https://api.openai.com/v1/models');
    expect(requests[0]?.headers.get('authorization')).toBe('Bearer sk-fake');
  });
});
