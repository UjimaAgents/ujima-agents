import { rm } from 'node:fs/promises';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createScheduledJobRecord } from '@ujima/orchestrator';
import { MessageSchema } from '@ujima/shared';
import { makeScriptedModel, textParts, toolCallParts, untilAborted } from './helpers/mock-language-models.js';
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

  describe('a message to an agent at work', () => {
    /** Alice is in the first step of her work until `goOn` is called. Her later steps only answer. */
    async function atWork() {
      let goOn!: () => void;
      const waiting = new Promise<void>((resolve) => (goOn = resolve));
      const { model, prompts } = makeScriptedModel([
        async () => {
          await waiting;
          return toolCallParts('list', 'channel_list', {});
        },
        textParts('The header is done.'),
        textParts('The second thing is done too.'),
      ]);
      const stack = await start({ [ALICE]: model });
      const runs = () => stack.repo.listRuns(stack.organizationId, undefined, 100).data;
      stack.dm(ALICE, 'Build the header');
      await vi.waitFor(() => expect(prompts).toHaveLength(1), 5_000);
      return { stack, prompts, runs, goOn };
    }

    it.each([
      ['now when it changes the work', YES, 1],
      ['after the work when it can wait', NO, 2],
      ['now, as before, when the model fails', FAILS, 1],
    ])('is read %s', async (_case, reply, runCount) => {
      const { stack, prompts, runs, goOn } = await atWork();
      chance = reply;
      stack.dm(ALICE, 'Something new');
      await vi.waitFor(() => expect(asked).toHaveLength(1), 5_000);
      expect(asked[0]!.state).toMatchObject({ work_of_alice: 'Build the header' });
      await new Promise((resolve) => setTimeout(resolve, 100));
      goOn();
      await vi.waitFor(() => {
        expect(runs()).toHaveLength(runCount);
        expect(runs().every(({ status }) => status === 'completed')).toBe(true);
      }, 5_000);
      expect(JSON.stringify(prompts[1]).includes('Something new')).toBe(runCount === 1);
      expect(JSON.stringify(prompts.at(-1))).toContain('Something new');
      expect(prompts).toHaveLength(runCount + 1);
    });

    it('does not hold up the agent while the model decides', async () => {
      const { stack, prompts, goOn } = await atWork();
      vi.stubGlobal('fetch', () => new Promise(() => undefined));
      stack.dm(ALICE, 'Something new');
      goOn();
      await vi.waitFor(() => expect(JSON.stringify(prompts[1])).toContain('Something new'), 2_000);
    });

    it.each(['Stop', 'please stop now!', '@alice stop.'])('stops at once on "%s", without a model', async (text) => {
      const { stack, prompts, runs } = await atWork();
      stack.dm(ALICE, text);
      expect(runs().map(({ status }) => status)).toEqual(['cancelled']);
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(runs()).toHaveLength(1);
      expect(prompts).toHaveLength(1);
      expect(asked).toEqual([]);
    });

    it.each(['active', 'passive'] as const)('stops only the agents at work in a channel, also an agent that is %s', async (mode) => {
      const bob = makeScriptedModel([]);
      let entered = false;
      const alice = makeScriptedModel([
        (options) => {
          entered = true;
          return untilAborted(options);
        },
      ]);
      const stack = await start({ [ALICE]: alice.model, [BOB]: bob.model });
      stack.repo.setChannelMemberMode(stack.organizationId, stack.repo.getChannel(stack.organizationId, 'general')!.id, ALICE, mode);
      stack.say('@alice build the header');
      await vi.waitFor(() => expect(entered).toBe(true), 5_000);
      stack.say('Stop');
      await vi.waitFor(() =>
        expect(stack.repo.listRuns(stack.organizationId, undefined, 100).data).toMatchObject([
          { agentId: ALICE, status: 'cancelled' },
        ]),
      );
      expect(bob.prompts).toEqual([]);
      expect(asked).toEqual([]);
    });
  });

  describe('a job on a timer', () => {
    const HOUR = 3_600_000;

    /** Alice has looked at this chat an hour ago, and her next job is due. */
    async function due(type: 'heartbeat' | 'schedule', newMessage = false) {
      const { model, prompts } = makeScriptedModel([textParts('Looked.')]);
      const stack = await start({ [ALICE]: model });
      const { repo, organizationId, ownerId } = stack;
      const channelId = repo.getChannel(organizationId, 'general')!.id;
      if (newMessage) {
        stack.services.conversations.publishMessage(
          MessageSchema.parse({
            id: 'news', organizationId, threadId: channelId, channelId, senderId: ownerId, content: 'The site is slow',
            senderKind: 'human', kind: 'human', createdAt: new Date().toISOString(),
          }),
          [], undefined, { wakePolicy: 'never' },
        );
      }
      const job = createScheduledJobRecord({
        organizationId, memberId: ALICE, channelId, type,
        name: 'Look around', cronExpression: '0 * * * *', prompt: 'Answer open questions in this chat',
      });
      const ago = (hours: number) => new Date(Date.now() - hours * HOUR).toISOString();
      repo.saveScheduledJob({ ...job, lastRunAt: ago(1), nextRunAt: ago(0.1) });
      const run = async () => {
        stack.services.scheduler.start();
        // The run and the decision are both over once the job is.
        await vi.waitFor(() => expect(asked.length + prompts.length).toBeGreaterThan(0), 5_000);
        await new Promise((resolve) => setTimeout(resolve, 500));
        stack.services.scheduler.stop();
        return prompts.length;
      };
      return { run };
    }

    it.each([
      ['wakes the agent when there can be something to do', YES, 1],
      ['lets the agent sleep when clearly nothing is open', NO, 0],
      ['wakes the agent, as before, when the model fails', FAILS, 1],
    ])('a heartbeat %s', async (_case, reply, wakes) => {
      const { run } = await due('heartbeat');
      chance = reply;
      expect(await run()).toBe(wakes);
      expect(asked).toHaveLength(1);
      expect(asked[0]!.state).toMatchObject({ task: 'Look around: Answer open questions in this chat', messages: [] });
    });

    it('wakes the agent for a new message without asking a model', async () => {
      const { run } = await due('heartbeat', true);
      chance = NO;
      expect(await run()).toBe(1);
      expect(asked).toEqual([]);
    });

    it('always runs a schedule', async () => {
      const { run } = await due('schedule');
      chance = NO;
      expect(await run()).toBe(1);
      expect(asked).toEqual([]);
    });
  });
});
