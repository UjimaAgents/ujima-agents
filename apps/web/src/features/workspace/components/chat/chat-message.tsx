import { memo, useCallback, useEffect, useRef, useState, forwardRef, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent, type ReactNode, type UIEventHandler } from "react";
import Link from "next/link";
import {
  Check,
  CheckCircle2,
  ChevronDown,
  Copy,
  CornerDownRight,
  Download,
  ListTodo,
  Loader2,
  Maximize2,
  Pencil,
  Play,
  Reply,
  XCircle,
} from "lucide-react";
import {
  CONVERSATION_ARCHIVE_MARKER,
  CONVERSATION_ROLLING_SUMMARY_MARKERS,
  SELF_NOTE_SUMMARY_MARKER,
  hasAnyMessageMarker,
  type AttachmentCategory,
  type CallRecord,
  type MessageReaction,
  type MessageTakenBy as TakenBy,
} from "@ujima/shared/browser";
import type { BootstrapResponse } from "@ujima/api-schema";
import { CallCard } from "@/features/calls/call-card";
import { MessageActions } from "../message-actions";
import { Markdown, MarkdownInline, normalizeCompactionSummaryMarkdown } from "../markdown";
import { clockTime } from "../../lib/format-timestamp";
import { AttachmentGrid } from "./attachment-grid";
import { MessageReactions } from "./message-reactions";
import { RoutingProblem } from "./routing-problem";
import { TerminalPane } from "./terminal-pane";
import { FilesystemToolPane } from "./filesystem-tool-pane";
import { TokenCount } from "./chat-token-count";
import { AgentFace, PersonFace } from "@/components/ui/agent-face";
import { Button, IconButton } from "@/components/ui/button";
import { Modal } from "@/components/ui/modal";
import { Chip, Segmented } from "@/components/ui/parts";
import { UnifiedDiffView } from "./unified-diff-view";
import { MessageCardsView, TaskNudgeCardView, type TaskNudgeData } from "./goal-task-cards";
import {
  getArtifactFileCard,
  getMessageCards,
  isBoilerplateStepContent,
  type ArtifactFileView,
} from "./message-cards";

export { getArtifactFileCard } from "./message-cards";

const SUMMARY_MARKERS = [CONVERSATION_ARCHIVE_MARKER, ...CONVERSATION_ROLLING_SUMMARY_MARKERS, SELF_NOTE_SUMMARY_MARKER];
const SUMMARY_GUIDANCE = new Set([
  "> README-style compact summary -- your durable context from earlier in the conversation.",
  "> Treat these notes as your own continuity. Details that don't carry forward are safe to forget.",
]);

export interface ChatMessageData {
  id: string;
  clientMessageId?: string;
  senderId?: string;
  parentMessageId?: string;
  role: string;
  name: string;
  time: string;
  content: string;
  kind?: "human" | "agent" | "system";
  createdAt?: string;
  threadId?: string;
  channelId?: string;
  streamRunId?: string;
  pinned?: boolean;
  mentionNames?: string[];
  attachments?: {
    id: string;
    filename: string;
    mimeType: string;
    category: AttachmentCategory;
    sizeBytes: number;
  }[];
  toolCalls?: {
    toolCallId: string;
    toolName: string;
    args: Record<string, unknown>;
    result?: unknown;
    isError?: boolean;
  }[];
  replyPreview?: {
    name: string;
    content: string;
  };
  detail?: string;
  /**
   * Present on the in-channel pointer posted when a delegation runs as a
   * channel-scoped thread. Rendered as a compact, clickable row that opens
   * the delegation thread.
   */
  delegateMarker?: {
    delegationThreadId: string;
    kind: "start" | "done";
    agentName?: string;
  };
  /**
   * Present on the in-channel card posted when a workflow run starts or
   * finishes. Rendered as a compact, clickable row that opens the run view.
   */
  workflowRunMarker?: {
    workflowRunId: string;
    workflowName: string;
    phase: "started" | "completed" | "failed";
  };
  tag?: { label: string; variant: "planning" | "analysis" | "completed" | "default" };
  status?: "success" | "warning";
  pending?: boolean;
  inputTokens?: number;
  outputTokens?: number;
  /**
   * Trace-only reasoning record for a turn without a reply — empty
   * `content`. Kept in the store for the reasoning trace but filtered out
   * of the rendered timeline so it doesn't show as a blank bubble.
   */
  traceOnly?: boolean;
  reactions?: MessageReaction[];
  takenBy?: TakenBy;
  /** A call that is over. */
  call?: CallRecord;
  taskNudge?: TaskNudgeData;
}

const DRAG_THRESHOLD = 30;

/**
 * The face at the bottom left of a bubble, with the name line above it. On a phone the face stands on the
 * name line, so the bubble gets the whole width.
 */
export function BubbleRow({ face, header, children }: { face: ReactNode; header: ReactNode; children: ReactNode }) {
  return (
    <div className="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-2.5 gap-y-1 sm:items-end sm:gap-x-3.5">
      <div className="col-start-2 row-start-1 flex min-w-0 flex-wrap items-center gap-x-2 text-small text-faint sm:pl-4.5">
        {header}
      </div>
      <div className="col-start-1 row-start-1 self-start sm:row-start-2 sm:self-auto">{face}</div>
      <div className="col-span-2 min-w-0 sm:col-span-1 sm:col-start-2">{children}</div>
    </div>
  );
}

const MARKER_CLASS =
  "flex w-full flex-wrap items-center justify-center gap-x-2 rounded-full px-3 py-1.5 text-center text-small text-mute hover:bg-fill [&_svg]:size-4";
/** Shows on hover and when a key user reaches it. */
const ON_HOVER =
  "pointer-events-none opacity-0 group-hover:pointer-events-auto group-hover:opacity-100 focus-within:pointer-events-auto focus-within:opacity-100";

export const ChatMessage = memo(function ChatMessage({
  message,
  colorIndex = 0,
  steps,
  onReply,
  onEdit,
  organizationId,
  members = [],
  selfId,
  onOpenTasksTab,
  onNavigateChannel,
  onOpenWorkflowRun,
}: {
  message: ChatMessageData;
  colorIndex?: number;
  /** The folded line of what the agent did, next to its name. */
  steps?: ReactNode;
  onReply?: (message: ChatMessageData) => void;
  /** Puts your own message back in the box, to change it and send it again. */
  onEdit?: (message: ChatMessageData) => void;
  organizationId?: string;
  members?: BootstrapResponse["members"];
  selfId?: string;
  onOpenTasksTab?: () => void;
  onNavigateChannel?: (channelId: string, fallbackName?: string) => void;
  onOpenWorkflowRun?: (runId: string) => void;
}) {
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const [copied, setCopied] = useState(false);
  const copiedTimer = useRef<number | null>(null);
  const dragStart = useRef<{ x: number; y: number } | null>(null);
  const dragged = useRef(false);

  useEffect(
    () => () => {
      if (copiedTimer.current !== null) window.clearTimeout(copiedTimer.current);
    },
    [],
  );

  const handleCopy = useCallback(() => {
    navigator.clipboard.writeText(message.content).catch(() => undefined);
    setCopied(true);
    if (copiedTimer.current !== null) window.clearTimeout(copiedTimer.current);
    copiedTimer.current = window.setTimeout(() => setCopied(false), 1500);
  }, [message.content]);

  const handleContextMenu = useCallback((event: MouseEvent) => {
    event.preventDefault();
    event.stopPropagation();
    setMenu({ x: event.clientX, y: event.clientY });
  }, []);

  const handleMouseDown = useCallback((event: MouseEvent) => {
    dragStart.current = { x: event.clientX, y: event.clientY };
    dragged.current = false;
  }, []);

  const handleMouseMove = useCallback(
    (event: MouseEvent) => {
      if (!dragStart.current || !onReply) return;
      const dx = event.clientX - dragStart.current.x;
      if (dx > DRAG_THRESHOLD && !dragged.current) {
        dragged.current = true;
        onReply(message);
        dragStart.current = null;
      }
    },
    [message, onReply],
  );

  const handleMouseUp = useCallback(() => {
    dragStart.current = null;
  }, []);

  const handleRowKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLDivElement>) => {
      if (event.target !== event.currentTarget) return;
      if (
        (event.key === "r" || event.key === "R") &&
        onReply &&
        !event.metaKey &&
        !event.ctrlKey &&
        !event.altKey
      ) {
        event.preventDefault();
        onReply(message);
      }
    },
    [message, onReply],
  );

  useEffect(() => {
    if (!menu) return;
    const closeMenu = () => setMenu(null);
    window.addEventListener("scroll", closeMenu, true);
    window.addEventListener("resize", closeMenu);
    return () => {
      window.removeEventListener("scroll", closeMenu, true);
      window.removeEventListener("resize", closeMenu);
    };
  }, [menu]);

  const systemLabel = message.kind === "system" ? getSystemMessageLabel(message.content) : null;
  const systemBodyMarkdown =
    message.kind === "system" ? systemMessageBodyMarkdown(message.content) : null;
  const approvalShellTerminal =
    message.kind === "system" && systemLabel?.includes("Shell") && systemBodyMarkdown
      ? parseRelayShellBody(systemBodyMarkdown)
      : null;
  const approvalFsTerminal =
    message.kind === "system" && systemLabel?.includes("Filesystem") && systemBodyMarkdown
      ? parseRelayFilesystemBody(systemBodyMarkdown, systemLabel)
      : null;
  const artifactFile = getArtifactFileCard(message.toolCalls);
  const inlineCards = getMessageCards(message.toolCalls).filter(
    (card) =>
      card.kind !== "artifact.file" &&
      card.kind !== "approval" &&
      card.kind !== "tool.call" &&
      card.kind !== "task.promotion-confirm",
  );
  const duplicateMovedNudge =
    message.taskNudge?.reason === "moved" &&
    inlineCards.some(
      (card) =>
        card.kind === "goal.task.updated" &&
        card.taskId === message.taskNudge?.taskId,
    );
  const hasTaskEventContent =
    Boolean(message.taskNudge) || inlineCards.some((card) => card.kind === "goal.task.updated");
  const showBody =
    message.content.trim().length > 0 &&
    !(artifactFile && isInternalMarkerContent(message.content)) &&
    !message.taskNudge &&
    !(
      inlineCards.length > 0 &&
      (isBoilerplateStepContent(message.content) || message.kind === "system")
    );

  if (message.delegateMarker) {
    const marker = message.delegateMarker;
    return (
      <button
        type="button"
        onClick={() => onNavigateChannel?.(marker.delegationThreadId, marker.agentName)}
        className={MARKER_CLASS}
      >
        <CornerDownRight aria-hidden="true" />
        <span className="min-w-0 truncate">{message.content}</span>
        <span className="font-bold text-accent-ink">Open thread</span>
      </button>
    );
  }

  if (message.workflowRunMarker) {
    const { workflowRunId, workflowName, phase } = message.workflowRunMarker;
    const Icon = phase === "completed" ? CheckCircle2 : phase === "failed" ? XCircle : Play;
    const inner = (
      <>
        <Icon aria-hidden="true" />
        <span className={`min-w-0 break-words ${phase === "failed" ? "text-bad-ink" : ""}`}>
          {workflowName} {phase === "completed" ? "finished" : phase}.
        </span>
        <span className="font-bold text-accent-ink">Open run</span>
      </>
    );
    // Prefer the in-channel drawer; fall back to the full-page route.
    return onOpenWorkflowRun ? (
      <button type="button" onClick={() => onOpenWorkflowRun(workflowRunId)} className={MARKER_CLASS}>
        {inner}
      </button>
    ) : (
      <Link href={`/workflows/runs/${workflowRunId}`} className={MARKER_CLASS}>
        {inner}
      </Link>
    );
  }

  const time = message.createdAt ? clockTime(message.createdAt) : message.time;
  const tools = (
    <span className={`-my-1.5 flex items-center ${ON_HOVER}`}>
      {onReply ? (
        <IconButton size="sm" label="Reply" onClick={() => onReply(message)}>
          <Reply />
        </IconButton>
      ) : null}
      {onEdit && message.kind === "human" && message.senderId === selfId ? (
        <IconButton size="sm" label="Edit and send again" onClick={() => onEdit(message)}>
          <Pencil />
        </IconButton>
      ) : null}
      <IconButton size="sm" label={copied ? "Copied" : "Copy text"} onClick={handleCopy}>
        {copied ? <Check className="text-good-ink" /> : <Copy />}
      </IconButton>
    </span>
  );
  const tag = message.tag ? (
    <Chip tone={message.tag.variant === "completed" ? "good" : "neutral"}>{message.tag.label}</Chip>
  ) : null;
  const hasCards = Boolean(artifactFile || inlineCards.length > 0 || (message.taskNudge && !duplicateMovedNudge));
  const cards = hasCards ? (
    <div className="flex flex-col gap-2">
      {artifactFile ? <ArtifactFilePreview artifact={artifactFile} /> : null}
      {inlineCards.length > 0 ? (
        <MessageCardsView
          cards={inlineCards}
          members={members}
          onOpenTasksTab={onOpenTasksTab}
          onNavigateChannel={onNavigateChannel}
        />
      ) : null}
      {message.taskNudge && !duplicateMovedNudge ? (
        <TaskNudgeCardView nudge={message.taskNudge} onOpenTasksTab={onOpenTasksTab} />
      ) : null}
    </div>
  ) : null;
  const reply = message.replyPreview ? (
    <div className="border-l-2 border-current/30 pl-3 text-small">
      <p className="truncate font-bold">Replying to {message.replyPreview.name}</p>
      <MarkdownInline content={message.replyPreview.content} className="block truncate opacity-80" />
    </div>
  ) : null;
  const attachments = message.attachments?.length ? (
    <AttachmentGrid attachments={message.attachments} organizationId={organizationId ?? ""} alignEnd={message.kind === "human"} />
  ) : null;
  const reactions = message.reactions?.length ? <MessageReactions reactions={message.reactions} members={members} /> : null;
  const routingProblem = message.takenBy?.problem ? <RoutingProblem problem={message.takenBy.problem} /> : null;
  const tokens =
    message.kind === "agent" && (message.inputTokens ?? 0) + (message.outputTokens ?? 0) > 0 ? (
      <p className="mt-1 flex items-center gap-1 text-label text-faint sm:pl-4.5">
        <TokenCount value={message.inputTokens ?? 0} /> tokens in,
        <TokenCount value={message.outputTokens ?? 0} /> out
      </p>
    ) : null;

  let content: ReactNode;
  if (message.call) {
    content = <CallCard call={message.call} called={message.content.replace("Call with ", "")} selfId={selfId} />;
  } else if (message.kind === "system") {
    const body = approvalShellTerminal ? (
      <TerminalPane
        cwd={approvalShellTerminal.cwd}
        commandLine={approvalShellTerminal.commandLine}
        storageKey={`msg:${message.id}:shell`}
      />
    ) : approvalFsTerminal ? (
      <FilesystemToolPane
        action={approvalFsTerminal.action}
        resourcePath={approvalFsTerminal.resourcePath}
        meta={approvalFsTerminal.meta}
        body={approvalFsTerminal.body}
        storageKey={`msg:${message.id}:fs`}
      />
    ) : !hasTaskEventContent && systemBodyMarkdown !== null ? (
      <div className="chat-message-content rounded-group border border-line bg-soft px-4 py-3">
        <Markdown content={systemBodyMarkdown} mentionNames={message.mentionNames} />
      </div>
    ) : null;
    content = (
      <div className="flex flex-col gap-2">
        {!hasTaskEventContent ? (
          <div className="flex flex-wrap items-center justify-center gap-x-2 text-small text-mute">
            <p className="min-w-0 max-w-full truncate font-semibold">{systemLabel}</p>
            <span className="text-faint">{time}</span>
            {tools}
          </div>
        ) : null}
        {cards}
        {body}
      </div>
    );
  } else if (message.kind === "human") {
    content = (
      <div className="flex flex-col items-end gap-1.5">
        {showBody || reply ? (
          <div className="flex min-w-0 max-w-[85%] flex-col gap-2 rounded-bubble rounded-br-lg bg-accent px-4.5 py-3 text-white sm:max-w-130">
            {reply}
            {showBody ? (
              <div className="chat-message-content">
                <Markdown
                  content={message.content}
                  mentionNames={message.mentionNames}
                  className="[&_a]:text-white [&_:not(pre)>code]:bg-white/20 [&_:not(pre)>code]:text-white"
                />
              </div>
            ) : null}
          </div>
        ) : null}
        {tag}
        {cards}
        {attachments}
        {reactions}
        {routingProblem}
        {message.pending ? (
          <p className="flex items-center gap-1.5 text-label text-faint">
            <Loader2 className="size-3.5 motion-safe:animate-spin" aria-hidden="true" />
            Sending
          </p>
        ) : (
          <div className={`flex items-center gap-1 text-label text-faint ${ON_HOVER}`}>
            {time}
            {tools}
          </div>
        )}
      </div>
    );
  } else {
    content = (
      <BubbleRow
        face={message.kind === "agent" ? <AgentFace name={message.name} index={colorIndex} /> : <PersonFace name={message.name} size={40} />}
        header={
          <>
            <span className="min-w-0 truncate font-bold text-ink">{message.name}</span>
            <span>{time}</span>
            {tag}
            {message.status === "success" ? <CheckCircle2 className="size-4 text-good-ink" aria-label="Done" /> : null}
            {steps}
          </>
        }
      >
        {cards || reply || showBody || attachments ? (
          <div className="max-w-180">
            <div
              className={`flex max-w-full flex-col gap-3 rounded-bubble rounded-bl-lg bg-fill px-5 py-3.5 ${
                hasCards ? "w-full" : "w-fit"
              }`}
            >
              {reply}
              {cards}
              {showBody ? (
                <div className="chat-message-content">
                  <Markdown content={message.content} mentionNames={message.mentionNames} />
                </div>
              ) : null}
              {attachments}
            </div>
          </div>
        ) : null}
        {reactions}
        {routingProblem}
        {tokens}
        {tools ? <div className="mt-0.5 flex sm:pl-3">{tools}</div> : null}
        {message.detail ? <p className="mt-0.5 text-small text-mute sm:pl-4.5">{message.detail}</p> : null}
      </BubbleRow>
    );
  }

  return (
    <>
      <div
        onKeyDown={handleRowKeyDown}
        tabIndex={0}
        onContextMenu={handleContextMenu}
        onMouseDown={handleMouseDown}
        onMouseMove={handleMouseMove}
        onMouseUp={handleMouseUp}
        onMouseLeave={handleMouseUp}
        className={`group w-full animate-in rounded-group py-1.5 ${message.pending ? "opacity-70" : ""}`}
      >
        {content}
      </div>
      {menu && (
        <MessageActions
          x={menu.x}
          y={menu.y}
          messageContent={message.content}
          onReply={() => onReply?.(message)}
          onClose={() => setMenu(null)}
        />
      )}
    </>
  );
});

export function getSystemMessageLabel(content: string): string {
  if (content.startsWith(CONVERSATION_ARCHIVE_MARKER)) return "Conversation archived";
  if (hasAnyMessageMarker(content, CONVERSATION_ROLLING_SUMMARY_MARKERS)) return "Conversation compacted";
  if (content.startsWith(SELF_NOTE_SUMMARY_MARKER)) return "Self notes compacted";
  if (content.startsWith("[Approval needed]")) {
    const firstLine = content.split("\n")[0]?.trim() ?? "";
    return firstLine.length > 0 ? firstLine : "Approval needed";
  }
  const firstLine = content.split("\n")[0]?.trim() ?? "";
  return firstLine.length > 0 ? firstLine : "System message";
}

function isInternalMarkerContent(content: string): boolean {
  return hasAnyMessageMarker(content, SUMMARY_MARKERS);
}

/** Body below the title line for system messages that carry multi-line context (e.g. approval relay). */
export function systemMessageBodyMarkdown(content: string): string | null {
  if (hasAnyMessageMarker(content, SUMMARY_MARKERS)) {
    const body = content
      .split("\n")
      .slice(1)
      .filter((line) => !SUMMARY_GUIDANCE.has(line.trim()))
      .join("\n")
      .trim();
    const normalizedBody = normalizeCompactionSummaryMarkdown(body);
    return normalizedBody.length > 0 ? normalizedBody : null;
  }
  if (content.startsWith("[Approval needed]")) {
    const rest = content.split("\n").slice(1).join("\n").trim();
    return rest.length > 0 ? rest : null;
  }
  const lines = content.split("\n");
  if (lines.length <= 1) return null;
  const rest = lines.slice(1).join("\n").trim();
  return rest.length > 0 ? rest : null;
}

/** Reads the shell approval relay body (`Cwd:` and `Command:` lines) of older messages. */
function parseRelayShellBody(body: string): { cwd: string; commandLine: string } | null {
  const cwdMatch = body.match(/^Cwd:\s*(.+)$/m);
  const cmdMatch = body.match(/^Command:\s*(.+)$/m);
  const cwd = cwdMatch?.[1]?.trim();
  const commandLine = cmdMatch?.[1]?.trim();
  if (!cwd || !commandLine) return null;
  return { cwd, commandLine };
}

function parseFilesystemActionFromRelayLabel(label: string): "read" | "write" | null {
  const m = label.match(/Filesystem\s+(read|write)\b/i);
  if (!m) return null;
  return m[1].toLowerCase() === "read" ? "read" : "write";
}

function parseRelayFilesystemBody(
  body: string,
  label: string,
): { action: "read" | "write"; resourcePath: string; meta?: string; body?: string } | null {
  const action = parseFilesystemActionFromRelayLabel(label);
  if (!action) return null;
  const lines = body.split("\n");
  let resourcePath: string | undefined;
  let i = 0;
  for (; i < lines.length; i++) {
    const line = lines[i]?.trimEnd() ?? "";
    if (line.startsWith("Path: ")) {
      resourcePath = line.slice(6).trim();
      break;
    }
  }
  if (!resourcePath) return null;
  i += 1;
  let meta: string | undefined;
  if (lines[i]?.trimStart().startsWith("Window: ")) {
    meta = lines[i].replace(/^\s*Window:\s*/, "").trim();
    i += 1;
  }
  let patchBody: string | undefined;
  const patchHeader = lines[i]?.trim();
  if (patchHeader === "Patch:" || patchHeader?.startsWith("Patch:")) {
    patchBody = lines.slice(i + 1).join("\n").trim();
    if (patchBody.length === 0) patchBody = undefined;
  }
  return { action, resourcePath, meta, body: patchBody };
}

type ArtifactViewMode = "preview" | "markdown";

const ARTIFACT_VIEWS = [
  { value: "preview", label: "Preview" },
  { value: "markdown", label: "Changes" },
] as const;

function ArtifactFilePreview({ artifact }: { artifact: ArtifactFileView }) {
  const [isExpanded, setIsExpanded] = useState(false);
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [iframeHeight, setIframeHeight] = useState(540);
  const [copied, setCopied] = useState(false);
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const copiedTimerRef = useRef<number | null>(null);
  const isHtml = artifact.artifactFormat === "html";

  const diff = artifact.diff;
  const [viewMode, setViewMode] = useState<ArtifactViewMode>("preview");

  const measureIframeHeight = useCallback(() => {
    const iframe = iframeRef.current;
    if (!iframe) return;
    try {
      const doc = iframe.contentDocument;
      const nextHeight = Math.max(
        doc?.documentElement?.scrollHeight ?? 0,
        doc?.body?.scrollHeight ?? 0,
        540,
      );
      setIframeHeight(nextHeight);
    } catch {
      setIframeHeight(540);
    }
  }, []);

  useEffect(() => {
    if (!isHtml) return;
    measureIframeHeight();
  }, [artifact.content, isHtml, measureIframeHeight]);

  const copyArtifact = useCallback(() => {
    navigator.clipboard.writeText(artifact.content).then(() => {
      setCopied(true);
      if (copiedTimerRef.current !== null) window.clearTimeout(copiedTimerRef.current);
      copiedTimerRef.current = window.setTimeout(() => {
        setCopied(false);
        copiedTimerRef.current = null;
      }, 1400);
    }).catch(() => undefined);
  }, [artifact.content]);

  const downloadArtifact = useCallback(() => {
    const blob = new Blob([artifact.content], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = artifact.name || "artifact.txt";
    link.click();
    URL.revokeObjectURL(url);
  }, [artifact.content, artifact.name]);

  useEffect(() => {
    return () => {
      if (copiedTimerRef.current !== null) window.clearTimeout(copiedTimerRef.current);
    };
  }, []);

  const actions = (
    <>
      {diff ? <Segmented label="View" options={ARTIFACT_VIEWS} value={viewMode} onChange={setViewMode} /> : null}
      <IconButton size="sm" label="Download artifact" onClick={downloadArtifact}>
        <Download />
      </IconButton>
      <IconButton size="sm" label="Copy artifact" onClick={copyArtifact}>
        {copied ? <Check /> : <Copy />}
      </IconButton>
    </>
  );
  const changes = viewMode === "markdown" && diff ? <UnifiedDiffView text={diff} /> : null;

  return (
    <>
      <div className="overflow-hidden rounded-group border border-line bg-card text-ink">
        <div className="flex flex-wrap items-center gap-2 py-2 pr-2 pl-4">
          <ListTodo className="size-4 shrink-0 text-mute" aria-hidden="true" />
          <p className="min-w-0 flex-1 truncate font-bold">{artifact.name}</p>
          {actions}
          <IconButton size="sm" label="Open in modal" onClick={() => setIsModalOpen(true)}>
            <Maximize2 />
          </IconButton>
        </div>
        <div className="relative px-4 pb-4">
          {!changes && isHtml ? (
            // A page without its own colors expects white paper.
            <iframe
              ref={iframeRef}
              title={artifact.name}
              sandbox=""
              srcDoc={artifact.content}
              onLoad={measureIframeHeight}
              className={`w-full rounded-field border-0 bg-white ${isExpanded ? "" : "pointer-events-none"}`}
              style={{ height: isExpanded ? iframeHeight : 540 }}
            />
          ) : (
            <div className={isExpanded ? "" : "max-h-135 overflow-hidden"}>
              {changes ?? <Markdown content={artifact.content} />}
            </div>
          )}
          {!isExpanded ? (
            <div className="absolute inset-x-0 bottom-0 flex justify-center bg-gradient-to-t from-card to-transparent pt-12 pb-3">
              <Button kind="soft" size="xs" onClick={() => setIsExpanded(true)}>
                See more
                <ChevronDown />
              </Button>
            </div>
          ) : null}
        </div>
      </div>
      <Modal
        isOpen={isModalOpen}
        onClose={() => setIsModalOpen(false)}
        title={artifact.name}
        actions={actions}
        contentClassName="max-w-6xl"
      >
        {changes ??
          (isHtml ? (
            <iframe
              title={artifact.name}
              sandbox=""
              srcDoc={artifact.content}
              className="w-full rounded-field border-0 bg-white"
              style={{ height: iframeHeight }}
            />
          ) : (
            <Markdown content={artifact.content} />
          ))}
      </Modal>
    </>
  );
}

export const ChatMessageList = forwardRef<
  HTMLDivElement,
  {
    children: ReactNode;
    onScroll?: UIEventHandler<HTMLDivElement>;
    className?: string;
  }
>(function ChatMessageList({ children, onScroll, className = "" }, ref) {
  return (
    <div
      ref={ref}
      onScroll={onScroll}
      className={`h-full min-h-0 overflow-y-auto px-4 py-4 ${className}`}
    >
      {children}
    </div>
  );
});
