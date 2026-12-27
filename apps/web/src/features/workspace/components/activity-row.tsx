import { memo, useSyncExternalStore } from "react";
import { ChevronRight } from "lucide-react";
import { MemberFace } from "@/components/ui/agent-face";
import { formatTimestamp } from "../lib/format-timestamp";
import { describeActivity } from "../activity-events";

const TICK_MS = 30_000;

function subscribeMinuteTick(onChange: () => void) {
  const id = window.setInterval(onChange, TICK_MS);
  return () => window.clearInterval(id);
}

// Bucketed so the snapshot identity only changes when a re-render is
// actually needed (once per tick), keeping useSyncExternalStore cheap.
function minuteTickSnapshot() {
  return Math.floor(Date.now() / TICK_MS);
}

/** Re-renders the row periodically so relative timestamps never go stale. */
function useMinuteTick() {
  return useSyncExternalStore(subscribeMinuteTick, minuteTickSnapshot, () => 0);
}

export const ActivityRow = memo(function ActivityRow({
  event,
  members,
  onOpenTask,
}: {
  event: {
    event_id: string;
    type: string;
    publisher: string;
    timestamp: string;
    task_id?: string;
    payload?: unknown;
  };
  members: { id: string; name: string; kind: string }[];
  /** Called with event.task_id when the row is clicked, if present. */
  onOpenTask?: (taskId: string) => void;
}) {
  useMinuteTick();
  const display = describeActivity(event);
  const member = members.find((item) => item.id === event.publisher || item.name === event.publisher);
  const clickable = Boolean(event.task_id && onOpenTask);
  const Row = clickable ? "button" : "div";

  return (
    <Row
      {...(clickable
        ? { type: "button" as const, onClick: () => onOpenTask?.(event.task_id as string), title: "View in Tasks" }
        : {})}
      className={`-mx-2 flex items-center gap-3 rounded-field px-2 py-2 text-left ${clickable ? "hover:bg-fill" : ""}`}
    >
      {member ? <MemberFace member={member} members={members} size={28} /> : null}
      <span className="min-w-0 flex-1">
        <span className="block text-sub">{display.title}</span>
        <span className="block line-clamp-2 text-label break-all text-mute">{display.detail}</span>
      </span>
      <span className="shrink-0 text-label text-faint">{formatTimestamp(event.timestamp)}</span>
      {clickable ? <ChevronRight className="size-4 shrink-0 text-faint" aria-hidden="true" /> : null}
    </Row>
  );
});
