import { randomUUID } from 'node:crypto';
import {
  RunStateSchema,
  SocketEventNames,
  type RunState,
  AGENT_KIND,
} from '@ujima/shared';
import { findToolApprovalRequiredError, findToolInputRequiredError } from './tool-loop-result.js';
import { pendingApprovalRunSummary } from './approval-summary.js';
import { stopForegroundCommands } from '../tools/shell.js';
import { releaseComputer } from './computer.js';
import type { CreateRunInput } from './spirit-types.js';
import { SpiritServiceAgentRun } from './spirit-agent-run.js';

export class SpiritService extends SpiritServiceAgentRun {
  async resumeAfterApproval(
    organizationId: string,
    runId: string,
    allowRun = true,
    approvalScope?: string,
  ): Promise<RunState | null> {
    const run = this.repo.getRun(organizationId, runId);
    if (!run) return null;
    if (allowRun) {
      this.tools.allowRun(organizationId, runId, approvalScope);
    } else {
      return this.failRun(run, 'Approval rejected by user');
    }

    return this.resumeDirectRun(run, 'waiting_for_approval');
  }

  /** Runs the tools a human released, then lets the model continue with their results. */
  private async resumeDirectRun(
    run: RunState,
    waitingStatus: 'waiting_for_approval' | 'waiting_for_input',
  ): Promise<RunState> {
    if (run.status !== 'running' && run.status !== waitingStatus) return run;
    const key = this.runKey(run.organizationId, run.id);
    if (this.runAbortControllers.has(key)) {
      this.deferredApprovalResumes.add(key);
      return run;
    }
    if (!(await this.replayApprovedToolsForRun(run))) return run;
    return this.agentTurn.executeTurn(run);
  }

  async resumeAfterInput(
    organizationId: string,
    runId: string,
    allowRun = true,
  ): Promise<RunState | null> {
    const run = this.repo.getRun(organizationId, runId);
    if (!run) return null;
    if (!allowRun) {
      return this.failRun(run, 'Implementation rejected by user');
    }

    return this.resumeDirectRun(run, 'waiting_for_input');
  }

  async createRun(input: CreateRunInput): Promise<RunState> {
    const member = this.repo.getMember(input.organizationId, input.agentId);
    if (!member) {
      throw new Error(`Member not found: ${input.agentId}`);
    }
    if (member.kind !== AGENT_KIND) {
      throw new Error(`Member "${input.agentId}" is not an agent`);
    }
    if (member.retiredAt) {
      throw new Error(`Member "${input.agentId}" is retired`);
    }

    const run = RunStateSchema.parse({
      id: input.runId ?? randomUUID(),
      organizationId: input.organizationId,
      agentId: input.agentId,
      threadId: input.threadId,
      status: 'queued',
      step: 'queued',
      summary: input.summary ?? 'Run queued',
      startedAt: new Date().toISOString(),
      wakeReason: input.wakeReason ?? null,
      sourceMessageId: input.sourceMessageId ?? null,
      byMemberId: input.byMemberId ?? null,
      terminatingTool: null,
    });

    this.repo.saveRun(run);

    try {
      return await this.agentTurn.executeTurn(run, SocketEventNames.runStarted);
    } catch (error) {
      const latest = this.repo.getRun(run.organizationId, run.id);
      if (latest?.status === 'cancelled') {
        return latest;
      }
      if (findToolApprovalRequiredError(error)) {
        return this.waitForApproval(run, pendingApprovalRunSummary(this.repo, run.organizationId, run.id));
      }
      const inputError = findToolInputRequiredError(error);
      if (inputError) {
        const question = this.repo.getInteractiveQuestion(run.organizationId, inputError.questionId);
        return this.waitForInput(run, question?.questionText ?? 'Waiting for user input');
      }
      // Log the full stack — direct runs (workflow agent nodes, programmatic
      // spawns) otherwise fail with only the message, which hides the throw site
      // for opaque errors like "Right hand side of instanceof is not an object".
      console.error('[spirit-direct-run] run failed', {
        organizationId: run.organizationId,
        runId: run.id,
        agentId: run.agentId,
        error: error instanceof Error ? (error.stack ?? error.message) : String(error),
      });
      return this.failRun(run, (error as Error).message);
    }
  }

  listRuns(organizationId: string, cursor?: string, limit?: number) {
    return this.repo.listRuns(organizationId, cursor, limit);
  }

  listThreadTraces(organizationId: string, threadId: string, cursor?: string, limit?: number) {
    const page = this.repo.listThreadRuns(organizationId, threadId, cursor, limit);
    return {
      ...page,
      data: page.data.flatMap((run) => {
        const detail = this.getRunTraceDetail(organizationId, run.id);
        return detail ? [detail] : [];
      }),
    };
  }

  getRun(organizationId: string, runId: string) {
    return this.repo.getRun(organizationId, runId);
  }

  getRunTraceDetail(organizationId: string, runId: string) {
    const run = this.repo.getRun(organizationId, runId);
    if (!run) {
      return null;
    }

    const approvals = this.repo
      .listPendingApprovals(organizationId)
      .filter((approval) => approval.runId === runId);
    const steps = this.repo.listRunSteps(organizationId, runId);
    const message = run.threadId
      ? this.findLatestThreadMessageForRun(organizationId, run.threadId, run.id, run.agentId)
      : undefined;

    return {
      run,
      approvals,
      messages: [],
      steps,
      ...(message ? { message } : {}),
    };
  }

  /** The one way to stop a run. It also ends its model call, its running command and its delegates. */
  cancelRun(organizationId: string, runId: string, reason = 'Stopped by user'): RunState {
    const run = this.repo.getRun(organizationId, runId);
    if (!run) {
      throw new Error(`Run not found: ${runId}`);
    }
    if (['completed', 'failed', 'cancelled'].includes(run.status)) {
      return run;
    }

    const key = this.runKey(organizationId, runId);
    this.deferredApprovalResumes.delete(key);

    const cancelledAt = new Date().toISOString();
    const pendingApprovals = this.repo
      .listPendingApprovals(organizationId)
      .filter((approval) => approval.runId === runId);
    const pendingQuestions = this.repo.listInteractiveQuestionsByRunId?.(organizationId, runId) ?? [];
    for (const question of pendingQuestions) {
      if (question.status !== 'pending') continue;
      this.repo.saveInteractiveQuestion?.({
        ...question,
        status: 'superseded',
        updatedAt: cancelledAt,
      });
    }
    const cancelled = this.repo.saveRun({
      ...run,
      status: 'cancelled',
      step: 'cancelled',
      summary: reason,
      endedAt: cancelledAt,
    });
    this.runAbortControllers.get(key)?.abort();
    this.runAbortControllers.delete(key);
    stopForegroundCommands(runId);
    releaseComputer(runId);
    this.cancelDelegatesOf(cancelled);

    this.realtime.emit(
      SocketEventNames.runCompleted,
      { organizationId: run.organizationId, run: cancelled },
    );
    for (const approval of pendingApprovals) {
      const resolved = this.repo.resolveApproval(
        organizationId,
        approval.id,
        'rejected',
        'Run cancelled by user.',
      );
      if (!resolved) continue;
      this.realtime.emit(
        SocketEventNames.approvalResolved,
        { organizationId, threadId: cancelled.threadId, approval: resolved },
      );
    }
    this.invokeRunTerminalHook(cancelled);

    return cancelled;
  }

  private cancelDelegatesOf(parent: RunState): void {
    const { organizationId } = parent;
    const startedByParent = (messageId: string | null | undefined) =>
      !!messageId &&
      this.repo.getMessage(organizationId, messageId)?.metadata?.delegate?.parentRunId === parent.id;
    for (const intent of this.repo.listPendingWakeIntents(organizationId)) {
      if (startedByParent(intent.messageId)) this.repo.markWakeIntentDropped(organizationId, intent.id);
    }
    for (const run of this.repo.listActiveRuns(organizationId)) {
      if (startedByParent(run.sourceMessageId)) {
        this.cancelRun(organizationId, run.id, 'Stopped with the run that delegated it');
      }
    }
  }
}
