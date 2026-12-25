import type { RunState } from "@ujima/shared/browser";
import type { StatusVariant } from "./components/chat/primitives";

export const PROVIDER_SETTINGS_HREF = "/settings/organization?tab=providers";
export const POLICY_SETTINGS_HREF = "/settings/organization?tab=policies";

export const RUN_FAILURE_FALLBACK =
  "The agent stopped before finishing. Retry, or check the logs in your terminal.";

/** Details carried alongside a conversation error when it came from a failed run. */
export interface RunFailureDetail {
  runId?: string;
  agentId?: string;
  errorCode?: string;
}

const PROVIDER_ERROR_CODES = new Set(["auth", "not_configured", "model_not_found"]);

/** True when the fix for this failure lives in provider settings. */
export function failureNeedsProviderSettings(errorCode: string | undefined): boolean {
  return errorCode !== undefined && PROVIDER_ERROR_CODES.has(errorCode);
}

export function runFailureMessage(run: Pick<RunState, "summary">): string {
  const summary = run.summary?.trim();
  return summary ? summary : RUN_FAILURE_FALLBACK;
}

export function runStatusPresentation(status: RunState["status"]): { variant: StatusVariant; label: string } {
  switch (status) {
    case "completed":
      return { variant: "active", label: "Completed" };
    case "running":
      return { variant: "active", label: "Running" };
    case "queued":
      return { variant: "idle", label: "Queued" };
    case "waiting_for_approval":
      return { variant: "idle", label: "Waiting for approval" };
    case "waiting_for_input":
      return { variant: "idle", label: "Waiting for input" };
    case "failed":
      return { variant: "error", label: "Failed" };
    case "cancelled":
      return { variant: "offline", label: "Cancelled" };
    default:
      return {
        variant: "idle",
        label: String(status)
          .split("_")
          .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
          .join(" "),
      };
  }
}

interface RetryCandidateMessage {
  id: string;
  content: string;
  senderId?: string;
  createdAt?: string;
  pending?: boolean;
}

/**
 * The text to re-send when the user retries a failed run: the message that
 * woke the agent (`sourceMessageId`), or — when the run doesn't carry one —
 * the user's own latest message sent before the run started. Returns
 * undefined when neither is loaded, so the caller can hide Retry.
 */
export function resolveRetryContent(
  run: Pick<RunState, "sourceMessageId" | "startedAt"> | undefined,
  messages: readonly RetryCandidateMessage[],
  selfMemberId: string | undefined,
): string | undefined {
  if (!run) return undefined;
  if (run.sourceMessageId) {
    const source = messages.find((message) => message.id === run.sourceMessageId);
    const content = source?.content.trim();
    if (content) return content;
  }
  if (!selfMemberId) return undefined;
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message.pending || message.senderId !== selfMemberId) continue;
    if (run.startedAt && message.createdAt && message.createdAt > run.startedAt) continue;
    const content = message.content.trim();
    if (content) return content;
  }
  return undefined;
}
