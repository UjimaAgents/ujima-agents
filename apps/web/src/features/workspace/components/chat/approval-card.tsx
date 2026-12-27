import { withSettingsLinks } from "@/features/settings/shared/settings-links";
import { memo, useState, type ReactNode } from "react";
import { AppWindow, ChevronDown, MousePointer2, Server } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Chip } from "@/components/ui/parts";
import { MarkdownInline } from "../markdown";
import { shellInvocationDisplayLine, type ComputerScope, type ParsedFilesystemScope } from "@ujima/shared/browser";
import { ComputerAccessDialog, hasComputerAccess } from "./computer-access-dialog";
import { ExpandableOutput } from "./expandable-output";
import { looksLikeUnifiedDiff, UnifiedDiffView } from "./unified-diff-view";
import {
  approvalOptionLabels,
  type ApprovalResolution,
  scopedLabelText,
} from "../../approval-scope-labels";

export interface ApprovalCardData {
  id: string;
  runId?: string;
  /** Conversation thread that produced this approval (when known). */
  threadId?: string;
  /** Member id of the agent that requested approval (stable id for filtering). */
  requestedByMemberId?: string;
  title: string;
  description: string;
  /** Human-readable shell line + cwd when applicable */
  commandPreview?: string;
  shellScope?: {
    cwd: string;
    command: string;
    args?: string[];
  };
  filesystemScope?: ParsedFilesystemScope;
  /**
   * Connector action request (mcp_connector_dispatch_plan.md §5.2). When
   * set, the card renders the §5.2 box (server + tool + args inline)
   * and relabels the `allow_family` button to "Allow for this run" so
   * the connector-tier semantics — run-wide grant for the same
   * (agent, server, tool) — read naturally.
   *
   * Mutually exclusive with shellScope / filesystemScope (a single
   * approval has exactly one display shape).
   */
  connectorScope?: {
    serverId: string;
    serverDisplayName: string;
    toolName: string;
    argsPreview: string;
  };
  /**
   * PR 11 — §17.5.6 attachment_request. When set, the card renders
   * the discovery-escalation variant: server info + agent's reason +
   * target (per-agent | channel). The action grant ("first call") is
   * deferred to the standard §5.2 card on the next invoke — PR 11
   * ships single-grant approve/reject only. The two-grant card
   * variant (attachment + first action together) lands in a
   * follow-up so PR 11's scope stays inside the ~250-line plan.
   * Mutually exclusive with connectorScope / shellScope /
   * filesystemScope.
   */
  /** An app on this Mac, or an important press in it. */
  computerScope?: ComputerScope & { organizationId: string; model?: string };
  attachmentRequestScope?: {
    serverId: string;
    /** Vendor display name (registry match) or opaque "Custom MCP (id)" label. */
    serverDisplayName: string;
    /** 'agent' = attach to the asking agent; 'channel' = attach to a channel. */
    target: "agent" | "channel";
    /** Member id (agent target) or channel id (channel target). */
    targetId: string;
    /** Human-readable label for the target — agent name or channel name. */
    targetDisplayName: string;
    /** The agent's own reasoning text, shown verbatim to the operator. */
    agentReason: string;
  };
  /**
   * A workflow run's approval gate. Renders a binary Approve/Reject variant
   * (workflow gates aren't permission grants — no allow-once/always/family) and
   * resolves via the workflow transition endpoint rather than /api/approvals.
   * Mutually exclusive with the other scopes.
   */
  workflowScope?: {
    workflowRunId: string;
    nodeId: string;
    workflowName: string;
    priorSummary?: string;
    priorOutputPath?: string;
  };
  /**
   * Marks a card as sourced from the workflow-approvals poll (a gate OR a
   * blocking tool approval) so the store buckets it separately from MCP
   * approvals. Present on both; only `workflowScope` (a gate) resolves via the
   * workflow transition — tool approvals resolve through the normal path.
   */
  workflowRunId?: string;
  status: "pending" | "approved" | "rejected";
  /** Display name for the requesting agent */
  requestedBy: string;
  createdAt?: string;
  approvalsNeeded: number;
  error?: string;
}

/** The card already shows the full request and its location. */
function ruleLabel(data: ApprovalCardData, grant: "allow_always" | "allow_family") {
  const exact = grant === "allow_always";
  if (data.shellScope) return exact ? "This command only" : <>All <code>{data.shellScope.command}</code> commands here</>;
  if (data.filesystemScope?.action === "read") return "Read this file";
  if (data.filesystemScope) return exact ? "This edit only" : "Any edit to this file";
  if (data.connectorScope) return "This tool with these arguments";
  if (data.computerScope) return `Use ${data.computerScope.name}`;
  return "This exact action";
}

const CODE_CLASS =
  "trace-step-text-sm w-full rounded-field border border-line bg-card px-4 py-3 text-left font-mono text-label break-words whitespace-pre-wrap";

/** A block of text or code on the gray card. Long ones fold. */
function CodeBox({ children, storageKey }: { children: ReactNode; storageKey: string }) {
  return (
    <ExpandableOutput storageKey={storageKey}>
      <pre className={CODE_CLASS}>{children}</pre>
    </ExpandableOutput>
  );
}

/** What the agent wants to do, in the shape of its scope. */
function ApprovalContent({ data }: { data: ApprovalCardData }) {
  const { workflowScope, shellScope, filesystemScope, connectorScope, attachmentRequestScope, computerScope } = data;
  const note = "text-small break-all text-mute";

  if (computerScope?.kind === "app") {
    return (
      <ul className="flex flex-col gap-1.5">
        {[
          { icon: AppWindow, text: "I see and use only this app." },
          { icon: MousePointer2, text: "You can go on working. Only a menu that I open takes your keyboard, for half a second." },
          { icon: Server, text: `What the window shows goes to ${computerScope.model ?? "the model that I use"}.` },
        ].map(({ icon: Icon, text }) => (
          <li key={text} className="flex gap-3">
            <Icon className="mt-1 size-4.5 shrink-0 text-mute" aria-hidden="true" />
            {text}
          </li>
        ))}
      </ul>
    );
  }
  if (computerScope) {
    return (
      <>
        {computerScope.shows?.length ? (
          <ul className="rounded-field border border-line bg-card px-4 py-3 break-words">
            {computerScope.shows.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        ) : null}
        <p className={note}>I ask you each time before something that I cannot take back.</p>
      </>
    );
  }

  if (workflowScope) {
    return (
      <>
        {workflowScope.priorSummary ? <p>{workflowScope.priorSummary}</p> : null}
        <p className={note}>
          Step {workflowScope.nodeId}
          {workflowScope.priorOutputPath ? `, output in ${workflowScope.priorOutputPath}` : ""}
        </p>
      </>
    );
  }
  if (shellScope) {
    const commandLine = shellInvocationDisplayLine(shellScope);
    return (
      <>
        <ExpandableOutput storageKey={`approval:${data.id}:shell`}>
          <button
            type="button"
            title="Click to copy command"
            onClick={() => void navigator.clipboard.writeText(commandLine)}
            className={CODE_CLASS}
          >
            {commandLine}
          </button>
        </ExpandableOutput>
        <p className={note}>In {shellScope.cwd}</p>
      </>
    );
  }
  if (filesystemScope) {
    const { action, resourcePath, patch, content } = filesystemScope;
    const body = action === "write" ? (patch ?? content)?.trimEnd() : undefined;
    const key = `approval:${data.id}:fs`;
    return (
      <>
        {body ? (
          looksLikeUnifiedDiff(body) ? (
            <ExpandableOutput storageKey={key}>
              <UnifiedDiffView text={body} />
            </ExpandableOutput>
          ) : (
            <CodeBox storageKey={key}>{body}</CodeBox>
          )
        ) : null}
        <p className={note}>{resourcePath}</p>
      </>
    );
  }
  if (connectorScope) {
    return <CodeBox storageKey={`approval:${data.id}:args`}>{connectorScope.argsPreview || "No details"}</CodeBox>;
  }
  if (attachmentRequestScope) {
    return <p className="rounded-field bg-card px-4 py-3">{attachmentRequestScope.agentReason}</p>;
  }
  return data.commandPreview ? <CodeBox storageKey={`approval:${data.id}:command`}>{data.commandPreview}</CodeBox> : null;
}

export const ApprovalCard = memo(function ApprovalCard({
  data,
  resolving,
  onResolve,
}: {
  data: ApprovalCardData;
  resolving?: boolean;
  onResolve?: (approvalId: string, resolution: "allow_once" | "allow_always" | "allow_family" | "reject") => void;
}) {
  const [confirmingGrant, setConfirmingGrant] = useState<"allow_always" | "allow_family" | null>(null);
  const [needsAccess, setNeedsAccess] = useState<ApprovalResolution | null>(null);
  const computer = data.computerScope;
  const resolve = async (resolution: ApprovalResolution) => {
    if (computer?.kind === "app" && resolution !== "reject" && !(await hasComputerAccess(computer.organizationId))) {
      setNeedsAccess(resolution);
      return;
    }
    onResolve?.(data.id, resolution);
  };
  const canRemember = !data.workflowScope && !data.attachmentRequestScope && computer?.kind !== "press";
  const optionLabels = approvalOptionLabels(data);
  const showDescription = data.description && !data.shellScope && !data.filesystemScope && !data.commandPreview;
  const grants = data.shellScope || data.filesystemScope?.action === "write"
    ? (["allow_always", "allow_family"] as const)
    : (["allow_always"] as const);

  return (
    <div className="flex animate-in flex-col gap-3 rounded-bubble rounded-bl-lg bg-fill px-5 pt-3.5 pb-4 text-ink">
      <p className="text-section break-words">
        <span className="chat-text">
          {data.workflowScope ? `Can the workflow ${data.workflowScope.workflowName} go on?` : data.title}
        </span>
      </p>
      {data.approvalsNeeded > 1 ? <p className="text-small text-mute">{data.approvalsNeeded} approvals needed</p> : null}
      {showDescription ? <MarkdownInline content={data.description} className="block" /> : null}
      <ApprovalContent data={data} />
      {data.error ? <p className="text-small font-semibold text-bad-ink">{withSettingsLinks(data.error)}</p> : null}

      {data.status !== "pending" ? (
        <div>
          <Chip tone={data.status === "approved" ? "good" : "bad"}>
            {data.status === "approved" ? "Approved" : "Rejected"}
          </Chip>
        </div>
      ) : confirmingGrant ? (
        <fieldset className="min-w-0 space-y-2" disabled={resolving}>
          <legend className="pb-2 font-semibold">Always allow for everyone?</legend>
          {grants.length === 1 ? (
            <p className="text-small">{ruleLabel(data, "allow_always")}</p>
          ) : grants.map((grant) => (
            <label
              key={grant}
              className="flex cursor-pointer items-start gap-2.5 py-1 text-small"
            >
              <input
                type="radio"
                className="mt-1 shrink-0 accent-accent"
                name={`rule-${data.id}`}
                aria-label={scopedLabelText(optionLabels[grant])}
                checked={confirmingGrant === grant}
                onChange={() => setConfirmingGrant(grant)}
              />
              <span className="min-w-0 [overflow-wrap:anywhere]">
                {ruleLabel(data, grant)}
              </span>
            </label>
          ))}
          {computer && <p className="text-small text-mute">Important actions still need approval.</p>}
          <div className="flex flex-wrap gap-2 pt-1">
            <Button size="sm" busy={resolving} onClick={() => void resolve(confirmingGrant)}>Save and allow</Button>
            <Button size="sm" kind="card" onClick={() => setConfirmingGrant(null)}>Cancel</Button>
          </div>
        </fieldset>
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" disabled={resolving} onClick={() => void resolve("allow_once")}>
            {data.workflowScope || data.attachmentRequestScope ? "Approve" : optionLabels.allow_once.before}
          </Button>
          {data.connectorScope ? (
            <Button size="sm" kind="card" disabled={resolving} onClick={() => void resolve("allow_family")}>
              Allow for this run
            </Button>
          ) : null}
          <Button size="sm" kind="card" disabled={resolving} onClick={() => void resolve("reject")}>
            {optionLabels.reject.before}
          </Button>
          {canRemember ? (
            <Button size="sm" kind="ghost" disabled={resolving} onClick={() => setConfirmingGrant("allow_always")}>
              Always allow
              <ChevronDown aria-hidden="true" />
            </Button>
          ) : null}
        </div>
      )}
      {computer && needsAccess ? (
        <ComputerAccessDialog
          organizationId={computer.organizationId}
          agent={{ id: data.requestedByMemberId, name: data.requestedBy }}
          onClose={() => setNeedsAccess(null)}
          onGranted={() => {
            setNeedsAccess(null);
            onResolve?.(data.id, needsAccess);
          }}
        />
      ) : null}
    </div>
  );
});
