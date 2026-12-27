import type { ActivityEvent, RunState } from "@ujima/shared/browser";

const LIVE_RUN_STATUSES = new Set(["queued", "running", "waiting_for_approval", "waiting_for_input"]);
const MAX_ACTIVITY_LOOKBACK = 160;

const TOOL_NAME_LABELS: Record<string, string> = {
  view: "Reading file",
  ls: "Listing directory",
  glob: "Finding files",
  grep: "Searching files",
  write: "Writing file",
  edit: "Editing file",
  multiedit: "Editing files",
  shell: "Running command",
  download: "Downloading",
  computer: "Using an app",
  fetch: "Fetching URL",
  web_search: "Searching web",
  "memory.write": "Saved memory",
  "memory.recall": "Recalled memory",
  "memory.forget": "Forgot memory",
  "goal.start": "Creating goal",
  "goal.task.update": "Updating task",
  "question.ask": "Asking question",
  "channel.reply": "Replying",
  "message.react": "Reacting",
  "channel.recall": "Recalling context",
  "channel.read": "Reading messages",
  "channel.list": "Listing channels",
  "channel.set_member_mode": "Setting member mode",
  "agent.delegate": "Delegating task",
  "agent.manage": "Managing agents",
  procedure: "Managing procedures",
  schedule: "Managing schedule",
  "skill.read": "Reading skill",
};

function toolNameToLabel(toolName: string): string {
  return TOOL_NAME_LABELS[toolName] ?? `Using ${toolName}`;
}

function objOrUndefined(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  return value as Record<string, unknown>;
}

/** What one activity event says the agent does, or nothing. */
function operationLabel(event: ActivityEvent): string | undefined {
  const payload = objOrUndefined(event.payload);
  switch (event.type) {
    case "run_chunk":
      return payload?.kind === "reasoning" ? "Thinking" : "Writing";
    case "tool_called": {
      const toolCall = objOrUndefined(payload?.toolCall);
      const toolName = toolCall?.toolName ?? objOrUndefined(payload?.toolResult)?.toolName;
      const app = objOrUndefined(toolCall?.args)?.app;
      if (toolName === "computer" && typeof app === "string") return `Uses ${app}`;
      return typeof toolName === "string" ? toolNameToLabel(toolName) : "Using tool";
    }
    case "tool_result": {
      const result = objOrUndefined(payload?.toolResult);
      if (result?.isError === true) return "Tool error";
      if (objOrUndefined(result?.result)?.status === "waiting_for_approval") return "Approval required";
      const toolName = objOrUndefined(payload?.toolCall)?.toolName ?? result?.toolName;
      const emoji = objOrUndefined(result?.result)?.emoji;
      if (toolName === "message.react") return typeof emoji === "string" ? `Reacted with ${emoji}` : "Reacted";
      return typeof toolName === "string" ? `${toolNameToLabel(toolName)} done` : "Tool finished";
    }
    case "approval_requested":
      return "Approval required";
    case "run_waiting_for_input":
      return "Waiting for input";
    case "run_failed":
      return "Failed";
    default:
      return undefined;
  }
}

/** One line for a live run: its latest operation, or else what its status says. */
function liveActivityTextForRun(run: RunState, activity: readonly ActivityEvent[]): string {
  for (let i = activity.length - 1; i >= Math.max(0, activity.length - MAX_ACTIVITY_LOOKBACK); i -= 1) {
    if (activity[i].task_id !== run.id) continue;
    const label = operationLabel(activity[i]);
    if (label) return label;
  }
  if (run.status === "waiting_for_approval") return "Waiting for approval";
  if (run.status === "waiting_for_input") return "Waiting for input";
  if (run.status === "queued") return "Queued";
  const step = run.step?.trim();
  return step ? `Working: ${step}` : "Working";
}

/**
 * Finds the most recent live run from a list and returns its compact
 * activity text. Returns undefined when no run is currently live.
 */
export function liveActivityTextForRuns(
  runs: readonly RunState[],
  activity: readonly ActivityEvent[],
): string | undefined {
  let selected: RunState | undefined;
  for (const run of runs) {
    if (!LIVE_RUN_STATUSES.has(run.status)) continue;
    if (!selected || Date.parse(run.startedAt) > Date.parse(selected.startedAt)) selected = run;
  }
  return selected ? liveActivityTextForRun(selected, activity) : undefined;
}
