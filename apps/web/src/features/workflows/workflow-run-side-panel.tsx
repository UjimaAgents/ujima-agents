"use client";

import { useState, type ReactNode } from "react";
import { FileText, RotateCw, Square } from "lucide-react";
import { latestNodeRuns, normalizeWorkflowGraph, type WorkflowNode, type WorkflowTransitionAction } from "@ujima/shared";
import { Button } from "@/components/ui/button";
import { Notice } from "@/components/ui/notice";
import { formatTimestamp } from "@/features/workspace/lib/format-timestamp";
import { formatDuration, isStep, StepFace, stepTitle } from "./nodes";
import { stackNodes } from "./graph-flow";
import type { useWorkflowRun } from "./use-workflow-run";
import {
  getWorkflowRunArtifact,
  resolveBlockingApproval,
  type WorkflowBlockingApproval,
  type WorkflowNodeRunView,
  type WorkflowRunArtifact,
  type WorkflowRunDetail,
  type WorkflowRunMessage,
  type WorkflowToolStep,
} from "./use-workflows";

/** The steps of a run in the order they are drawn, without skills and tools. */
function orderedSteps(detail: WorkflowRunDetail): WorkflowNode[] {
  const graph = normalizeWorkflowGraph(JSON.parse(detail.run.graphSnapshot));
  return stackNodes(graph.nodes, graph.edges).filter(isStep);
}

/** The number of the step a failed run stopped at. */
export function failedStepNumber(detail: WorkflowRunDetail): number {
  const latest = latestNodeRuns(detail.nodeRuns);
  return orderedSteps(detail).findIndex((node) => latest.get(node.id)?.status === "failed") + 1;
}

/** Buttons for the run as a whole. Approve and reject sit on the approval card. */
export function WorkflowRunControls({
  status,
  busy,
  onAct,
}: {
  status: WorkflowRunDetail["run"]["status"];
  busy: boolean;
  onAct: (action: WorkflowTransitionAction) => void;
}) {
  if (status === "completed" || status === "failed") return null;
  return (
    <>
      <Button kind={status === "paused" ? "ghost" : "soft"} className="max-md:px-3.5" disabled={busy} onClick={() => onAct("abort")}>
        {status === "paused" ? null : <Square aria-hidden="true" />}
        Stop run
      </Button>
      {status === "paused" ? (
        <>
          <Button kind="soft" className="max-md:px-3.5" disabled={busy} onClick={() => onAct("skip")}>
            Skip step
          </Button>
          <Button className="max-md:px-3.5" disabled={busy} onClick={() => onAct("retry")}>
            <RotateCw aria-hidden="true" />
            Retry step
          </Button>
        </>
      ) : null}
    </>
  );
}

function AskCard({ who, question, body, children }: { who: ReactNode; question: string; body?: ReactNode; children: ReactNode }) {
  return (
    <section aria-label="Approval" className="rounded-bubble bg-fill p-5 max-md:order-1">
      <div className="flex items-center gap-3 text-sub">{who}</div>
      <h3 className="mt-3 text-section break-words">{question}</h3>
      {body ? <div className="mt-2 break-words">{body}</div> : null}
      <div className="mt-4 flex flex-wrap gap-2 [&>button]:max-md:flex-1">{children}</div>
    </section>
  );
}

function toolQuestion(approval: WorkflowBlockingApproval): string {
  const base = approval.resourcePath.split("/").filter(Boolean).pop() ?? approval.resourcePath;
  if (approval.resourceType === "file") return `Can I ${approval.action} ${base}?`;
  if (approval.resourceType === "mcp") return `Can I use ${approval.resourcePath.split(":").pop()}?`;
  if (approval.resourceType === "shell") return "Can I run a command?";
  return `Can I ${approval.action} ${base}?`;
}

/** File and tool requests of an agent that hold up its step. */
function BlockingApprovals({ detail, onReload }: { detail: WorkflowRunDetail; onReload: () => void }) {
  const [resolving, setResolving] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const graph = orderedSteps(detail);

  async function resolve(id: string, resolution: "allow_once" | "reject") {
    setResolving(`${id}:${resolution}`);
    setError(null);
    try {
      await resolveBlockingApproval(id, detail.run.organizationId, resolution);
      setTimeout(onReload, 200);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to resolve approval.");
    } finally {
      setResolving(null);
    }
  }

  return detail.blockingApprovals.map((approval) => {
    const node = graph.find((item) => item.id === approval.nodeId);
    const busy = resolving?.startsWith(`${approval.id}:`) ?? false;
    return (
      <AskCard
        key={approval.id}
        who={
          <>
            {node ? <StepFace node={node} size={38} state="waiting" /> : null}
            <strong>{approval.agentName ?? approval.nodeId}</strong>
          </>
        }
        question={toolQuestion(approval)}
        body={<p className="font-mono text-label text-mute">{approval.resourcePath}</p>}
      >
        {error ? <Notice kind="bad" title={error} className="w-full" /> : null}
        <Button busy={resolving === `${approval.id}:allow_once`} disabled={busy} onClick={() => void resolve(approval.id, "allow_once")}>
          Allow once
        </Button>
        <Button kind="card" busy={resolving === `${approval.id}:reject`} disabled={busy} onClick={() => void resolve(approval.id, "reject")}>
          Reject
        </Button>
      </AskCard>
    );
  });
}

/** The approval step a run waits at. */
function GateCard({ detail, busy, onAct }: { detail: WorkflowRunDetail; busy: boolean; onAct: (action: WorkflowTransitionAction) => void }) {
  const gate = [...latestNodeRuns(detail.nodeRuns).values()].find((nr) => nr.status === "awaiting_approval");
  const node = orderedSteps(detail).find((item) => item.id === gate?.nodeId);
  const before = [...detail.nodeRuns].reverse().find((nr) => nr.kind === "agent" && nr.status === "completed");
  const asked = node?.kind === "approval" ? node.config.prompt?.replaceAll("{{input}}", detail.run.input ?? "") : undefined;
  return (
    <AskCard
      who={
        <>
          {node ? <StepFace node={node} size={38} state="waiting" /> : null}
          <strong>{node ? stepTitle(node) : "Approval"}</strong>
          {gate?.startedAt ? <span className="text-mute">{formatTimestamp(gate.startedAt)}</span> : null}
        </>
      }
      question={asked || "Can the run go on?"}
      body={before?.summary}
    >
      <Button disabled={busy} onClick={() => onAct("approve")}>
        Approve
      </Button>
      <Button kind="card" disabled={busy} onClick={() => onAct("reject")}>
        Reject
      </Button>
    </AskCard>
  );
}

/** What an agent said during the run. Long instructions fold away. */
function Message({ message }: { message: WorkflowRunMessage }) {
  const [expanded, setExpanded] = useState(false);
  const long = message.content.length > 220;
  return (
    <li className="rounded-field bg-fill px-3.5 py-2.5 text-small">
      <strong>{message.senderKind === "agent" ? message.senderName : "Instructions"}</strong>{" "}
      <span className="text-mute">{formatTimestamp(message.createdAt)}</span>
      <p className="mt-1 break-words whitespace-pre-wrap">
        {expanded || !long ? message.content : `${message.content.slice(0, 220)}…`}
      </p>
      {long ? (
        <Button kind="ghost" size="xs" className="-ml-3" aria-expanded={expanded} onClick={() => setExpanded((v) => !v)}>
          {expanded ? "Show less" : "Show more"}
        </Button>
      ) : null}
    </li>
  );
}

/** The tools an agent used, one entry per tool with a count. */
function toolUses(steps: WorkflowToolStep[]) {
  const uses = new Map<string, { label: string; count: number; error: boolean; sample?: string }>();
  for (const step of steps) {
    // Connector tools carry "server:tool" in the path.
    const label = step.tool === "mcp" ? (step.resourcePath?.split(":").pop() ?? step.tool) : step.tool;
    const use = uses.get(label) ?? { label, count: 0, error: false };
    use.count += 1;
    use.error ||= step.status === "error";
    if (/write|view|read|edit/.test(step.action)) use.sample ||= step.resourcePath?.split("/").filter(Boolean).pop();
    uses.set(label, use);
  }
  return [...uses.values()];
}

function FileRow({ runId, path }: { runId: string; path: string }) {
  const [open, setOpen] = useState(false);
  const [artifact, setArtifact] = useState<WorkflowRunArtifact | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function toggle() {
    setOpen(!open);
    if (open) return;
    setArtifact(null);
    setError(null);
    try {
      setArtifact(await getWorkflowRunArtifact(runId, path));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to load file.");
    }
  }

  return (
    <div className="mt-2 rounded-field border border-line">
      <div className="flex items-center gap-2 py-1 pr-1.5 pl-3.5">
        <FileText className="size-4 shrink-0 text-mute" aria-hidden="true" />
        <span className="min-w-0 flex-1 truncate font-mono text-label" title={path}>
          {path}
        </span>
        <Button kind="ghost" size="xs" aria-expanded={open} onClick={() => void toggle()}>
          {open ? "Hide" : "Open"}
        </Button>
      </div>
      {open ? (
        <div className="border-t border-line p-3">
          {error ? (
            <Notice kind="bad" title={error} />
          ) : artifact ? (
            <>
              <pre className="max-h-72 overflow-auto font-mono text-label break-words whitespace-pre-wrap">{artifact.content}</pre>
              {artifact.truncated ? (
                <p className="mt-1.5 text-label text-mute">Only the start is shown. The file has {(artifact.sizeBytes / 1024).toFixed(0)} KB.</p>
              ) : null}
            </>
          ) : (
            <p role="status" className="text-small text-mute">
              Loading…
            </p>
          )}
        </div>
      ) : null}
    </div>
  );
}

const STEP_WORDS: Record<WorkflowNodeRunView["status"], string> = {
  pending: "Not started",
  running: "Working now",
  awaiting_approval: "Waits for you",
  completed: "Finished",
  failed: "Failed",
  skipped: "Skipped",
};

/** Everything about a run besides its graph: what it asks, what went wrong, what happened. */
export function WorkflowRunDetails({
  detail,
  busy,
  act,
  reload,
}: Pick<ReturnType<typeof useWorkflowRun>, "busy" | "act" | "reload"> & { detail: WorkflowRunDetail }) {
  const { run } = detail;
  const steps = orderedSteps(detail);
  const latest = latestNodeRuns(detail.nodeRuns);
  const history = detail.nodeRuns
    .filter((nr) => latest.get(nr.nodeId) === nr)
    .sort((a, b) => (a.startedAt ?? "").localeCompare(b.startedAt ?? ""));
  const failed = run.status === "paused" || run.status === "failed" ? history.find((nr) => nr.status === "failed") : undefined;
  const failedNode = steps.find((node) => node.id === failed?.nodeId);
  const rejected = failed?.failureReason?.startsWith("rejected");
  const reason = failed?.failureDetail ?? failed?.failureReason?.replace(/^rejected: ?/, "").replaceAll("_", " ");

  return (
    <>
      {run.status === "awaiting_approval" && history.some((nr) => nr.status === "awaiting_approval") ? (
        <GateCard detail={detail} busy={busy} onAct={(action) => void act(action)} />
      ) : null}
      <BlockingApprovals detail={detail} onReload={() => void reload()} />
      {failed ? (
        <Notice
          kind="bad"
          className="max-md:order-1"
          leading={failedNode ? <StepFace node={failedNode} /> : undefined}
          title={
            rejected
              ? `Step ${failedStepNumber(detail)} was rejected`
              : `${failed.agentName ?? (failedNode ? stepTitle(failedNode) : "A step")} could not finish step ${failedStepNumber(detail)}`
          }
          body={reason}
        />
      ) : null}
      <section className="max-md:order-3">
        <h2 className="mb-2.5 text-section">Timeline</h2>
        {history.length === 0 ? <p className="text-mute">No steps yet.</p> : null}
        <ol className="flex flex-col gap-4">
          {history.map((nr) => {
            const node = steps.find((item) => item.id === nr.nodeId);
            return (
              <li key={nr.id} className="flex gap-3">
                {node ? <StepFace node={node} size={36} /> : null}
                <div className="min-w-0 flex-1">
                  <div className="flex items-baseline gap-2">
                    <strong className="min-w-0 flex-1 truncate">{node ? stepTitle(node) : nr.nodeId}</strong>
                    <span className="shrink-0 text-small text-mute">
                      {formatDuration(nr.startedAt, nr.completedAt) || (nr.startedAt ? formatTimestamp(nr.startedAt) : "")}
                    </span>
                  </div>
                  <p className="text-sub break-words text-mute">{(nr.status !== "skipped" && nr.summary) || STEP_WORDS[nr.status]}</p>
                  {nr.toolSteps.length > 0 ? (
                    <ul className="mt-1.5 flex flex-wrap gap-1.5">
                      {toolUses(nr.toolSteps).map((use) => (
                        <li
                          key={use.label}
                          title={use.sample}
                          className={`rounded-full px-2.5 py-0.5 font-mono text-label break-all ${use.error ? "bg-bad text-bad-ink" : "bg-fill text-mute"}`}
                        >
                          {[use.label, use.sample, use.count > 1 ? `×${use.count}` : ""].filter(Boolean).join(" ")}
                        </li>
                      ))}
                    </ul>
                  ) : null}
                  {nr.outputPath ? <FileRow runId={run.id} path={nr.outputPath} /> : null}
                </div>
              </li>
            );
          })}
        </ol>
        {detail.messages.length > 0 ? (
          <details className="mt-4">
            <summary className="cursor-pointer font-bold">Agent messages</summary>
            <ul className="mt-2 flex flex-col gap-2">
              {detail.messages.map((message) => (
                <Message key={message.id} message={message} />
              ))}
            </ul>
          </details>
        ) : null}
      </section>
    </>
  );
}
