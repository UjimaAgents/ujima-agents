import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { AgentTeamHandle, Decider } from '@ujima/framework';

// The catalogue is saved in this folder, which is read when the module loads.
const home = vi.hoisted(() => (process.env.UJIMA_HOME = `${process.env.TMPDIR ?? '/tmp'}/ujima-decision-models-${process.pid}`));
import { automaticDecider, currentDecider, decisionModels } from './decision-models.js';
import { askDecisions } from './decisions.js';

const model = (input: number, output: number, extra: object = {}) => ({
  tool_call: true, cost: { input, output }, modalities: { output: ['text'] }, ...extra,
});
const effort = { reasoning_options: [{ type: 'effort', values: ['none', 'low', 'high'] }] };
const CATALOGUE = {
  openai: {
    models: {
      'gpt-7-pico': model(0.01, 0.05, effort),
      'gpt-6-luna-healthcare': model(0.1, 0.5, effort),
      'gpt-6-luna': model(0.1, 0.5, effort),
      'gpt-6.2-sol': model(2, 10, effort),
    },
  },
  anthropic: { models: { 'claude-opus-5-6': model(5, 25), 'claude-haiku-5-5': model(0.1, 0.5, effort) } },
  mistral: {
    models: {
      'mistral-large-3': model(2, 6),
      'ministral-3b': model(0.04, 0.04),
      'mistral-small-latest': model(0.15, 0.6, effort),
      'mistral-old': model(0.05, 0.1, { status: 'deprecated', ...effort }),
      'mistral-embed': model(0.1, 0, { tool_call: false }),
      'mistral-free': model(0, 0),
    },
  },
};

describe('the model that decides', () => {
  const codexHome = mkdtempSync(join(tmpdir(), 'ujima-codex-'));
  let asked: Record<string, unknown>[] = [];
  let reply: Response | undefined;

  beforeAll(() => {
    mkdirSync(home, { recursive: true });
    vi.stubEnv('CODEX_HOME', codexHome);
    writeFileSync(join(codexHome, 'auth.json'), JSON.stringify({ tokens: { access_token: 'test-token' } }));
    writeFileSync(
      join(codexHome, 'models_cache.json'),
      JSON.stringify({ models: ['gpt-6.2-sol', 'gpt-6-luna-healthcare', 'gpt-6-luna'].map((slug) => ({ slug })) }),
    );
    vi.stubGlobal('fetch', async (url: string | URL, init?: RequestInit) => {
      if (String(url).startsWith('https://models.dev/')) return Response.json(CATALOGUE);
      if (String(url).endsWith('requesty.ai/v1/models/decision')) {
        return Response.json({ data: [{ id: 'new/judge' }, { id: 'typesafe/jev-1.16.0' }] });
      }
      asked.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      if (reply) return reply;
      const events = [
        { type: 'response.created', response: { id: 'r', created_at: 1, model: 'gpt-6-luna' } },
        { type: 'response.output_text.delta', item_id: 'm', delta: '{"q0": 0.2, "q1": 0.9}' },
        { type: 'response.completed', response: { usage: { input_tokens: 1, output_tokens: 1 } } },
      ];
      return new Response(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(''), {
        headers: { 'content-type': 'text/event-stream' },
      });
    });
  });
  afterAll(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  /** `keys` are the providers with a saved key, `agent` is the model that an agent uses. */
  function setup(kinds: string[], options: { decider?: Decider; agent?: { llm: string; model: string }; role?: { provider: string; model: string }; baseUrl?: string } = {}) {
    const providers = Object.fromEntries(kinds.map((kind) => [kind, { kind, models: [], baseUrl: options.baseUrl }]));
    const team = {
      providers,
      getProvider: (name: string) => providers[name],
      getRole: (name: string) => (name === 'support' ? options.role : undefined),
      config: { policies: { decider: options.decider } },
      workspace: { root: tmpdir() },
    } as unknown as AgentTeamHandle;
    const repo = {
      listProviderCredentials: () => Object.fromEntries(kinds.map((kind) => [kind, true])),
      listMembers: () => (options.agent || options.role ? [{ kind: 'agent', roleName: 'support', ...options.agent }] : []),
      getProviderCredential: () => null,
    } as never;
    return { team, repo };
  }
  const chosenFor = (...args: Parameters<typeof setup>) => {
    const { team, repo } = setup(...args);
    return automaticDecider(repo, team, 'org');
  };

  it('is one made for decisions when a connected provider has it', async () => {
    expect(await chosenFor(['mistral', 'openrouter'])).toEqual({ provider: 'openrouter', model: '~typesafe/jev-latest' });
  });

  it('is the cheapest current model that can think a little anywhere else', async () => {
    expect(await chosenFor(['mistral'])).toEqual({ provider: 'mistral', model: 'mistral-small-latest' });
    expect(await chosenFor(['anthropic'])).toEqual({ provider: 'anthropic', model: 'claude-haiku-5-5' });
  });

  it('is the cheapest one of the login with only a subscription, and thinks as little as it can', async () => {
    const { team, repo } = setup(['openai-codex']);
    const decider = await automaticDecider(repo, team, 'org');
    expect(decider).toEqual({ provider: 'openai-codex', model: 'gpt-6-luna' });
    asked = [];
    // Codex tries a socket first. Nothing listens at this address, so the request arrives at the stub above.
    const local = setup(['openai-codex'], { baseUrl: 'http://127.0.0.1:9' }).team;
    expect(await askDecisions(repo, local, 'org', decider!, {}, ['Ana?', 'Ben?'])).toEqual([0.2, 0.9]);
    expect(asked).toMatchObject([{ model: 'gpt-6-luna', reasoning: { effort: 'low' } }]);
    reply = Response.json({ error: { message: 'The usage limit has been reached' } }, { status: 429 });
    await expect(askDecisions(repo, local, 'org', decider!, {}, ['Ana?'])).rejects.toThrow(/limit/);
    expect(asked).toHaveLength(2);
  });

  it('thinks little at a provider with the address of OpenAI too', async () => {
    const { team, repo } = setup(['mistral']);
    asked = [];
    reply = Response.json({ choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: '{"q0": 1}' } }] });
    const withKey = Object.assign(repo, { getProviderCredential: () => 'test-key' });
    const decider = { provider: 'mistral', model: 'mistral-small-latest' };
    expect(await askDecisions(withKey, team, 'org', decider, {}, ['Ana?'])).toEqual([1]);
    expect(asked).toMatchObject([{ model: 'mistral-small-latest', reasoning_effort: 'low' }]);
  });

  it('comes from a provider with a key before a subscription', async () => {
    expect((await chosenFor(['openai-codex', 'mistral']))?.provider).toBe('mistral');
  });

  it('is that of an agent when nobody knows the models of the server', async () => {
    const agent = { llm: 'ollama', model: 'qwen4' };
    expect(await chosenFor(['ollama'], { agent })).toEqual({ provider: 'ollama', model: 'qwen4' });
    expect(await chosenFor(['ollama'], { role: { provider: 'ollama', model: 'qwen4' } })).toEqual({ provider: 'ollama', model: 'qwen4' });
    expect(await chosenFor(['ollama'])).toBeUndefined();
    const proxied = { agent: { llm: 'openai', model: 'house-model' }, baseUrl: 'https://proxy.test/v1' };
    expect(await chosenFor(['openai'], proxied)).toEqual({ provider: 'openai', model: 'house-model' });
  });

  it('is the choice of the person while its provider is connected', async () => {
    const decider = { provider: 'anthropic', model: 'claude-opus-5-6' };
    const { team, repo } = setup(['anthropic', 'mistral'], { decider });
    expect(await currentDecider(repo, team, 'org')).toEqual(decider);
    const gone = setup(['mistral'], { decider });
    expect((await currentDecider(gone.repo, gone.team, 'org'))?.provider).toBe('mistral');
  });

  it('is first in the list, then small new ones, without models that cannot chat', async () => {
    const ids = async (kind: string, ...chat: { id: string; releasedAt?: string }[]) =>
      (await decisionModels(kind, async () => chat)).map(({ id }) => id);
    expect(
      await ids(
        'mistral',
        { id: 'big-3', releasedAt: '2026-12-01' },
        { id: 'chat-mini-2', releasedAt: '2026-01-01' },
        { id: 'chat-mini-3', releasedAt: '2026-11-01' },
        { id: 'mini-tts' },
        { id: 'mistral-small-latest' },
      ),
    ).toEqual(['mistral-small-latest', 'chat-mini-3', 'chat-mini-2', 'big-3']);
  });

  it('comes from the list for decisions where a service has one', async () => {
    const listChat = vi.fn(async () => [{ id: 'chat-mini' }]);
    const ids = async (kind: string, baseUrl?: string) => (await decisionModels(kind, listChat, baseUrl)).map(({ id }) => id);
    expect(await ids('requesty')).toEqual(['typesafe/jev-1.16.0', 'new/judge']);
    // The list of Vercel cannot be reached here.
    expect(await ids('vercel')).toEqual(['typesafe-ai/jev']);
    expect(listChat).not.toHaveBeenCalled();
    expect(await ids('requesty', 'https://proxy.test/v1')).toEqual(['chat-mini']);
    expect(await ids('poe')).toEqual(['chat-mini']);
  });
});
