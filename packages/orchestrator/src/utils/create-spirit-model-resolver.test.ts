import { describe, expect, it, vi } from 'vitest';
import type { LanguageModel } from 'ai';
import { createSpiritModelResolver, runOnBackgroundModel } from './create-spirit-model-resolver.js';

function resolverFor(provider: Record<string, unknown>, model: string) {
  const team = {
    workspace: { root: '/tmp' },
    getAgent: () => ({ name: 'ada', roleName: 'engineer' }),
    getRole: () => ({ name: 'engineer', provider: 'main', model }),
    getProvider: (name: string) => (name === 'main' ? { models: [], ...provider } : undefined),
  };
  const repo = {
    getMember: () => ({ id: 'ada', name: 'Ada', kind: 'agent' }),
    getProviderCredential: () => 'test-key',
    listProviderCredentials: () => ({ main: true }),
    listMembers: () => [],
  };
  return createSpiritModelResolver({ getTeam: () => team } as never, repo as never);
}

const modelIdFor = async (provider: Record<string, unknown>, model: string, background: boolean) =>
  ((await resolverFor(provider, model)({
    organizationId: 'org-1',
    memberId: 'ada',
    role: 'worker',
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

describe('runOnBackgroundModel', () => {
  const resolve = async (background: boolean) =>
    ({ modelId: background ? 'cheap' : 'main' }) as unknown as LanguageModel;

  it('falls back to the main model when the cheap one fails', async () => {
    const run = vi.fn(async (model: LanguageModel) => {
      if ((model as { modelId: string }).modelId === 'cheap') throw new Error('model not found');
      return 'done';
    });
    await expect(runOnBackgroundModel(resolve, run)).resolves.toBe('done');
    expect(run).toHaveBeenCalledTimes(2);
  });

  it('does not repeat the call when both names point at the same model', async () => {
    const run = vi.fn(async () => {
      throw new Error('rate limited');
    });
    await expect(
      runOnBackgroundModel(async () => ({ modelId: 'main' }) as unknown as LanguageModel, run),
    ).rejects.toThrow('rate limited');
    expect(run).toHaveBeenCalledTimes(1);
  });
});
