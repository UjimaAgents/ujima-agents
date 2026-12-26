import { describe, expect, it } from 'vitest';
import { decisionModels, defaultDecisionModel, defaultModelForProvider, getModelOptionsForProvider, MODEL_OPTIONS_BY_PROVIDER } from './model-catalog.js';

describe('model catalog', () => {
  it('offers Claude models by the ids the API accepts', () => {
    const ids = (provider: string) => getModelOptionsForProvider(provider).map((option) => option.value);

    expect(ids('anthropic')).toEqual(ids('anthropic-claude-code'));
    expect(ids('anthropic')).toEqual(
      expect.arrayContaining(['claude-fable-5-2', 'claude-opus-5-6', 'claude-sonnet-5-6', 'claude-haiku-5-5']),
    );
    expect(ids('anthropic').filter((id) => !id.startsWith('claude-'))).toEqual([]);
  });

  it('offers the default model of every provider', () => {
    for (const [provider, options] of Object.entries(MODEL_OPTIONS_BY_PROVIDER)) {
      expect(options.map((option) => option.value)).toContain(defaultModelForProvider(provider));
    }
  });
});

describe('models for decisions', () => {
  const listedIds = (provider: string, ...listed: { id: string; releasedAt?: string }[]) =>
    decisionModels(provider, listed).map(({ id }) => id);

  it('puts the cheap model of a provider first, then small new ones', () => {
    expect(listedIds('anthropic', { id: 'claude-opus-5-6' }, { id: 'claude-haiku-4-5' })[0]).toBe('claude-haiku-4-5');
    expect(listedIds('openrouter', { id: 'lab/decider' }, { id: '~typesafe/jev-latest' })[0]).toBe('~typesafe/jev-latest');
    expect(
      listedIds(
        'new-provider',
        { id: 'big-3', releasedAt: '2026-12-01' },
        { id: 'chat-mini-2', releasedAt: '2026-01-01' },
        { id: 'chat-mini-3', releasedAt: '2026-11-01' },
      ),
    ).toEqual(['chat-mini-3', 'chat-mini-2', 'big-3']);
  });

  it('knows a model before the provider sent its list', () => {
    expect(defaultDecisionModel('openrouter', [{ id: 'openai/gpt-6-mini' }])).toBe('~typesafe/jev-latest');
    expect(defaultDecisionModel('anthropic', [])).toBe('claude-haiku-4-5');
    expect(defaultDecisionModel('xai', [])).toBe('grok-4.3');
  });

  it('leaves out models that cannot chat', () => {
    expect(listedIds('openai', { id: 'gpt-6-mini-tts' }, { id: 'text-embedding-4' }, { id: 'gpt-6-mini' })).toEqual(['gpt-6-mini']);
  });
});
