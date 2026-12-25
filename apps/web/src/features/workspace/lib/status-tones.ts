import { MAX_TASK_NUDGES, type GoalTask } from "@ujima/shared/browser";

export const COLUMNS = [
  { id: "pending", label: "To do", empty: "Nothing waits to be done." },
  { id: "in_progress", label: "In progress", empty: "Nothing is in progress." },
  { id: "completed", label: "Done", empty: "Nothing is done yet." },
] as const;

export type ColumnId = (typeof COLUMNS)[number]["id"];

/** The one place that says which column a task is in, what it is called and which color it gets. */
export function taskStatus(task: GoalTask, waitsOn?: GoalTask): { column: ColumnId; label: string; tone: "neutral" | "good" | "bad" | "you" } {
  // Reminders stop after a few tries, and then a person has to move or reassign the task.
  const stalled = (task.nudgeCount ?? 0) >= MAX_TASK_NUDGES;
  switch (task.status) {
    case "completed":
      return { column: "completed", label: "Done", tone: "good" };
    case "in_progress":
      if (stalled) return { column: "in_progress", label: "Needs you", tone: "you" };
      return { column: "in_progress", label: "In progress", tone: "neutral" };
    case "failed":
      return { column: "pending", label: "Failed", tone: "bad" };
    case "blocked_by_failure":
      return { column: "pending", label: "Blocked", tone: "bad" };
    case "blocked":
      // Waiting for an earlier task is the normal order of work, not a problem.
      if (!waitsOn) return { column: "pending", label: "Blocked", tone: "bad" };
      return { column: "pending", label: "To do", tone: "neutral" };
    case "cancelled":
      return { column: "pending", label: "Cancelled", tone: "neutral" };
    default:
      if (stalled) return { column: "pending", label: "Needs you", tone: "you" };
      return { column: "pending", label: "To do", tone: "neutral" };
  }
}
