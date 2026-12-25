import type { Repository } from '@ujima/runtime-core';
import type { ApprovalRequest, RunState } from '@ujima/shared';

/**
 * A run that was executing when the process ended cannot continue, so it fails.
 * A run that waits for a person has nothing in memory to lose. It stays, with
 * its approval or question, and continues when the person answers. Without one,
 * the person had answered and the process ended before the run went on.
 */
export function closeOrphanedActiveRuns(repository: Repository): void {
  const endedAt = new Date().toISOString();
  for (const organization of repository.listOrganizations()) {
    const approvals = repository.listPendingApprovals(organization.id);
    for (const run of repository.listActiveRuns(organization.id)) {
      const waitsForPerson =
        approvals.some((approval) => approval.runId === run.id) ||
        repository
          .listInteractiveQuestionsByRunId(organization.id, run.id)
          .some((question) => question.status === 'pending');
      if (run.status !== 'queued' && run.status !== 'running' && waitsForPerson) {
        closeInterruptedSteps(repository, run, approvals);
        continue;
      }
      repository.saveRun({
        ...run,
        status: 'failed',
        step: 'failed',
        summary: 'Runtime restarted before this run completed.',
        endedAt,
      });
    }

    for (const approval of approvals) {
      const run = approval.runId ? repository.getRun(organization.id, approval.runId) : null;
      if (!run || isTerminalRunStatus(run.status)) {
        repository.deleteApproval(organization.id, approval.id);
      }
    }
  }
}

/**
 * A tool that a person approved, but that has no result, was running when the
 * process ended. It would run a second time when the run continues, so the agent
 * is told to check instead.
 */
function closeInterruptedSteps(repository: Repository, run: RunState, pending: ApprovalRequest[]): void {
  for (const step of repository.listRunSteps(run.organizationId, run.id)) {
    const { status, approvalId } = (step.output ?? {}) as { status?: unknown; approvalId?: unknown };
    if (status !== 'waiting_for_approval' || typeof approvalId !== 'string') continue;
    if (pending.some((approval) => approval.id === approvalId)) continue;
    repository.saveRunStep({
      ...step,
      status: 'error',
      output: {
        status: 'blocked',
        error: 'Ujima stopped while this tool ran, so it may already have done its work. Check before you run it again.',
      },
    });
  }
}

function isTerminalRunStatus(status: string): boolean {
  return status === 'completed' || status === 'failed' || status === 'cancelled';
}
