import type { Repository } from '@ujima/runtime-core';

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
      if (run.status !== 'queued' && run.status !== 'running' && waitsForPerson) continue;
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

function isTerminalRunStatus(status: string): boolean {
  return status === 'completed' || status === 'failed' || status === 'cancelled';
}
