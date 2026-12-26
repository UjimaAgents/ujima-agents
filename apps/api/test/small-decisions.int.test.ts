import { rm } from 'node:fs/promises';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { makeScriptedModel, textParts, toolCallParts } from './helpers/mock-language-models.js';
import { createServiceStack, type AgentModels } from './helpers/service-stack.js';

interface Decision { state: Record<string, unknown>; questions: Record<string, { instructions: string }> }

const ALICE = 'alice';
const BOB = 'bob';

/** What the decision model does: the chance of a yes for every question, or a failure. */
const YES = 0.9;
const NO = 0.02;
const FAILS = undefined;

describe('small decisions on the production service graph', () => {
  const roots: string[] = [];
  const asked: Decision[] = [];
  const phone: string[] = [];
  let chance: number | undefined;

  beforeEach(() => {
    asked.length = 0;
    phone.length = 0;
    chance = YES;
    vi.stubGlobal('fetch', async (url: string | URL, init?: RequestInit) => {
      if (String(url).startsWith('https://api.telegram.org/')) {
        phone.push((JSON.parse(String(init?.body)) as { text: string }).text);
        return Response.json({ ok: true });
      }
      if (String(url) !== 'https://openrouter.ai/api/v1/decisions') return new Response('', { status: 404 });
      const decision = JSON.parse(String(init?.body)) as Decision;
      asked.push(decision);
      if (chance === undefined) return new Response('', { status: 402 });
      const answers = Object.keys(decision.questions).map((key) => [key, { type: 'noul', noul: chance }]);
      return Response.json({ answers: Object.fromEntries(answers) });
    });
  });
  afterEach(async () => {
    vi.unstubAllGlobals();
    await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
  });

  async function start(models: AgentModels) {
    const stack = await createServiceStack(models);
    roots.push(stack.root);
    stack.services.settings.upsertProviders(stack.organizationId, { openrouter: 'test-key' });
    return stack;
  }

  describe('what reaches the phone', () => {
    async function withPhone(models: AgentModels) {
      const stack = await start(models);
      const now = new Date().toISOString();
      stack.repo.saveNotificationChannel({
        id: 'phone', organizationId: stack.organizationId, provider: 'telegram', enabled: true,
        configJson: JSON.stringify({ botToken: 'token', chatId: '1' }),
        notifyMessages: true, notifyApprovals: true, createdAt: now, updatedAt: now,
      });
      stack.services.notifications.logErrors = false;
      return stack;
    }
    const settled = () => new Promise((resolve) => setTimeout(resolve, 100));
    const answers = (text: string) => makeScriptedModel([textParts(text)]).model;

    it.each([
      ['arrives when a person is needed', YES, ['The tests fail.']],
      ['stays in the chat when no person is needed', NO, []],
      ['arrives when the model fails', FAILS, ['The tests fail.']],
    ])('a message of an agent %s', async (_case, reply, expected) => {
      const stack = await withPhone({ [ALICE]: answers('The tests fail.') });
      chance = reply;
      stack.dm(ALICE, 'Run the tests');
      await vi.waitFor(() => expect(asked).toHaveLength(1), 5_000);
      await settled();
      expect(phone).toEqual(expected.map((text) => expect.stringContaining(text)));
    });

    it('sends a message that names a person without asking a model', async () => {
      const stack = await withPhone({ [ALICE]: answers('@Owner which color?') });
      chance = NO;
      stack.dm(ALICE, 'Paint it');
      await vi.waitFor(() => expect(phone).toEqual([expect.stringContaining('which color?')]), 5_000);
      expect(asked).toEqual([]);
    });

    it('asks who answers and who needs to know in one request', async () => {
      const stack = await withPhone({ [ALICE]: answers('unused'), [BOB]: answers('unused') });
      chance = NO;
      stack.services.conversations.postToChannel({
        organizationId: stack.organizationId, senderId: ALICE, body: 'The header is done.',
        channelId: stack.repo.getChannel(stack.organizationId, 'general')!.id,
      });
      await settled();
      expect(asked).toHaveLength(1);
      expect(Object.keys(asked[0]!.questions)).toHaveLength(2);
      expect(phone).toEqual([]);
    });

    it('sends the question of an agent that waits for the answer', async () => {
      const question = { question_text: 'Which color?', options: ['Red (Recommended)', 'Blue'] };
      const stack = await withPhone({ [ALICE]: makeScriptedModel([toolCallParts('ask', 'question_ask', question)]).model });
      chance = NO;
      stack.dm(ALICE, 'Paint it');
      await vi.waitFor(() => expect(phone).toEqual([expect.stringContaining('alice asks: Which color?')]), 5_000);
    });
  });
});
