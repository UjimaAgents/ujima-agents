import { describe, expect, it } from 'vitest';
import type { LanguageModel } from 'ai';
import type { ModelResolver } from '../services/spirit-types.js';
import { createSpiritModelResolver, runOnModels } from './create-spirit-model-resolver.js';

function resolverFor(provider: Record<string, unknown>, model: string) {
  const team = {
    workspace: { root: '/tmp' },
    getAgent: () => ({ name: 'ada', roleName: 'engineer' }),
    getRole: () => ({ name: 'engineer', provider: 'main', model }),
    getProvider: (name: string) => (name === 'main' ? { models: [], ...provider } : undefined),
  };
  const repo = {
    getMember: () => ({ id: 'ada', name: 'Ada', kind: 'agent' }),
    getProviderCredential: () => (provider.kind === 'ollama' ? null : 'test-key'),
    listProviderCredentials: () => ({ main: true }),
    listMembers: () => [],
  };
  return createSpiritModelResolver({ getTeam: () => team } as never, repo as never);
}

const modelIdFor = async (provider: Record<string, unknown>, model: string, background: boolean) =>
  ((await resolverFor(provider, model)({
    organizationId: 'org-1',
    memberId: 'ada',
    background,
  })) as { modelId: string }).modelId;

describe('createSpiritModelResolver background jobs', () => {
  it('uses the cheap model of the same provider, and the main model for normal turns', async () => {
    expect(await modelIdFor({ kind: 'anthropic' }, 'claude-opus-4-8', true)).toBe('claude-haiku-4-5');
    expect(await modelIdFor({ kind: 'anthropic' }, 'claude-opus-4-8', false)).toBe('claude-opus-4-8');
  });

  it.each([
    ['the provider lists its models and the cheap one is not there', { kind: 'anthropic', models: ['claude-opus-4-8'] }, 'claude-opus-4-8'],
    ['the main model is already a small one', { kind: 'openai' }, 'gpt-5.4-nano'],
    ['the provider is Codex', { kind: 'openai-codex' }, 'gpt-5.4'],
    ['the provider is local', { kind: 'ollama' }, 'llama3.1'],
  ])('keeps the main model when %s', async (_reason, provider, model) => {
    expect(await modelIdFor(provider, model, true)).toBe(model);
  });
});

describe('createSpiritModelResolver fallback', () => {
  const resolve = (provider: string) =>
    resolverFor({ kind: 'anthropic' }, 'claude-opus-4-8')({
      organizationId: 'org-1',
      memberId: 'ada',
      fallback: { provider, model: 'claude-haiku-4-5' },
    });

  it('uses the given provider and model instead of those of the member', async () => {
    expect(await resolve('main')).toMatchObject({ modelId: 'claude-haiku-4-5' });
  });

  it('accepts a local provider that has no key', async () => {
    const model = await resolverFor({ kind: 'ollama' }, 'llama3.1')({
      organizationId: 'org-1',
      memberId: 'ada',
      fallback: { provider: 'main', model: 'qwen3:8b' },
    });
    expect(model).toMatchObject({ modelId: 'qwen3:8b' });
  });

  it('takes no third provider when the given one is not set up', async () => {
    await expect(resolve('missing')).rejects.toThrow('No usable provider');
  });
});

describe('runOnModels', () => {
  const own = { organizationId: 'org', memberId: 'ava' };
  const fallback = { provider: 'backup', model: 'backup' };
  const down = Object.assign(new Error('Overloaded'), { statusCode: 529 });
  const resolve: ModelResolver = async ({ background, fallback }) =>
    ({ modelId: fallback ? 'backup' : background ? 'cheap' : 'main' }) as LanguageModel;

  /** Runs a job that fails with the given error on each named model, and records the models it tried. */
  function job(failures: Record<string, Error>) {
    const tried: string[] = [];
    const run = async (model: LanguageModel) => {
      const id = (model as { modelId: string }).modelId;
      tried.push(id);
      if (failures[id]) throw failures[id];
      return id;
    };
    return { tried, run };
  }

  it('goes from the cheap model to the main one', async () => {
    const { run } = job({ cheap: new Error('model not found') });
    await expect(runOnModels(resolve, { ...own, background: true }, run)).resolves.toBe('main');
  });

  it('does not repeat the call when both names point at the same model', async () => {
    const { run, tried } = job({ main: new Error('rate limited') });
    const sameModel: ModelResolver = () => resolve(own);
    await expect(runOnModels(sameModel, { ...own, background: true }, run)).rejects.toThrow('rate limited');
    expect(tried).toEqual(['main']);
  });

  it('ends on the fallback when the provider is down', async () => {
    const { run, tried } = job({ cheap: down, main: down });
    await expect(runOnModels(resolve, { ...own, background: true, fallback }, run)).resolves.toBe('backup');
    expect(tried).toEqual(['cheap', 'main', 'backup']);
  });

  it('keeps the fallback out of failures that another provider does not solve', async () => {
    const { run, tried } = job({ main: Object.assign(new Error('Bad request'), { statusCode: 400 }) });
    await expect(runOnModels(resolve, { ...own, fallback }, run)).rejects.toThrow('Bad request');
    expect(tried).toEqual(['main']);
  });

  it('stops when the job is cancelled', async () => {
    const { run, tried } = job({ cheap: down });
    const cancelled = AbortSignal.abort();
    await expect(runOnModels(resolve, { ...own, background: true, fallback }, run, cancelled)).rejects.toThrow('Overloaded');
    expect(tried).toEqual(['cheap']);
  });
});
