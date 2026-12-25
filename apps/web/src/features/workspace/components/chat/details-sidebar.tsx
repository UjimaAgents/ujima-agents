import { memo } from "react";
import { TerminalPane } from "./terminal-pane";
import { BackgroundShellJobPane } from "./background-shell-job-pane";
import { FilesystemToolPane } from "./filesystem-tool-pane";
import { GrepToolPane } from "./grep-tool-pane";
import { WebSearchToolPane } from "./web-search-tool-pane";
import { SkillReadPane } from "./skill-read-pane";
import { UnifiedDiffView } from "./unified-diff-view";
import { AggregatedRunPanel, SemanticToolPane, TraceMarkdown } from "./aggregated-run-panel";
import { TRACE_ITEM_GAP, TraceConnector, TraceMarker, TraceRow } from "./trace-layout";
import { collectFileChanges } from "../../change-summary";
import type { AggregatedOperation, TraceStepData } from "./trace-types";

export type { TraceStepData } from "./trace-types";
export const TraceStep = memo(function TraceStep({
  step,
  isLast,
  autoOpen,
}: {
  step: TraceStepData;
  /** Hide the connector below the dot on the final row. */
  isLast?: boolean;
  autoOpen?: boolean;
}) {
  const {subject, remainder} = splitTraceTitle(step.title);
  const isUnifiedRun = Boolean(step.aggregatedOperations?.length);
  const markerType = isUnifiedRun
    ? step.aggregatedOperations?.[0]?.type ?? "tool"
    : getTraceOperationType(step);
  const body = step.aggregatedOperations && step.aggregatedOperations.length > 0 ? (
    <AggregatedRunPanel
      operations={step.aggregatedOperations}
      actorName={step.actorName}
      autoOpen={Boolean(autoOpen || (isLast && step.status === "running"))}
    />
  ) : step.terminal?.streamingJob ? (
    <BackgroundShellJobPane
      cwd={step.terminal.cwd}
      commandLine={step.terminal.commandLine}
      runId={step.terminal.streamingJob.runId}
      jobId={step.terminal.streamingJob.jobId}
      organizationId={step.terminal.streamingJob.organizationId}
    />
  ) : step.terminal ? (
    <TerminalPane
      cwd={step.terminal.cwd}
      commandLine={step.terminal.commandLine}
      output={step.terminal.output}
      outputPlaceholder={step.terminal.outputPlaceholder}
      outputTone={step.terminal.outputTone}
    />
  ) : step.filesystem ? (
    <FilesystemToolPane
      action={step.filesystem.action}
      resourcePath={step.filesystem.resourcePath}
      meta={step.filesystem.meta}
      body={step.filesystem.body}
      bodyTone={step.filesystem.bodyTone}
    />
  ) : step.grep ? (
    <GrepToolPane
      query={step.grep.query}
      path={step.grep.path}
      count={step.grep.count}
      limit={step.grep.limit}
      truncated={step.grep.truncated}
      matches={step.grep.matches}
    />
  ) : step.webSearch ? (
    <WebSearchToolPane
      query={step.webSearch.query}
      site={step.webSearch.site}
      status={step.webSearch.status}
      source={step.webSearch.source}
      results={step.webSearch.results}
    />
  ) : step.skillRead ? (
    <SkillReadPane
      skillName={step.skillRead.skillName}
      pluginName={step.skillRead.pluginName}
      output={step.skillRead.output}
      status={step.status}
    />
  ) : step.toolName?.startsWith("memory.") || step.toolName?.startsWith("channel.") || step.toolName === "message" || step.toolName === "message.react" ? (
    <SemanticToolPane
      op={{
        id: step.id,
        type: step.toolName.startsWith("memory.") ? "memory" : "message",
        additions: 0,
        deletions: 0,
        status: step.status,
        toolName: step.toolName,
        toolInput: step.toolInput,
        toolResult: step.toolResult,
        detail: step.detail,
      }}
    />
  ) : step.detail.trim() ? (
    <TraceMarkdown content={step.detail} tone="text-ink/75" />
  ) : null;

  return (
    <div
      className="relative"
      style={{ paddingBottom: isLast ? 0 : TRACE_ITEM_GAP }}
    >
      <TraceRow marker={<TraceMarker type={markerType} />}>
        {isUnifiedRun ? body : (
          <>
            <div className="flex min-h-5 items-baseline justify-between gap-3">
              <div className="min-w-0 flex flex-1 flex-wrap items-baseline gap-x-2 gap-y-0">
                <p className="min-w-0 text-small leading-5 trace-step-title">
                  <span className="font-semibold">{subject}</span>
                  {remainder ? <span className="font-normal">{remainder}</span> : null}
                </p>
              </div>
              <div className="flex shrink-0 items-baseline gap-2.5 whitespace-nowrap text-label tabular-nums leading-snug text-faint">
                <span>{step.time}</span>
                {step.duration && !["—", "0ms", "0s", "0"].includes(step.duration.trim()) && (
                  <span className="min-w-[4ch] text-end">{step.duration}</span>
                )}
              </div>
            </div>
            {step.reasoning ? (
              <details className="mt-2" open={step.status === "running"}>
                <summary className="cursor-pointer list-none text-label leading-snug text-faint">
                  Thinking
                </summary>
                <TraceMarkdown content={step.reasoning} tone="text-ink/60" />
              </details>
            ) : null}
            {body ? <div className="mt-2">{body}</div> : null}
            {step.subtext ? (
              <p className="mt-2 text-label leading-snug text-faint">{step.subtext}</p>
            ) : null}
          </>
        )}
      </TraceRow>
      {!isLast ? <TraceConnector /> : null}
    </div>
  );
});

function getTraceOperationType(step: TraceStepData): AggregatedOperation["type"] {
  if (step.filesystem) {
    return step.filesystem.action === "write" ? "edit" : "read";
  }
  if (step.grep || step.webSearch) return "search";
  if (step.terminal) return "shell";
  if (step.skillRead) return "skill";
  const toolName = step.toolName ?? "";
  if (toolName.startsWith("memory.")) return "memory";
  if (toolName.startsWith("goal.")) return "goal";
  if (toolName.startsWith("question.")) return "question";
  if (toolName.startsWith("self.procedure.")) return "procedure";
  if (toolName === "schedule") return "schedule";
  if (toolName === "agent.delegate") return "delegate";
  if (toolName === "message" || toolName === "message.react" || toolName.startsWith("channel.")) return "message";
  // What the agent wrote or thought has no tool. A run status line has no text.
  if (!toolName && step.detail.trim()) return "message";
  return "tool";
}

function splitTraceTitle(title: string): {subject: string; remainder: string} {
  const trimmed = title.trim();
  if (!trimmed) return {subject: "", remainder: ""};

  const separators = [
    " sent a message ",
    " sent a DM",
    " responded to ",
    " replied ",
    " called tool ",
    " used ",
    " updated ",
    " posted ",
    " created ",
    " ran ",
    " finished ",
    " wrote",
    " thought about it",
  ];

  for (const separator of separators) {
    const index = trimmed.indexOf(separator);
    if (index > 0) {
      return {
        subject: trimmed.slice(0, index),
        remainder: trimmed.slice(index),
      };
    }
  }

  const dotIndex = trimmed.indexOf(" · ");
  if (dotIndex > 0) {
    return {
      subject: trimmed.slice(0, dotIndex),
      remainder: trimmed.slice(dotIndex),
    };
  }

  const spaceIndex = trimmed.indexOf(" ");
  if (spaceIndex > 0) {
    return {
      subject: trimmed.slice(0, spaceIndex),
      remainder: trimmed.slice(spaceIndex),
    };
  }

  return {subject: trimmed, remainder: ""};
}

/* ── Changes tab (aggregated file diffs from a run) ────────────────── */
export function ChangesTab({ steps }: { steps: TraceStepData[] }) {
  const changes = collectFileChanges(steps);

  if (changes.length === 0) {
    return <p className="py-6 text-center text-sub text-mute">No file changes yet.</p>;
  }

  return (
    <div className="space-y-3">
      {changes.map((change) => (
        <div key={change.id} className="overflow-hidden rounded-field border border-line">
          <div className="flex items-center justify-between gap-3 bg-soft px-3 py-2">
            <span className="truncate font-mono text-label">{change.file}</span>
            <span className="flex shrink-0 gap-1.5 text-label font-bold tabular-nums">
              <span className="text-good-ink">+{change.additions}</span>
              <span className="text-bad-ink">-{change.deletions}</span>
            </span>
          </div>
          <div className="max-h-96 overflow-y-auto p-3 select-text">
            <UnifiedDiffView text={change.body} />
          </div>
        </div>
      ))}
    </div>
  );
}
