import { describe, expect, it } from 'vitest';
import { defaultModelForProvider, getModelOptionsForProvider, MODEL_OPTIONS_BY_PROVIDER } from './model-catalog.js';

describe('model catalog', () => {
  it('offers Claude models by the ids the API accepts', () => {
    const ids = (provider: string) => getModelOptionsForProvider(provider).map((option) => option.value);

    expect(ids('anthropic')).toEqual(ids('anthropic-claude-code'));
    expect(ids('anthropic')).toEqual(
      expect.arrayContaining(['claude-fable-5-2', 'claude-opus-5-6', 'claude-sonnet-5-6', 'claude-haiku-5-5']),
    );
    const claudeIds = [...ids('anthropic'), ...ids('openrouter').filter((id) => id.startsWith('anthropic/'))];
    expect(claudeIds.filter((id) => !/^(anthropic\/)?claude-/.test(id))).toEqual([]);
  });

  it('offers the default model of every provider', () => {
    for (const [provider, options] of Object.entries(MODEL_OPTIONS_BY_PROVIDER)) {
      expect(options.map((option) => option.value)).toContain(defaultModelForProvider(provider));
    }
  });
});
