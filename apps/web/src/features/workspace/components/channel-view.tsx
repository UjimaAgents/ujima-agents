"use client";

import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useChatScrollToBottom } from "../hooks/use-chat-scroll-to-bottom";
import { useVirtualizer } from "@tanstack/react-virtual";
import { FileText, Loader2, SquareKanban, Terminal, Users, WifiOff } from "lucide-react";
import { useShallow } from "zustand/react/shallow";
import type { BootstrapResponse } from "@ujima/api-schema";
import type { SelectedConversation } from "../types";
import { useConversationSync } from "../use-conversation-sync";
import type { ConversationMessageMetadata } from "../conversation-transport";
import { DragHandle } from "./workspace-shell";
import { HistoryButtons } from "./history-buttons";
import { TerminalDrawer } from "./chat/terminal-drawer";
import { ChatMessageList, ChatInput, ChangesTab, ChatMessage, ApprovalQueue, type ChatMessageData } from "./chat";
import type { ComposerPrefill } from "./chat/chat-input";
import { ChatMenu } from "./chat/chat-menu";
import { ActivityList, FilesList, RunningNow } from "./channel-panels";
import { ChannelMembersTab } from "./channel-members-tab";
import { ChannelWorkflowsTab } from "@/features/workflows/channel-workflows-tab";
import { CultureTab } from "@/features/settings/shared/culture-tab";
import { AgentFace, MemberFace, agentIndex } from "@/components/ui/agent-face";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Card, PageHeader, SidePanel } from "@/components/ui/frame";
import { MenuItem } from "@/components/ui/menu";
import { Notice } from "@/components/ui/notice";
import { Segmented } from "@/components/ui/parts";
import {
  getDirectMessageThreadId,
  parseConfiguredProviderModelValue,
  resolveMemberModelSelection,
  RunStateSchema,
  type RunState,
} from "@ujima/shared/browser";
import { useReasoningChoice } from "../hooks/use-reasoning-choice";
import { isAgentOnlyThread, useWorkspaceStore } from "../workspace-store";
import { CallButton, MiniCall } from "@/features/calls/call-controls";
import { CallRoom } from "@/features/calls/call-room";
import { showChat, useCall } from "@/features/calls/call-store";
import { EmptyChat } from "./empty-chat";
import {
  runFailureAction,
  ownRequest,
  resolveRetryMessage,
} from "../run-failure";
import { dayLabel } from "../lib/format-timestamp";
import { connectionNotice, sendBlockedReason } from "../connection-status";
import { TypingIndicator } from "./typing-indicator";
import { ChannelGoalsBoard } from "./channel-goals-board";
import { ListSkeleton } from "./list-skeleton";
import { useFaceState } from "../hooks/use-face-state";
import { roleTitle } from "@/features/team/role-title";
import { useRunSteps } from "../hooks/use-run-steps";
import { MessageSteps } from "./chat/message-steps";
import { useApprovalResolution } from "../hooks/use-approval-resolution";
import { useThreadQuestions } from "../hooks/use-thread-questions";
import { useActiveTerminalJobs } from "../hooks/use-active-terminal-jobs";
import { clientFetchJson } from "@/lib/client-api";
import { useIsHydrated } from "@/lib/use-is-hydrated";
import { runToActivity } from "../activity-events";
import { pendingApprovalVisibleInChannelView, queueApprovals } from "../approval-thread-filter";
import { summarizeFileChanges } from "../change-summary";
import { ReasoningTracePanel } from "./reasoning-trace-panel";
import { QuestionCard } from "./chat/question-card";
import { countMessageAttachments, isLiveRun } from "../feed-selectors";
import { buildReasoningTraceSteps } from "../reasoning-trace";
import type { Member, ShellApprovalMode } from "@ujima/shared/browser";

const EMPTY_ACTIVITY_EVENTS = [] as ReturnType<typeof useConversationSync>["activity"];
const EMPTY_RUNS = [] as RunState[];

/** The side panel next to the conversation. Run details has its own state in the store. */
type Panel = "people" | "work" | "files" | "activity" | "terminals";

/** A line across the chat: a day, or where you stopped reading. */
function ListLine({ isNew = false, children }: { isNew?: boolean; children: string }) {
  const rule = `h-px flex-1 ${isNew ? "bg-accent" : "bg-line"}`;
  return (
    <div role="separator" aria-label={children} className={`flex items-center gap-3 py-3 text-label ${isNew ? "font-bold text-accent-ink" : "text-mute"}`}>
      <span className={rule} />
      {children}
      <span className={rule} />
    </div>
  );
}

/** The first message that came after you last read this chat. */
export function firstUnreadId(messages: ChatMessageData[], unread: number, selfId: string | undefined): string | undefined {
  return messages.filter((message) => message.senderId !== selfId).slice(unread > 0 ? -unread : messages.length)[0]?.id;
}

interface ChannelViewProps {
  bootstrap: BootstrapResponse;
  conversation: SelectedConversation;
  channels: BootstrapResponse["channels"];
  members: BootstrapResponse["members"];
  roles?: { name: string; provider?: string; model?: string }[];
  /** False while the live event stream is down. */
  live: boolean;
  orgShellApprovalMode: ShellApprovalMode;
  onOpenAgentEditor?: () => void;
  goalMode: boolean;
  onGoalModeChange: (active: boolean) => void;
  onSelectConversation?: (conv: SelectedConversation) => void;
  /** A search result to show. A new object shows it again. */
  jump?: { messageId: string };
  onMemberUpdated?: (member: Member) => void;
  onOrgShellApprovalModeChange?: (value: ShellApprovalMode) => Promise<void> | void;
}

function readReplyDraft(key: string): ChatMessageData | null {
  try {
    const value = JSON.parse(window.sessionStorage.getItem(`ujima.replyDraft.${key}`) ?? "null") as Partial<ChatMessageData> | null;
    return value && typeof value.id === "string" && typeof value.name === "string" && typeof value.content === "string"
      ? { id: value.id, name: value.name, content: value.content, role: value.role ?? "", time: value.time ?? "", kind: value.kind }
      : null;
  } catch {
    return null;
  }
}

export function ChannelView({
  bootstrap,
  conversation,
  channels,
  members,
  roles,
  live,
  orgShellApprovalMode,
  onOpenAgentEditor,
  goalMode,
  onGoalModeChange,
  onSelectConversation,
  jump,
  onMemberUpdated,
  onOrgShellApprovalModeChange,
}: ChannelViewProps) {
  const organizationId = bootstrap.organization?.id;
  const { resolve: resolveApproval, resolving: resolvingApprovals, errors: approvalErrors } =
    useApprovalResolution(organizationId);
  const [resolvingQuestions, setResolvingQuestions] = useState<Record<string, boolean>>({});
  const [questionErrors, setQuestionErrors] = useState<Record<string, string>>({});
  const replyDraftKey = `${bootstrap.organization?.id ?? ""}:${conversation.type}:${conversation.id}`;
  const [replyTo, setReplyTo] = useState<ChatMessageData | null>(null);
  const isHydrated = useIsHydrated();
  const [replyRestored, setReplyRestored] = useState(false);
  if (isHydrated && !replyRestored) {
    setReplyRestored(true);
    setReplyTo(readReplyDraft(replyDraftKey));
  }
  const [scheduleMode, setScheduleMode] = useState(false);
  const listRef = useRef<HTMLDivElement>(null);
  const bottomRef = useRef<HTMLDivElement>(null);
  const feed = useConversationSync(bootstrap, conversation);
  const [panel, setPanel] = useState<Panel | null>(null);
  const [confirmingClear, setConfirmingClear] = useState(false);
  const [commandError, setCommandError] = useState<string | undefined>();
  const faceState = useFaceState();
  const showDetails = useWorkspaceStore((state) => state.showDetails);
  const detailsWidth = useWorkspaceStore((state) => state.detailsWidth);
  const detailsTab = useWorkspaceStore((state) => state.detailsTab);
  const chatFontSize = useWorkspaceStore((state) => state.chatFontSize);

  useEffect(() => {
    if (!replyRestored) return;
    const key = `ujima.replyDraft.${replyDraftKey}`;
    if (!replyTo) {
      window.sessionStorage.removeItem(key);
      return;
    }
    window.sessionStorage.setItem(key, JSON.stringify({
      id: replyTo.id,
      name: replyTo.name,
      content: replyTo.content,
      role: replyTo.role,
      time: replyTo.time,
      kind: replyTo.kind,
    }));
  }, [replyDraftKey, replyRestored, replyTo]);

  const {
    setShowDetails,
    openDetailsForAgentMessage,
    setDetailsWidth,
    setDetailsTab,
    setChatFontSize,
    upsertRun,
  } = useWorkspaceStore(
    useShallow((state) => ({
      setShowDetails: state.setShowDetails,
      openDetailsForAgentMessage: state.openDetailsForAgentMessage,
      setDetailsWidth: state.setDetailsWidth,
      setDetailsTab: state.setDetailsTab,
      setChatFontSize: state.setChatFontSize,
      upsertRun: state.upsertRun,
    }))
  );

  useEffect(() => {
    setScheduleMode(false);
  }, [conversation.id, conversation.type]);

  const memberById = useMemo(() => new Map(members.map((member) => [member.id, member])), [members]);
  const channelById = useMemo(
    () => new Map(channels.map((channel) => [channel.id, channel])),
    [channels],
  );
  const currentChannel = useMemo(
    () => (conversation.type === "channel" ? channelById.get(conversation.id) : undefined),
    [channelById, conversation.id, conversation.type],
  );
  const currentMember = useMemo(
    () => (bootstrap.auth.member ? memberById.get(bootstrap.auth.member.id) ?? bootstrap.auth.member : undefined),
    [bootstrap.auth.member, memberById],
  );
  const isAgent = conversation.type === "agent";
  const agentMember = useMemo(() => {
    const member = isAgent
      ? memberById.get(conversation.id) ?? members.find((m) => m.kind === "agent" && m.name === conversation.id)
      : undefined;
    if (!member || member.model) return member;
    // An agent without a model of its own runs on the one of its role.
    const role = roles?.find((item) => item.name === member.roleName);
    return { ...member, llm: member.llm ?? role?.provider, model: role?.model };
  }, [conversation.id, isAgent, memberById, members, roles]);
  const reasoningMember = isAgent ? agentMember : currentMember;
  const reasoningModelSelection = useMemo(() => {
    if (!reasoningMember) return undefined;
    const selectedModel = resolveMemberModelSelection(reasoningMember);
    return parseConfiguredProviderModelValue(selectedModel) ?? undefined;
  }, [reasoningMember]);
  const currentThreadId = useMemo(() => {
    const senderId = bootstrap.auth.member?.id;
    if (!senderId) return undefined;
    if (conversation.type === "agent") {
      return getDirectMessageThreadId(senderId, conversation.id);
    }
    return conversation.id;
  }, [bootstrap.auth.member?.id, conversation.id, conversation.type]);

  const isReadOnly = useMemo(() => {
    const currentMemberId = bootstrap.auth.member?.id;
    if (!currentMemberId) return false;
    if (currentThreadId && isAgentOnlyThread(currentThreadId, { channels, members })) {
      return true;
    }
    if (conversation.type === "channel") {
      const channel = channelById.get(conversation.id);
      if (channel && channel.memberIds) {
        return !channel.memberIds.includes(currentMemberId);
      }
    }
    return false;
  }, [bootstrap.auth.member?.id, channels, conversation.id, conversation.type, currentThreadId, channelById, members]);
  const [channelMemberIds, setChannelMemberIds] = useState<string[]>(
    () => currentChannel?.memberIds ?? [],
  );

  // Sync with currentChannel.memberIds when updated externally (SSE, etc.)
  useEffect(() => {
    setChannelMemberIds((prev) => {
      const next = currentChannel?.memberIds ?? [];
      if (next.length === prev.length && next.every((id, i) => id === prev[i])) return prev;
      return next;
    });
  }, [currentChannel?.memberIds]);

  const globalActiveRuns = useWorkspaceStore((state) => state.globalActiveRuns);
  const pendingApprovals = useWorkspaceStore((state) => state.pendingApprovals);
  const activeTerminals = useActiveTerminalJobs(globalActiveRuns, organizationId, live);
  const reasoning = useReasoningChoice(organizationId, reasoningModelSelection, currentThreadId);
  const openWorkflowRunDrawer = useWorkspaceStore((s) => s.openWorkflowRunDrawer);
  const [stopError, setStopError] = useState<string | undefined>(undefined);

  const traceMembers = useMemo(
    () =>
      members.map((member) => ({
        id: member.id,
        name: member.name,
        kind: member.kind,
      })),
    [members],
  );
  const onCall = useCall(({ target }) => !!target && !target.tryModel && target.threadId === currentThreadId);
  const chatOnCall = useCall(({ chatOpen }) => chatOpen);
  const openPanel: Panel | "run" | null = onCall ? null : showDetails ? "run" : panel;
  const reasoningTraceVisible = showDetails;
  const liveThreadRuns = useMemo(() => {
    if (!currentThreadId) return EMPTY_RUNS;
    const byId = new Map<string, RunState>();
    for (const run of [...feed.runs, ...globalActiveRuns]) {
      if (!run.threadId || run.threadId !== currentThreadId || !isLiveRun(run)) continue;
      // The daemon says "waiting for approval" until the allowed command has ended. With nothing left
      // to approve, the run works.
      const allowed =
        run.status === "waiting_for_approval" && !pendingApprovals.some((approval) => approval.runId === run.id);
      byId.set(run.id, allowed ? { ...run, status: "running" } : run);
    }
    return [...byId.values()];
  }, [currentThreadId, feed.runs, globalActiveRuns, pendingApprovals]);
  // The panel, the working line and the steps of each answer all read this trace.
  const hasRunMessages = useMemo(() => feed.messages.some((message) => message.streamRunId), [feed.messages]);
  const traceNeeded = reasoningTraceVisible || liveThreadRuns.length > 0 || hasRunMessages;
  const traceActivity = useDeferredValue(traceNeeded ? feed.activity : EMPTY_ACTIVITY_EVENTS);
  const traceRuns = useDeferredValue(traceNeeded ? feed.runs : EMPTY_RUNS);
  const traceSteps = useMemo(() => {
    if (!currentThreadId || !traceNeeded) return [];
    return buildReasoningTraceSteps({
      threadId: currentThreadId,
      agentIdFilter: conversation.type === "agent" ? conversation.id : undefined,
      conversationName: conversation.name,
      conversationType: conversation.type,
      members: traceMembers,
      activity: traceActivity,
      runs: traceRuns,
      organizationId,
    });
  }, [
    currentThreadId,
    traceNeeded,
    conversation.id,
    conversation.name,
    conversation.type,
    traceMembers,
    traceActivity,
    traceRuns,
    organizationId,
  ]);
  const hasLiveRuns = liveThreadRuns.length > 0;
  const liveChangeSummary = useMemo(
    () => (hasLiveRuns ? summarizeFileChanges(traceSteps) : undefined),
    [hasLiveRuns, traceSteps],
  );

  const visibleApprovals = useMemo(
    () => queueApprovals(feed.approvals.filter((approval) => approval.status === "pending")),
    [feed.approvals],
  );
  const pendingThreadApprovals = useMemo(
    () =>
      visibleApprovals.filter((approval) =>
        pendingApprovalVisibleInChannelView(approval, conversation, currentThreadId, feed.runs),
      ),
    [conversation, currentThreadId, feed.runs, visibleApprovals],
  );

  const messageVirtualizer = useVirtualizer({
    count: feed.messages.length,
    getScrollElement: () => listRef.current,
    estimateSize: (index: number) => {
      const msg = feed.messages[index];
      if (!msg) return 80;
      // Base row: avatar row + padding ~ 48px
      let height = 48;
      // Text content: ~18px per line of 80 chars
      const textLen = msg.content?.length ?? 0;
      const lines = Math.max(1, Math.ceil(textLen / 80));
      height += lines * 18;
      // Code blocks: ~24px per marker pair
      const codeFences = (msg.content?.match(/```/g)?.length ?? 0) / 2;
      height += codeFences * 60;
      // Attachments: ~40px each
      height += (msg.attachments?.length ?? 0) * 40;
      // Tool calls: ~24px each
      height += (msg.toolCalls?.length ?? 0) * 24;
      return Math.max(64, Math.min(400, height));
    },
    overscan: 8,
  });
  const virtualMessageRows = messageVirtualizer.getVirtualItems();

  const latestMessageSignal = useMemo(() => {
    const last = feed.messages.at(-1);
    if (!last) return "";
    return [
      last.id,
      last.createdAt ?? "",
      last.content.length,
      last.pending ? 1 : 0,
      last.streamRunId ?? "",
    ].join(":");
  }, [feed.messages]);

  const waitingInputRunIds = useMemo(
    () => liveThreadRuns.filter((run) => run.status === "waiting_for_input").map((run) => run.id),
    [liveThreadRuns],
  );
  const questionRefreshSignal = useMemo(
    () => feed.runs.map((run) => `${run.id}:${run.status}:${run.endedAt ?? ""}:${run.summary}`).join("|"),
    [feed.runs],
  );
  // While someone works, the line is about them; runs that wait for you show as cards.
  const { pendingQuestions, activeQuestionIndex, setActiveQuestionIndex, removeQuestion } =
    useThreadQuestions({
      currentThreadId,
      organizationId,
      waitingInputRunIds,
      refreshSignal: questionRefreshSignal,
    });
  // A run with an open approval or question waits, even if a stale copy still says "running".
  const typingRuns = useMemo(() => {
    const asked = new Set([...pendingThreadApprovals, ...pendingQuestions].map((prompt) => prompt.runId));
    const working = liveThreadRuns.filter((run) => run.status === "running" && !asked.has(run.id));
    return working.length
      ? working
      : liveThreadRuns.map((run) =>
          run.status === "running" && asked.has(run.id) ? { ...run, status: "waiting_for_input" as const } : run,
        );
  }, [liveThreadRuns, pendingQuestions, pendingThreadApprovals]);
  const typingStartedAt = useMemo(
    () => typingRuns.map((run) => run.startedAt).filter(Boolean).sort()[0],
    [typingRuns],
  );
  const runTokenUsage = useWorkspaceStore((state) => state.runTokenUsage);
  const typingTokenUsage = useMemo(() => {
    const entries = typingRuns
      .map((run) => runTokenUsage[run.id])
      .filter((usage): usage is { inputTokens: number; outputTokens: number } => !!usage);
    if (entries.length === 0) return undefined;
    return entries.reduce(
      (acc, usage) => ({
        inputTokens: acc.inputTokens + usage.inputTokens,
        outputTokens: acc.outputTokens + usage.outputTokens,
      }),
      { inputTokens: 0, outputTokens: 0 },
    );
  }, [runTokenUsage, typingRuns]);
  const traceStartedAt = useMemo(
    () => liveThreadRuns.map((run) => run.startedAt).filter(Boolean).sort()[0],
    [liveThreadRuns],
  );
  const traceAutoScroll = reasoningTraceVisible && liveThreadRuns.length > 0;
  const stoppableRunIds = useMemo(() => {
    const sorted = [...liveThreadRuns].sort((a, b) => {
      const pri = (r: RunState) =>
        r.status === "running" ? 0 : r.status === "waiting_for_approval" ? 1 : 2;
      const d = pri(a) - pri(b);
      if (d !== 0) return d;
      return (b.startedAt ?? "").localeCompare(a.startedAt ?? "");
    });
    return sorted.map((run) => run.id);
  }, [liveThreadRuns]);
  const typingMembers = useMemo(() => {
    const seen = new Set<string>();
    const resolved: typeof members = [];
    for (const run of typingRuns) {
      const member = memberById.get(run.agentId);
      if (!member || seen.has(member.id)) continue;
      seen.add(member.id);
      resolved.push(member);
    }
    return resolved;
  }, [memberById, typingRuns]);
  const typingLabel = useMemo(() => {
    if (!typingRuns.length) return undefined;
    const name = typingMembers[0]?.name ?? (isAgent ? conversation.name : typingRuns[0].agentId);
    if (typingRuns.length > 1) {
      const names = typingMembers.slice(0, 3).map((member) => member.name);
      const hidden = typingRuns.length - names.length;
      return `${names.join(", ")}${hidden > 0 ? ` and ${hidden} more` : ""} are working`;
    }
    if (typingRuns[0].status === "waiting_for_approval") return `${name} is waiting for your approval`;
    if (typingRuns[0].status === "waiting_for_input") return `${name} is waiting for your answer`;
    return `${name} is working`;
  }, [conversation.name, isAgent, typingMembers, typingRuns]);
  const activeQuestion = pendingQuestions[activeQuestionIndex];
  const hasPrompts = pendingThreadApprovals.length > 0 || Boolean(activeQuestion);
  // A new approval or question scrolls into view like a new message.
  const pendingPromptIds = [...pendingThreadApprovals.map((approval) => approval.id), activeQuestion?.id].join(",");
  const { scrollToLatest, leaveBottom, handleScroll, newMessageCount } = useChatScrollToBottom({
    listRef,
    bottomRef,
    feed,
    latestMessageSignal,
    pendingApprovalIds: pendingPromptIds,
    conversationKey: `${conversation.id}:${conversation.type}`,
    virtualizerTotalSize: messageVirtualizer.getTotalSize(),
  });

  // Read before the shell marks the chat as read. Until the store is filled, the page's own numbers count.
  const [unreadAtOpen] = useState(() => {
    const { members: loaded, conversationUnreadCounts } = useWorkspaceStore.getState();
    return (loaded.length > 0 ? conversationUnreadCounts : bootstrap.conversationUnreadCounts)[conversation.id] ?? 0;
  });
  const [newFromId, setNewFromId] = useState<string>();
  const [foundId, setFoundId] = useState<string>();
  const opened = useRef(false);
  const shownJump = useRef<typeof jump>(undefined);
  // The store still holds the last chat on the first draw.
  const historyLoaded = useWorkspaceStore(
    (state) => !state.loading && state.conversationKey === `${organizationId}:${currentThreadId}`,
  );
  const selfId = bootstrap.auth.member?.id;
  useEffect(() => {
    if (!historyLoaded) return;
    const firstUnread = opened.current ? undefined : firstUnreadId(feed.messages, unreadAtOpen, selfId);
    opened.current = true;
    const wanted = jump && jump !== shownJump.current ? jump.messageId : undefined;
    shownJump.current = jump;
    const at = (id: string | undefined) => feed.messages.findIndex((message) => message.id === id);
    const found = at(wanted);
    const index = found < 0 ? at(firstUnread) : found;
    if (index < 0) return;
    requestAnimationFrame(() => {
      if (firstUnread) setNewFromId(firstUnread);
      if (found >= 0) setFoundId(wanted);
      leaveBottom();
      messageVirtualizer.scrollToIndex(index, { align: found < 0 ? "start" : "center" });
    });
  }, [feed.messages, historyLoaded, jump, leaveBottom, messageVirtualizer, selfId, unreadAtOpen]);
  useEffect(() => {
    if (!foundId) return;
    const timer = setTimeout(() => setFoundId(undefined), 2500);
    return () => clearTimeout(timer);
  }, [foundId]);

  const mentionSuggestions = useMemo(() => (
    members
      .filter((member) => member.id !== bootstrap.auth.member?.id)
      .sort((a, b) => {
        if (a.kind === b.kind) return a.name.localeCompare(b.name);
        return a.kind === "agent" ? -1 : 1;
      })
      .map((member) => ({
        id: member.id,
        name: member.name,
        detail: member.roleName,
      }))
  ), [bootstrap.auth.member?.id, members]);

  const stopAgentRun = useCallback(
    async (runId: string) => {
      if (!organizationId) {
        throw new Error("Missing organization context.");
      }
      const body = await clientFetchJson<unknown>(`/api/runs/${encodeURIComponent(runId)}/cancel`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ organizationId }),
      }, "Unable to stop the run.");
      const parsed = RunStateSchema.safeParse(body);
      if (parsed.success) {
        upsertRun(parsed.data, runToActivity);
      }
    },
    [organizationId, upsertRun],
  );
  const stopRuns = useCallback(async () => {
    const runIds = [...stoppableRunIds];
    if (runIds.length === 0) return;
    setStopError(undefined);
    const results = await Promise.allSettled(runIds.map((runId) => stopAgentRun(runId)));
    const failure = results.find((result): result is PromiseRejectedResult => result.status === "rejected");
    if (failure) {
      setStopError(failure.reason instanceof Error ? failure.reason.message : "Unable to stop the run.");
    }
  }, [stopAgentRun, stoppableRunIds]);
  const pauseRun = useCallback((runId: string) => {
    setStopError(undefined);
    clientFetchJson(`/api/runs/${encodeURIComponent(runId)}/pause`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ organizationId }),
    }, "Unable to pause the agent.").catch((error: Error) => setStopError(error.message));
  }, [organizationId]);
  const answerQuestion = useCallback(
    async (questionId: string, selectedOption: string) => {
      setResolvingQuestions((state) => ({ ...state, [questionId]: true }));
      setQuestionErrors((state) => {
        const next = { ...state };
        delete next[questionId];
        return next;
      });
      try {
        await clientFetchJson<unknown>(`/api/questions/${encodeURIComponent(questionId)}/answer`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ selectedOption }),
        }, "Unable to answer question.");
        removeQuestion(questionId);
      } catch (error) {
        setQuestionErrors((state) => ({
          ...state,
          [questionId]: error instanceof Error ? error.message : "Unable to answer question.",
        }));
      } finally {
      setResolvingQuestions((state) => {
        const next = { ...state };
        delete next[questionId];
        return next;
      });
      }
    },
    [removeQuestion],
  );
  const showPanel = useCallback(
    (next: Panel | "run") => {
      setPanel(next === "run" ? null : next);
      // Only a choice for or against Run details counts as the user's wish to open or keep it closed.
      setShowDetails(next === "run", next === "run" ? { userIntent: true } : undefined);
    },
    [setShowDetails],
  );
  const closePanel = () => {
    if (showDetails) setShowDetails(false, { userIntent: true });
    setPanel(null);
  };
  const togglePanel = (next: Panel) => (openPanel === next ? closePanel() : showPanel(next));
  const openAgentChat = useCallback(
    (threadId: string, name: string) => onSelectConversation?.({ type: "channel", id: threadId, name }),
    [onSelectConversation],
  );
  const openWork = useCallback(() => showPanel("work"), [showPanel]);

  const handleNavigateChannel = useCallback(
    (channelId: string, fallbackName?: string) => {
      const channel = channelById.get(channelId);
      if (channel) {
        onSelectConversation?.({ type: "channel", id: channel.id, name: channel.name });
        return;
      }
      // Not a known channel — e.g. a channel-scoped delegation thread.
      // Open it directly by thread id (the server allows the owner to read
      // agent-only threads).
      onSelectConversation?.({ type: "channel", id: channelId, name: fallbackName ?? "Delegation" });
    },
    [channelById, onSelectConversation],
  );

  const feedRef = useRef(feed);
  feedRef.current = feed;
  const replyToRef = useRef(replyTo);
  replyToRef.current = replyTo;

  const handleCancelReply = useCallback(() => {
    setReplyTo(null);
  }, []);

  const handleComposerCommand = useCallback(
    async (command: string) => {
      setCommandError(undefined);
      await feedRef.current.archiveConversation(command as "summarize" | "clear");
      setReplyTo(null);
      scrollToLatest("auto");
    },
    [scrollToLatest],
  );
  /** The same command, from the menu. The composer shows its own errors. */
  const runMenuCommand = async (command: "summarize" | "clear") => {
    try {
      await handleComposerCommand(command);
      setConfirmingClear(false);
    } catch (error) {
      setCommandError(error instanceof Error ? error.message : "Unable to run command.");
    }
  };

  const handleSend = useCallback(
    (content: string, attachmentIds?: string[], metadata?: ConversationMessageMetadata) => {
      // Below this width a panel covers the chat, so it only opens by itself when there is room.
      if (isAgent && !panel && window.matchMedia("(min-width: 1280px)").matches) {
        openDetailsForAgentMessage();
      }
      const promise = feedRef.current.sendMessage(content, replyToRef.current?.id, attachmentIds, metadata);
      setReplyTo(null);
      return promise;
    },
    [isAgent, openDetailsForAgentMessage, panel],
  );

  const [composerPrefill, setComposerPrefill] = useState<ComposerPrefill>();
  const prefillComposer = useCallback((content: string, rest?: Pick<ComposerPrefill, "keepDraft" | "attachments">) => {
    setComposerPrefill((current) => ({ ...rest, content, nonce: (current?.nonce ?? 0) + 1 }));
  }, []);
  const editMessage = useCallback(
    ({ content, attachments }: ChatMessageData) => prefillComposer(content, { keepDraft: true, attachments }),
    [prefillComposer],
  );
  const [dropped, setDropped] = useState<File[]>();
  const [dragging, setDragging] = useState(false);
  const failedRun = useMemo(() => {
    const runId = feed.errorDetail?.runId;
    return runId ? feed.runs.find((run) => run.id === runId) : undefined;
  }, [feed.errorDetail?.runId, feed.runs]);
  const retryMessage = useMemo(
    () =>
      feed.errorDetail?.runId
        ? resolveRetryMessage(failedRun ?? { startedAt: "" }, feed.messages, bootstrap.auth.member?.id)
        : undefined,
    [bootstrap.auth.member?.id, failedRun, feed.errorDetail?.runId, feed.messages],
  );
  const [retrying, setRetrying] = useState(false);
  const sendAgain = useCallback(async ({ content, attachments }: ChatMessageData) => {
    setRetrying(true);
    try {
      feedRef.current.dismissError();
      await feedRef.current.sendMessage(content, undefined, attachments?.map((attachment) => attachment.id));
    } catch {
      // Sending failed — put the message in the composer so nothing is lost.
      prefillComposer(content, { keepDraft: true, attachments });
    } finally {
      setRetrying(false);
    }
  }, [prefillComposer]);
  const failedAgent = feed.errorDetail?.agentId ? memberById.get(feed.errorDetail.agentId) : agentMember;
  const failedAgentName = failedAgent?.name;
  const failureAction = feed.errorDetail && runFailureAction(
    { ...feed.errorDetail, agentId: feed.errorDetail.agentId ?? failedAgent?.id },
    failedRun?.fallbackModel?.split("/")[0] ??
      failedAgent?.llm ??
      roles?.find((role) => role.name === failedAgent?.roleName)?.provider,
    feed.error ?? "",
  );
  const connectionCopy = connectionNotice(feed.connection);
  const composerSendBlocked = sendBlockedReason(feed.connection);

  const openRunDetails = useCallback(() => showPanel("run"), [showPanel]);
  const { runSteps, savedRuns } = useRunSteps({
    organizationId,
    threadId: currentThreadId,
    conversationName: conversation.name,
    conversationType: conversation.type,
    members: traceMembers,
    liveSteps: traceSteps,
    endedRuns: feed.runs.filter((run) => !isLiveRun(run)).map((run) => run.id).join(),
  });
  // A run that works now shows its steps in the working line, not on its messages.
  const workingRunIds = typingRuns.filter((run) => run.status === "running").map((run) => run.id).join(",");
  const workingSteps = useMemo(
    () => workingRunIds.split(",").flatMap((runId) => runSteps.get(runId) ?? []),
    [runSteps, workingRunIds],
  );
  /** Only the newest work offers another try, and only while nobody works. */
  const lastAnswer = hasLiveRuns || isReadOnly ? undefined : feed.messages.findLast((message) => message.streamRunId);
  // A failed run already offers it in its notice.
  const askedBeforeAnswer =
    lastAnswer && lastAnswer.streamRunId !== feed.errorDetail?.runId
      ? ownRequest([...feed.runs, ...savedRuns].find((run) => run.id === lastAnswer.streamRunId), feed.messages, selfId)
      : undefined;
  const lineByRun = useMemo(() => {
    const working = new Set(workingRunIds.split(","));
    return new Map(
      [...runSteps]
        .filter(([runId]) => !working.has(runId))
        .map(([runId, steps]) => [runId,
          <MessageSteps
            key={runId}
            steps={steps}
            onOpenDetails={openRunDetails}
            onRetry={
              askedBeforeAnswer && !retrying && runId === lastAnswer?.streamRunId ? () => void sendAgain(askedBeforeAnswer) : undefined
            }
          />,
        ]),
    );
  }, [askedBeforeAnswer, lastAnswer?.streamRunId, openRunDetails, retrying, runSteps, sendAgain, workingRunIds]);
  /** A run can write several messages: its steps go on the last one. */
  const lastMessageByRun = useMemo(
    () =>
      new Map(
        feed.messages.flatMap((message) =>
          message.kind === "agent" && message.streamRunId ? [[message.streamRunId, message.id] as const] : [],
        ),
      ),
    [feed.messages],
  );

  /** Says that a run went on with the fallback model of its provider. */
  const fallbackLine = (runId: string) => {
    const run = [...liveThreadRuns, ...feed.runs].find((item) => item.id === runId && item.fallbackModel);
    if (!run?.fallbackModel) return null;
    return (
      <p key={runId} className="py-1.5 text-center text-small text-mute">
        The usual model did not answer. {memberById.get(run.agentId)?.name ?? "The agent"}{" "}
        {isLiveRun(run) ? "continues on" : "used"}{" "}
        <strong className="text-ink">{run.fallbackModel.slice(run.fallbackModel.indexOf("/") + 1)}</strong>.
      </p>
    );
  };

  const openChangesTab = useCallback(() => {
    setDetailsTab("Changes");
    showPanel("run");
  }, [setDetailsTab, showPanel]);

  const attachmentCount = useMemo(() => countMessageAttachments(feed.messages), [feed.messages]);
  const channelPeople = useMemo(
    () => channelMemberIds.map((id) => memberById.get(id)).filter((member) => member !== undefined),
    [channelMemberIds, memberById],
  );
  // The same list on every draw, or every message draws again.
  const listeners = useMemo(
    () => (isAgent ? (agentMember ? [agentMember] : []) : channelPeople.filter((member) => member.kind === "agent")),
    [agentMember, channelPeople, isAgent],
  );
  const showNewMessages = newMessageCount > 0;
  const changedFiles = openPanel === "run" ? summarizeFileChanges(traceSteps).files : 0;
  const roleLine = agentMember
    ? [roleTitle(agentMember.roleName, []), reasoningModelSelection?.model && `on ${reasoningModelSelection.model}`]
        .filter(Boolean)
        .join(", ")
    : undefined;
  const headerButton = "aria-pressed:bg-tint-strong! aria-pressed:text-accent-ink!";
  const approvalQueue = (approvals: typeof visibleApprovals, face?: ReactNode) => (
    <ApprovalQueue approvals={approvals} resolving={resolvingApprovals} errors={approvalErrors} onResolve={resolveApproval} face={face} />
  );
  const questionCard = activeQuestion ? (
    <QuestionCard
      key={activeQuestion.id}
      question={activeQuestion}
      resolving={!!resolvingQuestions[activeQuestion.id]}
      error={questionErrors[activeQuestion.id]}
      activeQuestionIndex={activeQuestionIndex}
      totalQuestions={pendingQuestions.length}
      onIndexChange={setActiveQuestionIndex}
      onAnswer={answerQuestion}
    />
  ) : null;

  return (
    <>
      {onCall ? (
        <CallRoom
          agents={listeners}
          members={members}
          steps={workingSteps.length > 0 ? <MessageSteps steps={workingSteps} live onOpenDetails={() => showChat(true)} /> : undefined}
          question={
            hasPrompts ? (face) => (pendingThreadApprovals.length > 0 ? approvalQueue(pendingThreadApprovals, face) : questionCard) : undefined
          }
          chatOpen={chatOnCall}
          onToggleChat={() => showChat(!chatOnCall)}
        />
      ) : null}
      {/* Keeps the name readable next to a wide panel, and places the drag handle of Run details. */}
      <Card
        className={`[&>header>div:has(>h1)]:min-w-40 [&~aside>[data-side]]:absolute [&~aside>[data-side]]:inset-y-8 [&~aside>[data-side]]:left-0 ${
          onCall ? (chatOnCall ? "md:max-w-105 md:shrink-0 md:basis-105 [&>header]:hidden max-md:pt-2" : "hidden") : ""
        }`}
      >
        {onCall ? (
          <>
            <div className="flex items-center gap-1 px-2 md:hidden">
              <HistoryButtons />
              <MiniCall onOpen={() => showChat(false)} className="min-w-0 flex-1" />
            </div>
            <h2 className="flex h-15 shrink-0 items-center px-6 text-xl font-black max-md:hidden">Chat</h2>
          </>
        ) : null}
        <PageHeader
          leading={<HistoryButtons />}
          title={
            isAgent && agentMember ? (
              <span className="flex items-baseline gap-2.5 [&>svg]:self-center">
                <AgentFace name={agentMember.name} index={agentIndex(members, agentMember.id)} state={faceState(agentMember.id)} size={36} />
                <span className="truncate">{conversation.name}</span>
              </span>
            ) : currentChannel ? (
              `#${conversation.name}`
            ) : (
              conversation.name
            )
          }
          // A side panel leaves no room for it next to the buttons.
          description={openPanel ? undefined : isAgent ? roleLine : currentChannel?.topic}
          actions={
            <>
              {organizationId && currentThreadId && !isReadOnly && listeners.length > 0 ? (
                <CallButton
                  target={{
                    organizationId,
                    threadId: currentThreadId,
                    ...(isAgent
                      ? { name: conversation.name, agentId: listeners[0]?.id }
                      : { name: `#${conversation.name}`, channelId: conversation.id }),
                  }}
                />
              ) : null}
              {currentChannel ? (
                <button
                  type="button"
                  aria-label={`People, ${channelPeople.length}`}
                  aria-pressed={openPanel === "people"}
                  onClick={() => togglePanel("people")}
                  className="flex h-11 items-center gap-1 rounded-full px-2 hover:bg-fill aria-pressed:bg-tint-strong max-md:hidden"
                >
                  {channelPeople.slice(0, 5).map((member) => (
                    <MemberFace key={member.id} member={member} members={members} state={faceState(member.id)} size={30} />
                  ))}
                  {channelPeople.length > 5 ? <span className="text-label text-mute">+{channelPeople.length - 5}</span> : null}
                  {channelPeople.length === 0 ? <Users className="size-5 text-mute" aria-hidden="true" /> : null}
                </button>
              ) : null}
              <Button kind="soft" aria-pressed={openPanel === "work"} onClick={() => togglePanel("work")} className={`max-md:px-3 ${headerButton}`}>
                <SquareKanban aria-hidden="true" />
                <span className="max-md:sr-only">Work</span>
                {liveThreadRuns.length > 0 ? (
                  <span className="font-normal text-mute max-md:hidden">{liveThreadRuns.length} running</span>
                ) : null}
              </Button>
              {!isAgent || attachmentCount > 0 ? (
                <Button kind="soft" aria-pressed={openPanel === "files"} onClick={() => togglePanel("files")} className={`max-md:hidden ${headerButton}`}>
                  <FileText aria-hidden="true" />
                  Files
                  {attachmentCount > 0 ? <span className="font-normal text-mute">{attachmentCount}</span> : null}
                </Button>
              ) : null}
              <ChatMenu
                chatFontSize={chatFontSize}
                onChatFontSizeChange={setChatFontSize}
                agent={
                  isAgent && agentMember && onMemberUpdated
                    ? {
                        orgId: organizationId ?? "",
                        member: agentMember,
                        providers: bootstrap.providers,
                        onMemberUpdated,
                        goalMode,
                        reasoning,
                      }
                    : undefined
                }
                approval={
                  !isAgent && onOrgShellApprovalModeChange
                    ? { value: orgShellApprovalMode, onChange: onOrgShellApprovalModeChange }
                    : undefined
                }
                edit={
                  isAgent
                    ? onOpenAgentEditor && { label: `Edit ${conversation.name}`, onClick: onOpenAgentEditor }
                    : currentChannel && { label: "Edit channel", href: "/settings/organization?tab=channels" }
                }
                phoneItems={
                  currentChannel || attachmentCount > 0 ? (
                    <>
                      {currentChannel ? (
                        <MenuItem icon={<Users />} onClick={() => showPanel("people")}>
                          People
                        </MenuItem>
                      ) : null}
                      <MenuItem icon={<FileText />} onClick={() => showPanel("files")}>
                        Files
                      </MenuItem>
                    </>
                  ) : undefined
                }
                onActivity={() => showPanel("activity")}
                onRunDetails={openRunDetails}
                onTerminals={() => showPanel("terminals")}
                onSummarize={isReadOnly ? undefined : () => void runMenuCommand("summarize")}
                onClear={
                  isReadOnly
                    ? undefined
                    : () => {
                        setCommandError(undefined);
                        setConfirmingClear(true);
                      }
                }
              />
            </>
          }
        />

        <div data-chat-font-size={chatFontSize} className="relative flex min-h-0 flex-1 flex-col" aria-busy={Boolean(feed.archiving)}
          onDragOver={(event) => {
            if (isReadOnly || !event.dataTransfer.types.includes("Files")) return;
            event.preventDefault();
            setDragging(true);
          }}
          onDragLeave={(event) => {
            if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false);
          }}
          onDrop={(event) => {
            if (!dragging) return;
            event.preventDefault();
            setDragging(false);
            setDropped([...event.dataTransfer.files]);
          }}
        >
          {dragging ? (
            <p className="pointer-events-none absolute inset-3 z-30 grid place-items-center rounded-panel border-2 border-dashed border-accent bg-card/90 text-section text-accent-ink">
              Drop files to add them to your message
            </p>
          ) : null}
          <ChatMessageList ref={listRef} onScroll={handleScroll} className="px-3.5! md:px-6!">
            <div className="mx-auto flex min-h-full w-full max-w-200 flex-col justify-end">
              {feed.loading && feed.messages.length === 0 ? (
                <ListSkeleton variant="conversation" />
              ) : feed.messages.length > 0 ? (
                <div className="relative w-full shrink-0" style={{ height: `${messageVirtualizer.getTotalSize()}px` }}>
                  {virtualMessageRows.map((virtualRow) => {
                    const message = feed.messages[virtualRow.index];
                    if (!message) return null;
                    const day = message.createdAt && dayLabel(message.createdAt);
                    const before = feed.messages[virtualRow.index - 1]?.createdAt;
                    return (
                      <div
                        key={message.id}
                        data-index={virtualRow.index}
                        ref={messageVirtualizer.measureElement}
                        className={`absolute left-0 top-0 w-full rounded-bubble pb-1 transition-colors duration-700 ${message.id === foundId ? "bg-tint-strong" : ""}`}
                        style={{ transform: `translateY(${virtualRow.start}px)` }}
                      >
                        {day && (!before || dayLabel(before) !== day) ? <ListLine>{day}</ListLine> : null}
                        {message.id === newFromId ? <ListLine isNew>New</ListLine> : null}
                        {message.streamRunId && lastMessageByRun.get(message.streamRunId) === message.id
                          ? fallbackLine(message.streamRunId)
                          : null}
                        <ChatMessage
                          message={message}
                          organizationId={organizationId}
                          members={members}
                          onOpenTasksTab={openWork}
                          onNavigateChannel={handleNavigateChannel}
                          onOpenWorkflowRun={openWorkflowRunDrawer}
                          colorIndex={agentIndex(members, message.senderId ?? "")}
                          onReply={setReplyTo}
                          onEdit={isReadOnly ? undefined : editMessage}
                          selfId={bootstrap.auth.member?.id}
                          steps={
                            message.streamRunId && lastMessageByRun.get(message.streamRunId) === message.id
                              ? lineByRun.get(message.streamRunId)
                              : undefined
                          }
                        />
                      </div>
                    );
                  })}
                </div>
              ) : hasPrompts || typingLabel ? null : (
                <EmptyChat
                  conversation={conversation}
                  agents={listeners}
                  members={members}
                  onUsePrompt={isReadOnly ? undefined : prefillComposer}
                />
              )}
              {typingRuns.filter((run) => !lastMessageByRun.has(run.id)).map((run) => fallbackLine(run.id))}
              {/* A run that waits for you shows as its card, not as a working line. */}
              {typingLabel && !(feed.loading && feed.messages.length === 0) && !(hasPrompts && typingRuns.every((run) => run.status !== "running")) ? (
                <TypingIndicator
                  label={typingLabel}
                  typing={typingMembers}
                  members={members}
                  steps={workingSteps}
                  // A call can hide the chat. Then nobody sees the pictures, so none are taken.
                  organizationId={onCall && !chatOnCall ? undefined : organizationId}
                  onOpenDetails={openRunDetails}
                  startedAt={typingRuns[0].status === "running" ? typingStartedAt : undefined}
                  tokenUsage={typingTokenUsage}
                  changeSummary={liveChangeSummary}
                  onOpenChanges={openChangesTab}
                  onPause={pauseRun}
                />
              ) : null}
              {hasPrompts ? (
                <div className="space-y-2 py-2">
                  {approvalQueue(pendingThreadApprovals)}
                  {questionCard}
                </div>
              ) : null}
              <div ref={bottomRef} className="h-px shrink-0" />
            </div>
          </ChatMessageList>

          <div className="mx-auto flex w-full max-w-200 shrink-0 flex-col items-center gap-2 px-3.5 empty:hidden md:px-0">
            {showNewMessages ? (
              <Button kind="soft" size="xs" onClick={() => scrollToLatest("smooth")}>
                {newMessageCount === 1 ? "1 new message" : `${newMessageCount} new messages`}
              </Button>
            ) : null}
            {activeTerminals.length > 0 ? (
              <Button kind="soft" size="xs" onClick={() => showPanel("terminals")}>
                <Terminal aria-hidden="true" />
                {activeTerminals.length === 1 ? "1 command running" : `${activeTerminals.length} commands running`}
              </Button>
            ) : null}
            {feed.archiving ? (
              <Notice
                className="w-full"
                leading={<Loader2 className="size-5.5 shrink-0 text-mute motion-safe:animate-spin" aria-hidden="true" />}
                title={feed.archiving === "clear" ? "Clearing conversation" : "Summarizing conversation"}
                body="Working through the transcript. You can keep reading while it runs."
              />
            ) : null}
            {connectionCopy ? (
              <Notice
                className="w-full"
                icon={WifiOff}
                title={connectionCopy.title}
                body={connectionCopy.body}
                actions={
                  feed.connection === "offline" ? (
                    <Button size="sm" onClick={feed.reconnect}>
                      Connect again
                    </Button>
                  ) : undefined
                }
              />
            ) : null}
            {feed.error ? (
              <Notice
                kind="bad"
                className="w-full"
                leading={
                  feed.errorDetail?.agentId && failedAgentName ? (
                    <AgentFace name={failedAgentName} index={agentIndex(members, feed.errorDetail.agentId)} />
                  ) : undefined
                }
                title={
                  feed.errorDetail
                    ? `${failedAgentName ?? "The agent"} could not finish`
                    : "Something went wrong in this conversation"
                }
                body={feed.error}
                actions={
                  <>
                    {failureAction ? (
                      <Button kind="card" size="sm" href={failureAction.href}>
                        {failureAction.label}
                      </Button>
                    ) : null}
                    {retryMessage && !isReadOnly ? (
                      <Button size="sm" busy={retrying} disabled={Boolean(composerSendBlocked)} onClick={() => void sendAgain(retryMessage)}>
                        Try again
                      </Button>
                    ) : null}
                  </>
                }
                onDismiss={feed.dismissError}
              />
            ) : null}
            {[stopError, confirmingClear ? undefined : commandError].map((error) =>
              error ? <Notice key={error} kind="bad" className="w-full" title={error} /> : null,
            )}
          </div>
          <div className="mx-auto w-full max-w-206 shrink-0 pb-3">
            <ChatInput
              organizationId={organizationId}
              goalMode={goalMode}
              onGoalModeChange={onGoalModeChange}
              scheduleMode={scheduleMode}
              onScheduleModeChange={setScheduleMode}
              readOnly={isReadOnly}
              reasoning={reasoning}
              onCommand={handleComposerCommand}
              placeholder={
                isAgent
                  ? `Message ${conversation.name}, or type / for commands`
                  : `Message #${conversation.name}, or @ an agent`
              }
              prefill={composerPrefill}
              dropped={dropped}
              sendBlockedReason={composerSendBlocked}
              mentionSuggestions={mentionSuggestions}
              replyTo={replyTo}
              draftKey={replyDraftKey}
              onCancelReply={handleCancelReply}
              stoppableRunIds={stoppableRunIds}
              onStopRuns={stopRuns}
              onSend={handleSend}
            />
          </div>
        </div>
      </Card>

      {openPanel === "people" && currentChannel ? (
        <SidePanel title="People" onClose={closePanel}>
          <div className="-mx-4 shrink-0">
            <ChannelMembersTab
              key={currentThreadId ?? conversation.id}
              organizationId={organizationId}
              channel={{ ...currentChannel, memberIds: channelMemberIds }}
              members={members}
              onSaved={setChannelMemberIds}
            />
          </div>
          {organizationId ? (
            <div className="shrink-0">
              <CultureTab organizationId={organizationId} channelId={conversation.id} members={traceMembers} />
            </div>
          ) : null}
        </SidePanel>
      ) : openPanel === "work" ? (
        <SidePanel
          title="Work"
          onClose={closePanel}
          footer={
            <Button kind="soft" href="/workspace?view=tasks" className="w-full">
              Open the full board
            </Button>
          }
        >
          <RunningNow
            channels={channels}
            members={members}
            threadId={currentThreadId}
            runs={liveThreadRuns}
            onOpenRun={() => showPanel("run")}
            onOpenChat={openAgentChat}
          />
          {organizationId ? (
            <>
              <div className="shrink-0">
                <ChannelWorkflowsTab channelId={conversation.id} threadId={currentThreadId ?? conversation.id} />
              </div>
              <div className="shrink-0">
                <ChannelGoalsBoard
                  key={currentThreadId ?? conversation.id}
                  channelId={currentThreadId ?? conversation.id}
                  members={members}
                />
              </div>
            </>
          ) : null}
        </SidePanel>
      ) : openPanel === "files" ? (
        <SidePanel
          title="Files"
          onClose={closePanel}
          footer={<p className="text-small text-mute">Files that you or an agent add to the chat show here.</p>}
        >
          <FilesList messages={feed.messages} loading={feed.loading} organizationId={organizationId ?? ""} />
        </SidePanel>
      ) : openPanel === "activity" ? (
        <SidePanel title="Activity" onClose={closePanel}>
          <ActivityList
            activity={feed.activity}
            loading={feed.loading}
            members={members}
            approvals={approvalQueue(visibleApprovals.filter((approval) => !pendingThreadApprovals.includes(approval)))}
            onOpenTask={openWork}
          />
        </SidePanel>
      ) : openPanel === "run" ? (
        <SidePanel
          title="Run details"
          onClose={closePanel}
          width={`${Math.max(detailsWidth, 33)}%`}
          handle={<DragHandle side="right" onResize={setDetailsWidth} />}
        >
          <Segmented
            label="Run details view"
            className="w-full shrink-0"
            options={[
              { value: "Thinking trace", label: "Steps" },
              { value: "Changes", label: changedFiles > 0 ? `Changes ${changedFiles}` : "Changes" },
            ]}
            value={detailsTab}
            onChange={setDetailsTab}
          />
          {/* The trace scrolls the parent of this element: the body of the panel. */}
          <div data-chat-font-size={chatFontSize} className="shrink-0">
            {detailsTab === "Thinking trace" ? (
              <ReasoningTracePanel
                key={currentThreadId ?? conversation.id}
                organizationId={organizationId}
                threadId={currentThreadId}
                conversationName={conversation.name}
                conversationType={conversation.type}
                members={traceMembers}
                liveSteps={traceSteps}
                autoScroll={traceAutoScroll}
                startedAt={traceStartedAt}
              />
            ) : (
              <ChangesTab steps={traceSteps} />
            )}
          </div>
        </SidePanel>
      ) : null}

      <TerminalDrawer
        isOpen={openPanel === "terminals"}
        onClose={closePanel}
        jobs={activeTerminals}
        organizationId={organizationId ?? ""}
      />
      <ConfirmDialog
        isOpen={confirmingClear}
        onClose={() => {
          if (!feed.archiving) {
            setConfirmingClear(false);
            setCommandError(undefined);
          }
        }}
        title="Clear conversation"
        message="Older messages are summarized into one archive note and hidden from the thread. This can't be undone."
        errorMessage={commandError}
        confirmLabel="Clear"
        busy={feed.archiving === "clear"}
        onConfirm={() => runMenuCommand("clear")}
      />
    </>
  );
}
