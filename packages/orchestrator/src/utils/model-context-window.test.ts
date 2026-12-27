import { describe, expect, it } from 'vitest';
import type { Member } from '@ujima/shared';
import { conversationContextWindowTokens, modelContextWindowTokens } from './model-context-window.js';

describe('conversationContextWindowTokens', () => {
  it.each([
    ['openrouter', 'z-ai/glm-5.1', 204_800, 204_800],
    ['openrouter', 'z-ai/glm-5.1', undefined, 1_000_000],
    ['openrouter', 'some/new-model', undefined, 128_000],
    ['openrouter', 'rekaai/reka-edge', 16_384, 32_000],
    ['openrouter', 'subquadratic/huge', 4_194_304, 1_050_000],
    ['poe', 'glm-5.1', 204_800, 204_800],
    ['anthropic', 'claude-opus-5-6', 5, 1_000_000],
  ])('uses the size that %s lists for %s: %s', (llm, model, listed, expected) => {
    const member = { id: 'a', organizationId: 'org-1', name: 'A', kind: 'agent', roleName: 'r', presence: 'online', llm, model } satisfies Member;
    expect(conversationContextWindowTokens({
      team: null,
      members: [member],
      threadMemberIds: [],
      discovered: () => listed,
    })).toBe(expected);
  });

  it('uses explicit member model when team cache is unavailable', () => {
    const member = {
      id: 'Quinn Mason',
      organizationId: 'org-1',
      name: 'Quinn Mason',
      kind: 'agent',
      roleName: 'backend-engineer',
      llm: 'deepseek',
      model: 'deepseek-v4-flash',
      presence: 'online',
    } satisfies Member;

    expect(conversationContextWindowTokens({
      team: null,
      members: [member],
      threadMemberIds: [member.id],
    })).toBe(1_000_000);
  });
});

describe('modelContextWindowTokens', () => {
  it.each([
    ['claude-opus-5-6', 1_000_000],
    ['claude-haiku-5-5', 1_000_000],
    ['claude-fable-5', 1_000_000],
    ['claude-haiku-4-5', 200_000],
  ])('knows the window of %s', (modelId, tokens) => {
    expect(modelContextWindowTokens('anthropic', modelId)).toBe(tokens);
  });
});
