import { describe, expect, it, vi } from 'vitest';
import { probeProviderConnection } from './provider-probe.js';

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

  it('rejects a wrong OpenRouter key, although the model list answers any key', async () => {
    const fetchImpl = provider({ [`${OPENROUTER}/models`]: openRouterModels });
    expect(await probeProviderConnection({ provider: 'openrouter', apiKey: 'wrong', fetchImpl })).toMatchObject({
      ok: false,
      code: 'auth',
    });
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
  });
});
