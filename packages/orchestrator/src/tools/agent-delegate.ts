import { z } from 'zod';
import type { AgentDelegateResult, OrchestratorTool, ToolExecutionContext } from './types.js';
import { DELEGATE_KINDS } from '../utils/delegate-turn.js';

const DelegateKindSchema = z.enum(DELEGATE_KINDS);

const AgentDelegateSchema = z.object({
  action: z
    .enum(['start', 'start_many', 'status', 'join', 'read', 'stop', 'send'])
    .default('start')
    .describe('join waits for tasks to finish; read returns a task\'s messages; send adds a follow-up.'),
  target: z.string().min(1).optional().describe('start: agent name or id.'),
  task: z.string().min(1).optional().describe('start: what to do.'),
  tasks: z
    .array(z.object({ target: z.string().min(1), task: z.string().min(1), mode: DelegateKindSchema.optional() }))
    .optional()
    .describe('start_many: tasks to run in parallel.'),
  mode: DelegateKindSchema.optional().describe('explorer only reads. Default worker.'),
  execution: z
    .enum(['blocking', 'non_blocking'])
    .optional()
    .describe('blocking (default) waits for the result; non_blocking sends it to you later.'),
  timeout_ms: z.number().positive().optional().describe('Longest wait. Default 120000.'),
  task_id: z.string().optional(),
  task_ids: z.array(z.string()).optional().describe('status, join, stop: several tasks at once.'),
  message: z.string().optional().describe('send: the follow-up.'),
});

type AgentDelegateArgs = z.infer<typeof AgentDelegateSchema>;

// -----------------------------------------------------------------------
// Helpers
// -----------------------------------------------------------------------

function requireArg(args: AgentDelegateArgs, name: 'target' | 'task' | 'task_id' | 'message'): string {
  const value = args[name];
  if (!value) throw new Error(`${args.action} requires ${name}.`);
  return value;
}

function requireTaskIds(args: AgentDelegateArgs): string[] {
  const ids = args.task_ids ?? (args.task_id ? [args.task_id] : []);
  if (ids.length === 0) throw new Error(`${args.action} requires task_id or task_ids.`);
  return ids;
}

function summarizeDelegateResult(result: AgentDelegateResult) {
  return {
    task_id: result.message_id,
    delegate_index: result.delegate_index,
    agent: result.agent,
    agent_id: result.agent_id,
    thread_id: result.thread_id,
    status: result.status,
    reply_id: result.reply_id,
    reply_content: result.reply_content,
    error: result.error,
  };
}

function summarizeBatchStatus(results: AgentDelegateResult[]): string {
  if (results.every((result) => result.status === 'completed')) return 'completed';
  if (results.every((result) => result.status === 'dispatched')) return 'dispatched';
  if (results.some((result) => result.status === 'waiting_for_approval' || result.status === 'waiting_for_input')) {
    return 'waiting';
  }
  if (results.some((result) => result.status === 'delegate_failed')) return 'delegate_failed';
  if (results.some((result) => result.status === 'timed_out')) return 'timed_out';
  return 'partial';
}

function updateParentRunStep(ctx: ToolExecutionContext, step: string, summary: string): void {
  const run = ctx.repo.getRun(ctx.invocation.organizationId, ctx.invocation.runId);
  if (!run) return;
  ctx.repo.saveRun?.({ ...run, step, summary });
}

// -----------------------------------------------------------------------
// Main execute function
// -----------------------------------------------------------------------

async function executeDelegate(ctx: ToolExecutionContext, args: AgentDelegateArgs): Promise<unknown> {
  const orgId = ctx.invocation.organizationId;

  switch (args.action) {
    // ── start ────────────────────────────────────────────────────────
    case 'start': {
      const target = requireArg(args, 'target');
      const msg = requireArg(args, 'task');
      const execution = args.execution ?? 'blocking';
      updateParentRunStep(
        ctx,
        execution === 'non_blocking' ? 'delegate_dispatch' : 'delegate_wait',
        execution === 'non_blocking'
          ? `Delegated to ${target}; continuing while the task runs`
          : `Delegated to ${target}; waiting for result`,
      );

      const result: AgentDelegateResult = await ctx.delegateAgentTurn({
        organizationId: orgId,
        fromMemberId: ctx.invocation.memberId,
        to: target,
        message: msg,
        kind: args.mode,
        index: 0,
        runId: ctx.invocation.runId,
        mode: execution,
        timeoutMs: args.timeout_ms,
      });

      updateParentRunStep(ctx, 'running', 'Delegate result received');
      return {
        task_id: result.message_id,
        thread_id: result.thread_id,
        agent_id: result.agent_id,
        agent: result.agent,
        status: result.status,
        reply_content: result.reply_content,
        error: result.error,
      };
    }

    // ── start_many ────────────────────────────────────────────────────
    case 'start_many': {
      const tasks = args.tasks ?? [];
      if (tasks.length === 0) throw new Error('start_many requires a non-empty tasks array.');
      const execution = args.execution ?? 'blocking';

      updateParentRunStep(
        ctx,
        execution === 'non_blocking' ? 'delegate_dispatch' : 'delegate_wait',
        execution === 'non_blocking'
          ? `Delegated ${tasks.length} tasks; continuing while the tasks run`
          : `Delegated ${tasks.length} tasks; waiting for results`,
      );

      const results = await Promise.all(
        tasks.map((taskDef, index) =>
          ctx.delegateAgentTurn({
            organizationId: orgId,
            fromMemberId: ctx.invocation.memberId,
            to: taskDef.target,
            message: taskDef.task,
            kind: taskDef.mode ?? args.mode,
            index,
            runId: ctx.invocation.runId,
            mode: execution,
            timeoutMs: args.timeout_ms,
          })),
      );

      updateParentRunStep(ctx, 'running', `Delegate results received (${results.length})`);
      const details = results.map(summarizeDelegateResult);
      return {
        status: summarizeBatchStatus(results),
        task_ids: details.map((d) => d.task_id),
        details,
      };
    }

    // ── status ────────────────────────────────────────────────────────
    case 'status': {
      const results = await Promise.all(requireTaskIds(args).map((id) => ctx.getDelegateStatus(orgId, id)));
      const details = results.map(summarizeDelegateResult);
      return details.length === 1 ? details[0] : { results: details };
    }

    // ── join ──────────────────────────────────────────────────────────
    case 'join': {
      const results = await ctx.waitForDelegates(orgId, requireTaskIds(args), args.timeout_ms);
      return { results: results.map(summarizeDelegateResult) };
    }

    // ── read ──────────────────────────────────────────────────────────
    case 'read': {
      const taskId = requireArg(args, 'task_id');
      const messages = await ctx.readDelegateThread(orgId, taskId);
      return { task_id: taskId, messages };
    }

    // ── stop ──────────────────────────────────────────────────────────
    case 'stop': {
      const results = await Promise.all(requireTaskIds(args).map((id) => ctx.stopDelegate(orgId, id)));
      return results.length === 1 ? results[0] : { results };
    }

    // ── send ──────────────────────────────────────────────────────────
    case 'send': {
      const taskId = requireArg(args, 'task_id');
      return ctx.sendToDelegate(orgId, taskId, requireArg(args, 'message'), ctx.invocation.memberId);
    }

    default:
      throw new Error(`Unknown delegate action: ${String(args.action)}`);
  }
}

// -----------------------------------------------------------------------
// Exported tool
// -----------------------------------------------------------------------

export const agentDelegateTool: OrchestratorTool<typeof AgentDelegateSchema> = {
  id: 'agent.delegate',
  schema: AgentDelegateSchema,
  toInvocation: (args) => ({
    action: 'execute',
    resourceType: 'mcp',
    input: args as unknown as Record<string, unknown>,
  }),
  execute: (ctx) => executeDelegate(ctx, ctx.invocation.input as unknown as AgentDelegateArgs),
};
