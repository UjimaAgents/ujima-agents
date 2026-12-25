import { readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { RunState } from '@ujima/shared';
import { makeScriptedModel, textParts, toolCallParts, untilAborted } from './helpers/mock-language-models.js';
import { createServiceStack, type AgentModels, type ServiceStack } from './helpers/service-stack.js';

const ALICE = 'alice';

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
    stack.say('@alice run both commands');
    await waitForRun(stack, ALICE, 'waiting_for_approval');
    const [first, second] = stack.repo.listPendingApprovals(stack.organizationId);

    await approve(stack, first!.id);
    await new Promise((resolve) => setTimeout(resolve, 100));
    await approve(stack, second!.id);
    await waitForRun(stack, ALICE, 'completed');

    expect((await readFile(join(stack.root, 'ran.log'), 'utf8')).trim().split('\n').sort()).toEqual(['first', 'second']);
    expect(prompts).toHaveLength(2);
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
    stack.say('@alice run it');
    await vi.waitFor(() => expect(signal).toBeDefined(), 5_000);

    const run = await waitForRun(stack, ALICE, 'running');
    stack.services.runs.cancelRun(stack.organizationId, run.id);

    expect(signal!.aborted).toBe(true);
  });
});
