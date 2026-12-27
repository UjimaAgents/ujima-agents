import { memo, useEffect, useState } from "react";
import { Pause } from "lucide-react";
import { MemberFace } from "@/components/ui/agent-face";
import { Button } from "@/components/ui/button";
import { useFaceState } from "../hooks/use-face-state";
import { AnimatedCharacters, formatTokens } from "./chat/chat-token-count";
import { LiveScreens } from "./chat/live-screens";
import { MessageSteps } from "./chat/message-steps";
import { usedApp } from "./chat/step-words";
import type { TraceStepData } from "./chat/trace-types";
import { groupTraceSteps } from "../trace-grouping";

function useElapsed(startedAt?: string) {
  const [now, setNow] = useState(0);
  useEffect(() => {
    if (!startedAt) return;
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [startedAt]);
  const seconds = startedAt && now ? Math.max(0, Math.round((now - Date.parse(startedAt)) / 1000)) : 0;
  if (!seconds) return "";
  return seconds < 60 ? `${seconds} s` : `${Math.floor(seconds / 60)} min ${seconds % 60} s`;
}

/** What the agents do right now, in the place where their answer will show. */
export const TypingIndicator = memo(function TypingIndicator({
  label,
  typing,
  members,
  steps,
  organizationId,
  onOpenDetails,
  startedAt,
  tokenUsage,
  changeSummary,
  onOpenChanges,
  onPause,
}: {
  label: string;
  typing: { id: string; name: string; kind: string }[];
  members: { id: string; kind: string }[];
  /** Of the runs that work now. */
  steps: TraceStepData[];
  /** With it, the apps that the agents use show as live pictures. */
  organizationId?: string;
  onOpenDetails: () => void;
  startedAt?: string;
  tokenUsage?: { inputTokens: number; outputTokens: number };
  changeSummary?: { files: number; additions: number; deletions: number };
  onOpenChanges?: () => void;
  /** Stops the agent in an app. It asks before it goes on. */
  onPause?: (runId: string) => void;
}) {
  const faceState = useFaceState();
  const elapsed = useElapsed(startedAt);
  const hasChanges = !!changeSummary && changeSummary.files > 0;
  const operations = groupTraceSteps(steps).flatMap((step) => step.aggregatedOperations ?? []);
  const hasSteps = operations.length > 0;
  // Only while the app is what the agent works on now, and for one agent, since the line names one.
  const app = typing.length === 1 && operations.at(-1)?.type === "computer" ? usedApp(operations) : undefined;
  const runId = steps.findLast((step) => step.toolName === "computer")?.runId;
  // The name of the agent in each run that uses apps.
  const appRuns = new Map(steps.flatMap((step) => (step.toolName === "computer" && step.runId ? [[step.runId, step.actorName]] : [])));

  return (
    <div className="flex animate-in items-end gap-3.5 py-2">
      <div className="flex shrink-0 -space-x-2">
        {typing.slice(0, 3).map((member) => (
          <MemberFace key={member.id} member={member} members={members} state={faceState(member.id)} />
        ))}
      </div>
      <div className="flex min-w-0 flex-col items-start gap-1">
        <p className="ml-4.5 text-small text-faint">
          {app ? `${typing[0].name} uses ${app} now` : label}
          {elapsed ? `, ${elapsed}` : ""}
        </p>
        {hasSteps ? (
          <div className="flex max-w-full flex-wrap items-end gap-2">
            <MessageSteps live steps={steps} onOpenDetails={onOpenDetails} />
            {app && runId && onPause ? (
              <Button kind="soft" size="sm" onClick={() => onPause(runId)}>
                <Pause />
                Pause
              </Button>
            ) : null}
          </div>
        ) : (
          <div aria-hidden="true" className="flex h-12 items-center gap-1 rounded-bubble rounded-bl-lg bg-fill px-4.5">
            {["[animation-delay:-0.3s]", "[animation-delay:-0.15s]", ""].map((delay) => (
              <span key={delay} className={`size-1.75 rounded-full bg-accent motion-safe:animate-bounce ${delay}`} />
            ))}
          </div>
        )}
        {organizationId
          ? [...appRuns].map(([id, name]) => <LiveScreens key={id} runId={id} organizationId={organizationId} name={name} onPause={onPause} />)
          : null}
        {tokenUsage || hasChanges ? (
          <div className="ml-4.5 flex flex-wrap items-center gap-2 text-label text-mute tabular-nums" aria-live="polite">
            {hasChanges ? (
              <button
                type="button"
                onClick={onOpenChanges}
                className="inline-flex items-center gap-1.5 font-bold text-accent-ink hover:underline"
                aria-label={`Open changes: ${changeSummary.files} files, ${changeSummary.additions} additions, ${changeSummary.deletions} deletions`}
              >
                {changeSummary.files} {changeSummary.files === 1 ? "file" : "files"}
                <span className="text-good-ink">
                  <AnimatedCharacters text={`+${changeSummary.additions}`} />
                </span>
                <span className="text-bad-ink">
                  <AnimatedCharacters text={`-${changeSummary.deletions}`} />
                </span>
              </button>
            ) : null}
            {tokenUsage ? (
              <span>
                {formatTokens(tokenUsage.inputTokens)} tokens in, {formatTokens(tokenUsage.outputTokens)} out
              </span>
            ) : null}
          </div>
        ) : null}
      </div>
    </div>
  );
});
