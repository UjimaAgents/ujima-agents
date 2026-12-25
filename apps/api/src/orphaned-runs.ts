import type { Repository } from '@ujima/runtime-core';

/**
 * A run that was executing when the process ended cannot continue, so it fails.
 * A run that waits for a person has nothing in memory to lose. It stays, with
 * its approval or question, and continues when the person answers.
 */
export function closeOrphanedActiveRuns(repository: Repository): void {
  const endedAt = new Date().toISOString();
  for (const organization of repository.listOrganizations()) {
    for (const run of repository.listActiveRuns(organization.id)) {
      if (run.status !== 'queued' && run.status !== 'running') continue;
      repository.saveRun({
        ...run,
        status: 'failed',
        step: 'failed',
        summary: 'Runtime restarted before this run completed.',
        endedAt,
      });
    }

    for (const approval of repository.listPendingApprovals(organization.id)) {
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
