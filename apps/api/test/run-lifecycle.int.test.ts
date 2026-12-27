import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { RunState } from '@ujima/shared';
import { closeOrphanedActiveRuns } from '../src/orphaned-runs.js';
import { makeScriptedModel, textParts, toolCallParts, untilAborted } from './helpers/mock-language-models.js';
import { createServiceStack, type AgentModels, type ServiceStack } from './helpers/service-stack.js';

const ALICE = 'alice';
const BOB = 'bob';

describe('run lifecycle on the production service graph', () => {
  const roots: string[] = [];

  afterEach(async () => {
    await Promise.all(roots.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
  });

  async function start(models: AgentModels): Promise<ServiceStack> {
    const stack = await createServiceStack(models);
    roots.push(stack.root);
    return stack;
  }

  function runsOf(stack: ServiceStack, agentId: string): RunState[] {
    return stack.repo.listRuns(stack.organizationId, undefined, 100).data.filter((run) => run.agentId === agentId);
  }

  async function waitForRun(stack: ServiceStack, agentId: string, status: RunState['status']): Promise<RunState> {
    return vi.waitFor(() => {
      const run = runsOf(stack, agentId).find((item) => item.status === status);
      if (!run) throw new Error(`no ${status} run: ${JSON.stringify(runsOf(stack, agentId))}`);
      return run;
    }, 5_000);
  }

  function approve(stack: ServiceStack, approvalId: string) {
    return stack.services.approvals.resolveApproval({
      organizationId: stack.organizationId,
      approvalId,
      status: 'approved',
      resolution: 'allow_once',
    });
  }

  /** Sends a message while the agent runs, and returns once it waits in the wake queue. */
  async function sendAndQueue(stack: ServiceStack, body: string, metadata?: { goalMode: boolean }): Promise<void> {
    stack.services.conversations.sendDirectMessage({
      organizationId: stack.organizationId,
      senderId: stack.ownerId,
      recipientId: ALICE,
      content: body,
      metadata,
    });
    await vi.waitFor(() => expect(stack.repo.listPendingWakeIntents(stack.organizationId)).toHaveLength(1));
  }

  const shellCall = (id: string, command: string) => toolCallParts(id, 'shell', { command });

  it('runs each approved tool once when a second approval lands while the first tool runs', async () => {
    const { model, prompts } = makeScriptedModel([
      [
        ...shellCall('first', 'sleep 0.3; echo first >> ran.log').slice(0, 1),
        ...shellCall('second', 'echo second >> ran.log'),
      ],
      textParts('Both commands ran.'),
    ]);
    const stack = await start({ [ALICE]: model });
    stack.dm(ALICE, 'Run both commands.');
    await waitForRun(stack, ALICE, 'waiting_for_approval');
    const [first, second] = stack.repo.listPendingApprovals(stack.organizationId);

    await approve(stack, first!.id);
    await new Promise((resolve) => setTimeout(resolve, 100));
    await approve(stack, second!.id);
    await waitForRun(stack, ALICE, 'completed');

    expect((await readFile(join(stack.root, 'ran.log'), 'utf8')).trim().split('\n').sort()).toEqual(['first', 'second']);
    expect(prompts).toHaveLength(2);
  });

  /** An agent that asks for a slow command, which has just been approved and runs. */
  async function startSlowCommand(more: ReturnType<typeof shellCall> = [], reply = 'Done.') {
    const slow = shellCall('slow', 'echo started >> ran.log; sleep 1; echo ended >> ran.log');
    const { model } = makeScriptedModel([more.length ? [...slow.slice(0, 1), ...more] : slow, textParts(reply)]);
    const stack = await start({ [ALICE]: model });
    const log = () => readFile(join(stack.root, 'ran.log'), 'utf8');
    stack.dm(ALICE, 'Run it.');
    const run = await waitForRun(stack, ALICE, 'waiting_for_approval');
    const pending = stack.repo.listPendingApprovals(stack.organizationId);
    await approve(stack, pending.find((approval) => approval.toolCallId === 'slow')!.id);
    await vi.waitFor(async () => expect(await log()).toBe('started\n'), 5_000);
    return { stack, run, log };
  }
  const afterSlowCommand = () => new Promise((resolve) => setTimeout(resolve, 1_500));

  it('does not run a rejected tool when the answer comes while an approved one runs', async () => {
    const { stack, run, log } = await startSlowCommand(shellCall('second', 'echo second >> ran.log'));

    await stack.services.approvals.resolveApproval({
      organizationId: stack.organizationId,
      approvalId: stack.repo.listPendingApprovals(stack.organizationId)[0]!.id,
      status: 'rejected',
    });
    await afterSlowCommand();

    expect(await log()).toBe('started\nended\n');
    expect(stack.repo.getRun(stack.organizationId, run.id)?.status).toBe('failed');
  });

  it('stopping a run ends the command it waits for', async () => {
    const { stack, run, log } = await startSlowCommand();

    stack.services.runs.cancelRun(stack.organizationId, run.id);
    await afterSlowCommand();

    expect(await log()).toBe('started\n');
    expect(stack.repo.getRun(stack.organizationId, run.id)?.status).toBe('cancelled');
  });

  it('fails a run whose approved tool was running when the process ended', async () => {
    const { stack: before, run } = await startSlowCommand();

    const after = before.restart({ [ALICE]: makeScriptedModel([textParts('Hello.')]).model }, closeOrphanedActiveRuns);
    expect(after.repo.getRun(after.organizationId, run.id)?.status).toBe('failed');
    after.dm(ALICE, 'Are you there?');

    await waitForRun(after, ALICE, 'completed');
    await afterSlowCommand();
  });

  it('does not repeat an approved tool that was running when the process ended', async () => {
    const { stack: before, run, log } = await startSlowCommand(shellCall('second', 'echo second >> ran.log'));
    const { model, prompts } = makeScriptedModel([textParts('Done.')]);

    const after = before.restart({ [ALICE]: model }, closeOrphanedActiveRuns);
    await approve(after, after.repo.listPendingApprovals(after.organizationId)[0]!.id);
    await waitForRun(after, ALICE, 'completed');

    expect((await log()).split('\n').filter((line) => line !== 'ended')).toEqual(['started', 'second', '']);
    expect(JSON.stringify(prompts[0])).toContain('it may already have done its work');
    expect(after.repo.getRun(after.organizationId, run.id)?.status).toBe('completed');
    await afterSlowCommand();
  });

  /** The answer of a model that allows a shell command in the automatic review. */
  const approval = {
    content: [{ type: 'text', text: '{"decision":"approve","rationale":"safe"}' }],
    finishReason: { unified: 'stop', raw: 'stop' },
    usage: { inputTokens: { total: 1 }, outputTokens: { total: 1 } },
    warnings: [],
  };

  it('reviews a command on the fallback model when the provider of the agent is down', async () => {
    const { model } = makeScriptedModel([shellCall('first', 'echo ran >> ran.log'), textParts('Done.')]);
    Object.assign(model, {
      doGenerate: async () => {
        throw Object.assign(new Error('Overloaded'), { statusCode: 529 });
      },
    });
    const backup = Object.assign(makeScriptedModel([]).model, { doGenerate: async () => approval });
    const stack = await start({ [ALICE]: model, [BOB]: backup });
    const { settings } = stack.services;
    await settings.updatePolicies({ organizationId: stack.organizationId, shellApprovalMode: 'auto_review' });
    settings.upsertProviders(stack.organizationId, { openai: 'k' }, {}, {}, { openai: BOB });

    stack.dm(ALICE, 'Run it.');
    await waitForRun(stack, ALICE, 'completed');

    expect(existsSync(join(stack.root, 'ran.log'))).toBe(true);
    expect(stack.repo.listPendingApprovals(stack.organizationId)).toEqual([]);
  });

  it('does not start a command that the reviewer allows after the run was stopped', async () => {
    const { model } = makeScriptedModel([shellCall('first', 'echo ran >> ran.log')]);
    const stack = await start({ [ALICE]: model });
    await stack.services.settings.updatePolicies({
      organizationId: stack.organizationId,
      shellApprovalMode: 'auto_review',
    });
    const reviewed = new Promise<void>((resolve) => {
      Object.assign(model, {
        doGenerate: async () => {
          stack.services.runs.cancelRun(stack.organizationId, runsOf(stack, ALICE)[0]!.id);
          setTimeout(resolve, 500);
          return approval;
        },
      });
    });
    stack.dm(ALICE, 'Run it.');
    await reviewed;

    expect(existsSync(join(stack.root, 'ran.log'))).toBe(false);
    expect(runsOf(stack, ALICE).map((item) => item.status)).toEqual(['cancelled']);
  });

  it('can still stop a run that continued after an approval', async () => {
    let signal: AbortSignal | undefined;
    const { model } = makeScriptedModel([
      shellCall('first', 'echo first >> ran.log'),
      textParts('Waiting for the approval.'),
      (options) => {
        signal = options.abortSignal;
        return untilAborted(options);
      },
    ]);
    const stack = await start({ [ALICE]: model });
    stack.services.approvals.setOnApprovalRequested(({ approvalId }) => {
      queueMicrotask(() => void approve(stack, approvalId));
    });
    stack.dm(ALICE, 'Run it.');
    await vi.waitFor(() => expect(signal).toBeDefined(), 5_000);

    const run = await waitForRun(stack, ALICE, 'running');
    stack.services.runs.cancelRun(stack.organizationId, run.id);

    expect(signal!.aborted).toBe(true);
  });

  /** An agent whose model call goes on until something aborts it. */
  function busyAgent() {
    let signal: AbortSignal | undefined;
    const { model } = makeScriptedModel([
      (options) => {
        signal = options.abortSignal;
        return untilAborted(options);
      },
    ]);
    return {
      model,
      started: () => vi.waitFor(() => expect(signal).toBeDefined(), 5_000),
      aborted: () => signal?.aborted,
    };
  }

  const delegate = (target: string) =>
    toolCallParts(`delegate-${target}`, 'agent_delegate', { action: 'start', target, task: 'Do the work.' });

  it('stopping a run stops the delegates it started and leaves all of them cancelled', async () => {
    const bob = busyAgent();
    const carol = busyAgent();
    const stack = await start({
      [ALICE]: makeScriptedModel([
        toolCallParts('delegate', 'agent_delegate', {
          action: 'start_many',
          tasks: [
            { target: 'bob', task: 'Do the first half.' },
            { target: 'carol', task: 'Do the second half.' },
          ],
        }),
      ]).model,
      bob: bob.model,
      carol: carol.model,
    });
    stack.dm(ALICE, 'Get it done.');
    await Promise.all([bob.started(), carol.started()]);

    stack.services.runs.cancelRun(stack.organizationId, runsOf(stack, ALICE)[0]!.id);

    expect([bob.aborted(), carol.aborted()]).toEqual([true, true]);
    // Longer than one poll of the blocking delegate call, so a late write would show.
    await new Promise((resolve) => setTimeout(resolve, 800));
    expect([ALICE, 'bob', 'carol'].map((id) => runsOf(stack, id).map((run) => run.status))).toEqual([
      ['cancelled'],
      ['cancelled'],
      ['cancelled'],
    ]);
  });

  it('stopping a run drops the delegate that is still queued', async () => {
    const alice = busyAgent();
    const stack = await start({ [ALICE]: alice.model, bob: busyAgent().model });
    stack.dm(ALICE, 'Get it done.');
    await alice.started();
    const run = runsOf(stack, ALICE)[0]!;
    const task = stack.services.conversations.sendDirectMessage({
      organizationId: stack.organizationId,
      senderId: ALICE,
      recipientId: 'bob',
      content: 'Do the work.',
      ignore: true,
      metadata: { delegate: { parentRunId: run.id, kind: 'worker', status: 'queued' } },
    });
    stack.repo.enqueueWakeIntent({
      organizationId: stack.organizationId,
      threadId: task.threadId,
      memberId: 'bob',
      messageId: task.id,
      messageCreatedAt: task.createdAt,
      byMemberId: ALICE,
      reason: 'dm',
      wakeReason: 'dm',
    });

    stack.services.runs.cancelRun(stack.organizationId, run.id);

    expect(stack.repo.listPendingWakeIntents(stack.organizationId)).toEqual([]);
  });

  it('goes on when only its delegate waits for an approval, and does not delegate again', async () => {
    const bob = makeScriptedModel([shellCall('of-bob', 'echo bob >> ran.log')]).model;
    const alice = makeScriptedModel([
      delegate('bob'),
      shellCall('of-alice', 'echo alice >> ran.log'),
      textParts('Bob waits for you.'),
    ]);
    const stack = await start({ [ALICE]: alice.model, bob });
    stack.dm(ALICE, 'Get it done.');
    const own = await vi.waitFor(() => {
      const approvals = stack.repo.listPendingApprovals(stack.organizationId);
      return approvals.find((approval) => approval.toolCallId === 'of-alice') ?? expect.fail('not asked yet');
    }, 5_000);
    await approve(stack, own.id);
    await waitForRun(stack, ALICE, 'completed');

    const bobsRun = await waitForRun(stack, 'bob', 'waiting_for_approval');
    const { data: messages } = stack.repo.listMessages(stack.organizationId, bobsRun.threadId!);
    expect(messages.filter((message) => message.senderId === ALICE)).toHaveLength(1);
    // The model still sees that it delegated.
    expect(JSON.stringify(alice.prompts[2])).toContain('agent_delegate');
  });

  it('agent.manage kill aborts the model call of the killed agent', async () => {
    const alice = busyAgent();
    const bob = busyAgent();
    const stack = await start({ [ALICE]: alice.model, bob: bob.model });
    stack.dm(ALICE, 'Start.');
    stack.dm('bob', 'Start.');
    await Promise.all([alice.started(), bob.started()]);
    const caller = runsOf(stack, ALICE)[0]!;

    const result = await stack.services.tools.invoke({
      organizationId: stack.organizationId,
      runId: caller.id,
      memberId: ALICE,
      threadId: caller.threadId,
      toolCallId: 'kill',
      toolId: 'agent.manage',
      action: 'execute',
      resourceType: 'mcp',
      input: { action: 'kill', agent_id: 'bob' },
      // The path taken after a human approved the call.
      bypassPermission: true,
    });

    expect(result).toMatchObject({ ok: true, output: { result: { runsCancelled: 1 } } });
    expect([alice.aborted(), bob.aborted()]).toEqual([false, true]);
    expect(runsOf(stack, 'bob').map((run) => run.status)).toEqual(['cancelled']);
  });

  it('stopping a delegate aborts its model call', async () => {
    const bob = busyAgent();
    const stack = await start({
      [ALICE]: makeScriptedModel([delegate('bob'), textParts('Bob was stopped.')]).model,
      bob: bob.model,
      carol: makeScriptedModel([
        () =>
          toolCallParts('stop', 'agent_delegate', {
            action: 'stop',
            task_id: runsOf(stack, 'bob')[0]!.sourceMessageId,
          }),
        textParts('Stopped.'),
      ]).model,
    });
    stack.dm(ALICE, 'Delegate it.');
    await bob.started();
    stack.dm('carol', 'Stop the task of Bob.');
    await waitForRun(stack, 'carol', 'completed');

    expect(bob.aborted()).toBe(true);
    expect(runsOf(stack, 'bob').map((run) => run.status)).toEqual(['cancelled']);
  });

  it('stopping a delegate that is still queued leaves the other task of that agent alone', async () => {
    const bob = busyAgent();
    const twoTasks = toolCallParts('delegate', 'agent_delegate', {
      action: 'start_many',
      execution: 'non_blocking',
      tasks: [
        { target: 'bob', task: 'Do the first half.' },
        { target: 'bob', task: 'Do the second half.' },
      ],
    });
    let queued = '';
    const stack: ServiceStack = await start({
      [ALICE]: makeScriptedModel([
        twoTasks,
        async () => {
          await bob.started();
          queued = await vi.waitFor(() => stack.repo.listPendingWakeIntents(stack.organizationId)[0]!.messageId);
          return toolCallParts('stop', 'agent_delegate', { action: 'stop', task_id: queued });
        },
        () => toolCallParts('status', 'agent_delegate', { action: 'status', task_id: queued }),
        textParts('Stopped the second half.'),
      ]).model,
      bob: bob.model,
    });
    stack.dm(ALICE, 'Get it done.');
    const run = await waitForRun(stack, ALICE, 'completed');

    expect(bob.aborted()).toBe(false);
    expect(runsOf(stack, 'bob').map((item) => item.status)).toEqual(['running']);
    expect(stack.repo.listPendingWakeIntents(stack.organizationId)).toEqual([]);
    const steps = stack.repo.listRunSteps(stack.organizationId, run.id);
    expect(JSON.stringify(steps.find((step) => step.toolCallId === 'status')?.output)).toContain('Stopped by delegator');
    stack.services.runs.cancelRun(stack.organizationId, runsOf(stack, 'bob')[0]!.id);
  });

  it('aborting a workflow aborts its running step and keeps the workflow aborted', async () => {
    const bob = busyAgent();
    const stack = await start({ bob: bob.model });
    const channelId = stack.repo.getChannel(stack.organizationId, 'general')!.id;
    const { workflowRunId } = await stack.services.workflowEngine.startRun({
      organizationId: stack.organizationId,
      name: 'build',
      input: 'go',
      initiatedBy: stack.ownerId,
      channelId,
      threadId: channelId,
      inlineGraph: {
        nodes: [
          { id: 't', kind: 'trigger', position: { x: 0, y: 0 }, config: {} },
          { id: 'step', kind: 'agent', position: { x: 0, y: 0 }, config: { agentId: 'bob', prompt: 'Build it.' } },
        ],
        edges: [{ id: 'e', source: 't', sourcePort: 'main', target: 'step', targetPort: 'main' }],
      } as never,
    });
    await bob.started();

    await stack.services.workflowEngine.transition({
      organizationId: stack.organizationId,
      workflowRunId,
      action: 'abort',
      idempotencyKey: 'abort-1',
    });
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(bob.aborted()).toBe(true);
    expect(runsOf(stack, 'bob').map((run) => run.status)).toEqual(['cancelled']);
    expect(stack.repo.getWorkflowRun(stack.organizationId, workflowRunId)?.status).toBe('failed');
  });

  it('finishes work that needs more than a dozen steps', async () => {
    const stack = await start({
      [ALICE]: makeScriptedModel([
        ...Array.from({ length: 20 }, (_, index) => toolCallParts(`list-${index}`, 'channel_list', {})),
        textParts('All channels are checked.'),
      ]).model,
    });
    stack.dm(ALICE, 'Check every channel.');

    expect((await waitForRun(stack, ALICE, 'completed')).summary).toBe('All channels are checked.');
  });

  it('wakes the agent that a plain text answer mentions, once, and not for progress text', async () => {
    const bob = makeScriptedModel([textParts('The build is green.')]);
    const stack = await start({
      [ALICE]: makeScriptedModel([
        [...textParts('I will ask @bob in a moment.').slice(0, 3), ...toolCallParts('list', 'channel_list', {})],
        textParts('@bob please check the build.'),
      ]).model,
      bob: bob.model,
    });
    const general = stack.repo.getChannel(stack.organizationId, 'general')!.id;
    stack.repo.setChannelMemberMode(stack.organizationId, general, 'bob', 'passive');
    stack.say('@alice get the build checked');
    await waitForRun(stack, ALICE, 'completed');
    await waitForRun(stack, 'bob', 'completed');

    const { data } = stack.repo.listMessages(stack.organizationId, general, undefined, 100);
    const answers = data.filter((message) => message.content === '@bob please check the build.');
    expect(answers).toHaveLength(1);
    expect(answers[0]!.metadata?.runProgress).toBeUndefined();
    expect(runsOf(stack, 'bob').map((run) => [run.wakeReason, run.sourceMessageId])).toEqual([
      ['mention', answers[0]!.id],
    ]);
  });

  it('does not wake the agent that the text of a stopped answer mentions', async () => {
    let streaming = false;
    const bob = makeScriptedModel([textParts('The build is green.')]);
    const stack = await start({
      [ALICE]: makeScriptedModel([
        (options) => {
          streaming = true;
          return [...textParts('@bob please check the build.').slice(0, 3), untilAborted(options)];
        },
      ]).model,
      bob: bob.model,
    });
    stack.say('@alice get the build checked');
    await vi.waitFor(() => expect(streaming).toBe(true), 5_000);
    await new Promise((resolve) => setTimeout(resolve, 200));
    stack.services.runs.cancelRun(stack.organizationId, runsOf(stack, ALICE)[0]!.id);
    await new Promise((resolve) => setTimeout(resolve, 300));

    const general = stack.repo.getChannel(stack.organizationId, 'general')!.id;
    const { data } = stack.repo.listMessages(stack.organizationId, general, undefined, 100);
    expect(data.map((message) => message.content)).toContain('@bob please check the build.');
    expect(runsOf(stack, 'bob')).toEqual([]);
  });

  it('shows a running agent the message that arrives during its run, once, and does not wake it again', async () => {
    const list = (id: string) => toolCallParts(id, 'channel_list', {});
    const { model, prompts } = makeScriptedModel([
      textParts('Hello.'),
      async () => {
        await sendAndQueue(stack, 'Also check the footer.');
        return list('one');
      },
      list('two'),
      textParts('Header and footer are fine.'),
    ]);
    const stack = await start({ [ALICE]: model });
    stack.dm(ALICE, 'Hello.');
    await waitForRun(stack, ALICE, 'completed');
    stack.dm(ALICE, 'Check the header.');
    await vi.waitFor(() =>
      expect(runsOf(stack, ALICE).map((run) => run.status)).toEqual(['completed', 'completed']), 5_000);

    const usersSaid = prompts.slice(1).map((prompt) =>
      prompt.filter((message) => message.role === 'user').map((message) => JSON.stringify(message.content)));
    const timesSaid = (body: string) =>
      usersSaid.map((messages) => messages.filter((content) => content.includes(`${body}"`)).length);
    expect(timesSaid('Check the header.')).toEqual([1, 1, 1]);
    expect(timesSaid('Also check the footer.')).toEqual([0, 1, 1]);
    expect(stack.repo.listPendingWakeIntents(stack.organizationId)).toEqual([]);
  });

  it.each([
    ['arrives during the last step', undefined, [textParts('Header is fine.')]],
    ['asks for a goal', { goalMode: true }, [toolCallParts('one', 'channel_list', {}), textParts('Header is fine.')]],
  ])('gives a message its own run when it %s', async (_name, metadata, [first, ...rest]) => {
    const { model } = makeScriptedModel([
      async () => {
        await sendAndQueue(stack, 'Also check the footer.', metadata);
        return first!;
      },
      ...rest,
      textParts('Footer is fine.'),
    ]);
    const stack = await start({ [ALICE]: model });
    stack.dm(ALICE, 'Check the header.');

    await vi.waitFor(() =>
      expect(runsOf(stack, ALICE).map((run) => run.status)).toEqual(['completed', 'completed']), 5_000);
  });

  it('continues after an approval from where it stopped, with the message sent meanwhile', async () => {
    const { model, prompts } = makeScriptedModel([
      shellCall('first', 'echo first >> ran.log'),
      textParts('Done, and in French.'),
    ]);
    const stack = await start({ [ALICE]: model });
    stack.dm(ALICE, 'Run the command.');
    await waitForRun(stack, ALICE, 'waiting_for_approval');
    await sendAndQueue(stack, 'Answer in French.');

    await approve(stack, stack.repo.listPendingApprovals(stack.organizationId)[0]!.id);
    await waitForRun(stack, ALICE, 'completed');

    // The request comes first, so the finished command does not look like old work.
    const continued = JSON.stringify(prompts[1]);
    const order = ['Run the command.', 'tool-result', 'Answer in French.'].map((part) => continued.lastIndexOf(part));
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(order).not.toContain(-1);
    // The message is answered already, so it starts no second run.
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(runsOf(stack, ALICE)).toHaveLength(1);
    expect(prompts).toHaveLength(2);
  });

  it('keeps waiting runs answerable across a restart and fails only the run that was executing', async () => {
    const carol = busyAgent();
    const before = await start({
      [ALICE]: makeScriptedModel([shellCall('first', 'echo first >> ran.log')]).model,
      bob: makeScriptedModel([
        toolCallParts('ask', 'question_ask', {
          question_text: 'Which one?',
          options: ['Red (Recommended)', 'Blue'],
        }),
      ]).model,
      carol: carol.model,
    });
    for (const agentId of [ALICE, 'bob', 'carol']) before.dm(agentId, 'Start.');
    await waitForRun(before, ALICE, 'waiting_for_approval');
    await waitForRun(before, 'bob', 'waiting_for_input');
    await carol.started();

    const after = before.restart(
      {
        [ALICE]: makeScriptedModel([textParts('The command ran.')]).model,
        bob: makeScriptedModel([textParts('Red it is.')]).model,
        carol: carol.model,
      },
      closeOrphanedActiveRuns,
    );

    expect(runsOf(after, 'carol')).toMatchObject([
      { status: 'failed', summary: 'Runtime restarted before this run completed.' },
    ]);
    await approve(after, after.repo.listPendingApprovals(after.organizationId)[0]!.id);
    const question = after.repo.listInteractiveQuestionsByRunId(after.organizationId, runsOf(after, 'bob')[0]!.id)[0]!;
    after.services.goals.answer(after.organizationId, question.id, 'Red (Recommended)');

    await waitForRun(after, ALICE, 'completed');
    await waitForRun(after, 'bob', 'completed');
    expect(await readFile(join(after.root, 'ran.log'), 'utf8')).toBe('first\n');
  });

  it('starts the wakes that were still queued when the process ended', async () => {
    const before = await start({ bob: makeScriptedModel([textParts('Hello.')]).model });
    before.dm('bob', 'Hello.');
    const greeting = await waitForRun(before, 'bob', 'completed');
    // Saved by hand, because a live run would outlive the restart in this test process.
    before.repo.saveRun({ ...greeting, id: randomUUID(), status: 'running', endedAt: undefined });
    const second = before.dm('bob', 'Second task.');
    await vi.waitFor(() => expect(before.repo.listPendingWakeIntents(before.organizationId)).toHaveLength(1));

    const after = before.restart({ bob: makeScriptedModel([textParts('Done.')]).model }, closeOrphanedActiveRuns);
    after.services.startQueuedWakes();

    await vi.waitFor(() =>
      expect(runsOf(after, 'bob').map((run) => [run.sourceMessageId, run.status])).toContainEqual([second.id, 'completed']),
    );
    expect(after.repo.listPendingWakeIntents(after.organizationId)).toEqual([]);
  });

  it('stopping one agent keeps the queued wakes of the others', async () => {
    const alice = busyAgent();
    const bob = busyAgent();
    const stack = await start({ [ALICE]: alice.model, bob: bob.model });
    stack.say('Start.');
    await Promise.all([alice.started(), bob.started()]);
    stack.say('One more thing.');
    const queuedFor = () =>
      stack.repo.listPendingWakeIntents(stack.organizationId).map((intent) => intent.memberId).sort();
    await vi.waitFor(() => expect(queuedFor()).toEqual([ALICE, 'bob']));

    stack.services.runs.cancelRun(stack.organizationId, runsOf(stack, ALICE)[0]!.id);
    await vi.waitFor(() => expect(queuedFor()).not.toContain(ALICE));

    expect(queuedFor()).toEqual(['bob']);
  });
});
