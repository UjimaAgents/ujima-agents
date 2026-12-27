import type { RunState } from "@ujima/shared/browser";
import { creditUrl } from "../decisions/decision-model";
import { settingsHref } from "../settings/shared/settings-pages";

export const PROVIDER_SETTINGS_HREF = settingsHref("providers");
export const POLICY_SETTINGS_HREF = settingsHref("policies");

export const RUN_FAILURE_FALLBACK =
  "The agent stopped before finishing. Retry, or check the logs in your terminal.";

/** Details carried alongside a conversation error when it came from a failed run. */
export interface RunFailureDetail {
  runId?: string;
  agentId?: string;
  errorCode?: string;
}

export function runFailureAction(
  { errorCode, agentId }: RunFailureDetail,
  provider?: string,
  message = "",
): { label: string; href: string } | undefined {
  const providerQuery = provider ? `&provider=${encodeURIComponent(provider)}` : "";
  switch (errorCode) {
    case "not_configured":
      return { label: "Add provider", href: `${PROVIDER_SETTINGS_HREF}&add=1${providerQuery}` };
    case "auth":
      return { label: "Open provider settings", href: PROVIDER_SETTINGS_HREF + providerQuery };
    case "model_not_found": {
      const agentQuery = agentId ? `&agent=${encodeURIComponent(agentId)}` : "";
      return { label: "Choose another model", href: settingsHref("agents") + agentQuery };
    }
    case "no_credit": {
      const href = creditUrl(message, provider);
      return href ? { label: "Add credit", href } : { label: "Open provider settings", href: PROVIDER_SETTINGS_HREF + providerQuery };
    }
  }
}

export function runFailureMessage(run: Pick<RunState, "summary">): string {
  const summary = run.summary?.trim();
  return summary ? summary : RUN_FAILURE_FALLBACK;
}

/** Your own message that started this work. Undefined for work that someone else, a schedule or a heartbeat started. */
export function ownRequest<T extends RetryCandidateMessage>(
  run: Pick<RunState, "sourceMessageId"> | undefined,
  messages: readonly T[],
  selfMemberId: string | undefined,
): T | undefined {
  if (!run?.sourceMessageId || !selfMemberId) return undefined;
  return messages.find((message) => message.id === run.sourceMessageId && message.senderId === selfMemberId);
}

interface RetryCandidateMessage {
  id: string;
  content: string;
  senderId?: string;
  createdAt?: string;
  pending?: boolean;
}

/**
 * The message to re-send when the user retries a failed run: the message that
 * woke the agent (`sourceMessageId`), or — when the run doesn't carry one —
 * the user's own latest message sent before the run started. Returns
 * undefined when neither is loaded, so the caller can hide Retry.
 */
export function resolveRetryMessage<T extends RetryCandidateMessage>(
  run: Pick<RunState, "sourceMessageId" | "startedAt"> | undefined,
  messages: readonly T[],
  selfMemberId: string | undefined,
): T | undefined {
  if (!run) return undefined;
  if (run.sourceMessageId) {
    const source = messages.find((message) => message.id === run.sourceMessageId);
    if (source?.content.trim()) return source;
  }
  if (!selfMemberId) return undefined;
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message.pending || message.senderId !== selfMemberId) continue;
    if (run.startedAt && message.createdAt && message.createdAt > run.startedAt) continue;
    if (message.content.trim()) return message;
  }
  return undefined;
}
