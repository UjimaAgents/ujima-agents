import { memo } from "react";
import type { RunState } from "@ujima/shared/browser";
import { StatusBadge } from "./chat/primitives";
import { InlineNotice } from "./inline-notice";
import {
  PROVIDER_SETTINGS_HREF,
  failureNeedsProviderSettings,
  runFailureMessage,
  runStatusPresentation,
} from "../run-failure";

export const RunCard = memo(function RunCard({
  run,
  blockedReason,
  agentName,
  onRetry,
}: {
  run: RunState;
  blockedReason?: string;
  /** Display name for `run.agentId`; falls back to the id. */
  agentName?: string;
  /** Re-sends the message that started this run. Omit to hide Retry. */
  onRetry?: () => void;
}) {
  const status = runStatusPresentation(run.status);
  const failed = run.status === "failed";
  const name = agentName ?? run.agentId;
  const stepLabel = run.step && !failed ? run.step : status.label;
  return (
    <div className="rounded-xl border border-zinc-200 bg-zinc-50 px-4 py-3 dark:border-zinc-800 dark:bg-zinc-900/50">
      <div className="flex items-center justify-between gap-3">
        <div className="min-w-0">
          <p className="text-xs font-bold text-zinc-900 dark:text-white">
            {failed ? `${name} couldn't finish` : run.summary || "Run"}
          </p>
          <p className="text-xs text-zinc-500">
            {stepLabel} · {name}
          </p>
          {blockedReason ? (
            <p className="mt-1 text-xs text-red-600 dark:text-red-400">
              Blocked: {blockedReason}
            </p>
          ) : null}
        </div>
        <StatusBadge variant={status.variant} label={status.label} />
      </div>
      {failed ? (
        <InlineNotice
          className="mt-2"
          variant="error"
          title={runFailureMessage(run)}
          primaryAction={onRetry ? { label: "Retry", onClick: onRetry } : undefined}
          secondaryAction={
            failureNeedsProviderSettings(run.errorCode)
              ? { label: "Open provider settings", href: PROVIDER_SETTINGS_HREF }
              : undefined
          }
        />
      ) : null}
    </div>
  );
});
