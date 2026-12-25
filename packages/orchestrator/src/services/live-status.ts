const LIVE_STATUSES = new Set(['queued', 'running', 'waiting_for_approval', 'waiting_for_input']);

export function isLiveStatus(status: string): boolean {
  return LIVE_STATUSES.has(status);
}
