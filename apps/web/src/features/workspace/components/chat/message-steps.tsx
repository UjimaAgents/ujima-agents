"use client";

import { useState } from "react";
import { Check, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { groupTraceSteps } from "../../trace-grouping";
import { describeStep, StepList, StepsLine } from "./aggregated-run-panel";
import { ToolCallIcon } from "./trace-layout";
import type { TraceStepData } from "./trace-types";

/**
 * What the agent did, in the chat. Finished: one line on the name line that opens the list of steps below it.
 * While it works: the last three steps, as the bubble.
 */
export function MessageSteps({
  steps,
  live = false,
  onOpenDetails,
  onRetry,
}: {
  steps: TraceStepData[];
  live?: boolean;
  onOpenDetails: () => void;
  /** Sends the request again. Shows when a step failed. */
  onRetry?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const expandedState = useState<Record<string, boolean>>({});
  const operations = groupTraceSteps(steps).flatMap((step) => step.aggregatedOperations ?? []);
  if (operations.length === 0) return null;

  if (live) {
    return (
      <button
        type="button"
        onClick={onOpenDetails}
        className="flex w-fit max-w-full animate-in flex-col gap-2 rounded-bubble rounded-bl-lg bg-fill px-4.5 py-3 text-left"
      >
        <span aria-live="polite" className="contents">
          {operations.slice(-3).map((op) => {
            const running = op.status === "running";
            return (
              <span
                key={op.id}
                className={`trace-step-text flex min-w-0 items-center gap-2.5 text-sub leading-snug ${
                  running ? "font-bold text-ink" : "text-mute"
                }`}
              >
                {running ? (
                  <ToolCallIcon type={op.type} />
                ) : op.status === "failed" ? (
                  <X className="size-4 shrink-0 text-bad-ink" aria-label="Failed" />
                ) : (
                  <Check className="size-4 shrink-0" aria-hidden="true" />
                )}
                <span className="min-w-0 truncate">{describeStep(op).title}</span>
                {running ? (
                  <span aria-hidden="true" className="inline-flex shrink-0 gap-1">
                    {["[animation-delay:-0.3s]", "[animation-delay:-0.15s]", ""].map((delay) => (
                      <span key={delay} className={`size-1.75 rounded-full bg-accent motion-safe:animate-bounce ${delay}`} />
                    ))}
                  </span>
                ) : null}
              </span>
            );
          })}
        </span>
        <span className="sr-only">Open run details</span>
      </button>
    );
  }

  return (
    <>
      <StepsLine operations={operations} open={open} onToggle={() => setOpen(!open)} />
      {onRetry && operations.some((op) => op.status === "failed") ? (
        <Button kind="soft" size="xs" onClick={onRetry}>
          Try again
        </Button>
      ) : null}
      {open ? (
        // Last on the name line, so it takes its own row under the name and the actions.
        <div className="order-last my-1 w-full max-w-180 basis-full animate-in rounded-group border border-line bg-card p-3 text-ink">
          <StepList operations={operations} expandedState={expandedState} />
          <Button kind="soft" size="xs" onClick={onOpenDetails} className="mt-3">
            Run details
          </Button>
        </div>
      ) : null}
    </>
  );
}
