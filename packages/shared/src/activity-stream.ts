export interface ActivityEvent {
  event_id: string;
  type: string;
  publisher: string;
  timestamp: string;
  order?: number;
  task_id?: string;
  session_id?: string;
  payload?: unknown;
}

export function compareActivityEvents(a: ActivityEvent, b: ActivityEvent): number {
  if (typeof a.order === "number" && typeof b.order === "number" && a.order !== b.order) {
    return a.order - b.order;
  }

  const at = Date.parse(a.timestamp);
  const bt = Date.parse(b.timestamp);
  if (!Number.isNaN(at) && !Number.isNaN(bt) && at !== bt) {
    return at - bt;
  }

  return a.event_id.localeCompare(b.event_id);
}
