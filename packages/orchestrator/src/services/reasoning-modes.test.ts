import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

// The lists are read from here, and the folder is chosen when the module loads.
const home = vi.hoisted(() => (process.env.UJIMA_HOME = `${process.env.TMPDIR ?? '/tmp'}/ujima-reasoning-modes-${process.pid}`));
import { effortToSend, reasoningModes } from './model-releases.js';

const model = (...values: string[]) => ({ reasoning_options: [{ type: 'toggle' }, { type: 'effort', values }] });
const LISTS = {
  openai: { models: { 'gpt-6-luna': model('none', 'low', 'medium', 'high', 'xhigh', 'max') } },
  anthropic: {
    models: {
      'claude-sonnet-5-6': model('low', 'medium', 'high', 'xhigh', 'max'),
      'claude-opus-4-6': model('low', 'medium', 'high', 'max'),
      'claude-haiku-4-5': { reasoning_options: [{ type: 'toggle' }] },
    },
  },
  google: { models: { 'gemini-4-hydrogen': model('low', 'medium', 'high', 'xhigh') } },
  openrouter: { models: { 'openai/gpt-6-luna': model('low', 'high') } },
};
const levels = (...efforts: string[]) => efforts.map((effort) => ({ effort, description: `About ${effort}` }));
const CODEX = [
  {
    slug: 'gpt-6.3-astra',
    default_reasoning_level: 'low',
    supported_reasoning_levels: levels('low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent'),
    multi_agent_reasoning_effort: 'xhigh',
  },
  { slug: 'gpt-5.6-sol', default_reasoning_level: 'medium', supported_reasoning_levels: levels('low', 'medium', 'max', 'ultra') },
  { slug: 'gpt-6-luna', default_reasoning_level: 'medium', supported_reasoning_levels: levels('low', 'medium') },
];

describe('reasoning modes', () => {
  const ids = async (kind: string, id: string) => (await reasoningModes(kind, id)).modes.map((mode) => mode.id);

  beforeAll(() => {
    mkdirSync(join(home, 'cache'), { recursive: true });
    writeFileSync(join(home, 'cache', 'model-releases.json'), JSON.stringify(LISTS));
    writeFileSync(join(home, 'models_cache.json'), JSON.stringify({ models: CODEX }));
    vi.stubEnv('CODEX_HOME', home);
  });
  afterAll(() => vi.unstubAllEnvs());

  it('lists what Codex lists for a model, with its default', async () => {
    expect(await reasoningModes('openai-codex', 'gpt-6.3-astra')).toEqual({
      modes: CODEX[0]!.supported_reasoning_levels.map(({ effort: id, description }) => ({ id, description })),
      standard: 'low',
    });
    // The same model has another list with an API key.
    expect(await ids('openai-codex', 'gpt-6-luna')).toEqual(['low', 'medium']);
    expect(await ids('openai', 'gpt-6-luna')).toEqual(['none', 'low', 'medium', 'high', 'xhigh', 'max']);
  });

  it('lists the levels of each Claude model', async () => {
    expect(await reasoningModes('anthropic-claude-code', 'claude-sonnet-5-6')).toMatchObject({ standard: 'high' });
    expect(await ids('anthropic-claude-code', 'claude-sonnet-5-6')).toEqual(['low', 'medium', 'high', 'xhigh', 'max']);
    expect(await ids('anthropic', 'claude-opus-4-6')).toEqual(['low', 'medium', 'high', 'max']);
    expect(await reasoningModes('anthropic-claude-code', 'claude-haiku-4-5')).toEqual({ modes: [] });
  });

  it('offers nothing that would not be sent', async () => {
    expect(await ids('google', 'gemini-4-hydrogen')).toEqual(['low', 'medium', 'high']);
    expect(await ids('openrouter', 'openai/gpt-6-luna')).toEqual([]);
    expect(await ids('openai', 'unknown')).toEqual([]);
  });

  it.each([
    ['openai-codex', 'gpt-6.3-astra', 'max', 'max'],
    // As the Codex program sends them.
    ['openai-codex', 'gpt-6.3-astra', 'ultra', 'xhigh'],
    ['openai-codex', 'gpt-5.6-sol', 'ultra', 'max'],
    ['openai-codex', 'gpt-6.3-astra', 'persistent', 'disabled'],
    ['openai-codex', 'gpt-6.3-astra', undefined, 'low'],
    // A mode that this model does not have.
    ['openai-codex', 'gpt-6-luna', 'ultra', 'medium'],
    ['openai-codex', 'gpt-6-luna', 'none', 'low'],
    ['anthropic', 'claude-opus-4-6', 'xhigh', undefined],
    ['anthropic', 'claude-sonnet-5-6', 'extra_high', 'xhigh'],
    ['anthropic', 'claude-sonnet-5-6', undefined, undefined],
    ['anthropic-claude-code', 'claude-sonnet-5-6', 'max', 'max'],
    ['anthropic-claude-code', 'claude-sonnet-5-6', 'none', 'none'],
    ['openai', 'gpt-6-luna', 'none', 'none'],
    ['openrouter', 'openai/gpt-6-luna', 'high', undefined],
  ])('sends %s %s for %s: %s', async (kind, id, chosen, sent) => {
    expect(await effortToSend(kind, id, chosen)).toBe(sent);
  });
});
