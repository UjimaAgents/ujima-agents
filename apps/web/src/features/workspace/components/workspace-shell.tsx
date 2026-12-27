"use client";

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { Hash } from "lucide-react";
import { redirect, usePathname, useRouter, useSearchParams } from "next/navigation";
import {
  getDirectMessageThreadId,
  SocketEventNames,
  type ApprovalRequest,
  type RunState,
} from "@ujima/shared/browser";
import { WorkspaceSidebar, type WorkspaceView } from "./workspace-sidebar";
import { normalizeOrgShellApprovalMode, type ShellApprovalMode } from "@ujima/shared/browser";
import { ChannelView } from "./channel-view";
import { WorkspaceTasksView } from "./tasks/workspace-tasks-view";
import { WorkspaceHistory, HistoryButtons } from "./history-buttons";
import { CallSignIn } from "@/features/calls/voice-offers";
import { QuestionsView, useQuestionAlerts, useQuestions } from "./questions-view";
import { WorkflowRunDrawer } from "@/features/workflows/workflow-run-drawer";
import { useWorkflowApprovalsLive } from "../use-workflow-approvals";
import { CommandPalette, type SearchResult } from "@/components/ui/command-palette";
import { AgentFace, MemberFace, agentIndex } from "@/components/ui/agent-face";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { AppFrame, Card, PageHeader } from "@/components/ui/frame";
import { Notice } from "@/components/ui/notice";
import { Tile } from "@/components/ui/parts";
import {
  BootstrapResponseSchema,
  MessageSearchResponseSchema,
  type BootstrapResponse,
} from "@ujima/api-schema";
import {
  chatStorageKey,
  workspaceLocationSearch,
  resolveSelectedConversationFromSearchParams,
  workspaceSearch,
} from "../conversation-routing";
import { isWorkspaceEmpty, resolveDefaultConversation } from "../workspace-channels";
import type { SelectedConversation, WorkspaceRoleInput } from "../types";
import { normalizeConversationSelection, useWorkspaceStore } from "../workspace-store";
import type { RolePresetTemplate } from "../../onboarding/types";
import { runStatusToActivityState } from "../activity-state";
import {
  goalModePreferenceKey,
  readGoalModePreference,
  writeGoalModePreference,
} from "../goal-mode";
import {
  isRunEvent,
  subscribeWorkspaceLiveEvents,
  subscribeWorkspaceReady,
  useWorkspaceLiveStream,
} from "../live-events";
import { createLiveLoader } from "../live-loader";
import { approvalConversation, threadConversation, unreadConversationId } from "../notification-events";
import { clientFetchJson, clientFetchVoid } from "@/lib/client-api";

import { useShallow } from "zustand/react/shallow";

declare global {
  interface Window {
    /** Not in every browser, and not in this TypeScript version. */
    navigation?: EventTarget & { canGoBack: boolean; canGoForward: boolean };
  }
}

type WorkspaceChannel = BootstrapResponse["channels"][number];
type WorkspaceMember = BootstrapResponse["members"][number];
interface WorkspaceTeamRole {
  id?: string;
  name: string;
  title: string;
  description: string;
  kind: string;
  provider?: string;
  model?: string;
  workspaceScopes: string[];
  tools: string[];
  withheldTools?: string[];
  channels: string[];
  skills: string[];
}
type WorkspaceTeamSettings = {
  workspace?: { root: string; roleScopes?: Record<string, string[]> };
  agents: { name: string; roleName: string; personalityName: string; kind: string }[];
  roles: WorkspaceTeamRole[];
  tools?: Record<string, { id: string; name?: string; description?: string }>;
  policies?: {
    requireApprovalForWrites: boolean;
    shellApprovalMode: ShellApprovalMode;
    workspaceBoundaryMode: string;
  };
} | null;

// Layouts don't receive searchParams. Read the requested chat before leaving it.
export function WorkspaceLoginRedirect() {
  return redirect(`/login${workspaceLocationSearch(useSearchParams())}`);
}

export function WorkspaceShell(props: {
  bootstrap: BootstrapResponse;
  rolePresets: RolePresetTemplate[];
  teamSettings: WorkspaceTeamSettings;
  /** A page with its own route, such as a workflow. */
  children: React.ReactNode;
}) {
  const { bootstrap } = props;
  const pathname = usePathname();
  const onWorkspaceRoute = pathname === "/workspace";
  const organizationId = bootstrap.organization?.id;
  useWorkflowApprovalsLive();
  const workflowRunDrawerId = useWorkspaceStore((s) => s.workflowRunDrawerId);
  const closeWorkflowRunDrawer = useWorkspaceStore((s) => s.closeWorkflowRunDrawer);
  const router = useRouter();
  const searchParams = useSearchParams();
  const [teamSettings, setTeamSettings] = useState(props.teamSettings);
  const [agentEditorTargetId, setAgentEditorTargetId] = useState<string | null>(null);
  const [goalMode, setGoalMode] = useState(false);
  const [orgShellApprovalMode, setOrgShellApprovalMode] = useState(
    normalizeOrgShellApprovalMode(props.teamSettings?.policies ?? {}),
  );
  const [prevPropsTeamSettings, setPrevPropsTeamSettings] = useState(props.teamSettings);
  if (props.teamSettings !== prevPropsTeamSettings) {
    setPrevPropsTeamSettings(props.teamSettings);
    setTeamSettings(props.teamSettings);
    setOrgShellApprovalMode(normalizeOrgShellApprovalMode(props.teamSettings?.policies ?? {}));
  }
  const [paletteOpen, setPaletteOpen] = useState(false);
  /** Null until the owner drags the handle. */
  const [navPercent, setNavPercent] = useState<number | null>(null);
  /** On a phone: the list is shown instead of the page. */
  const [navOpen, setNavOpen] = useState(false);
  const selected = useWorkspaceStore((state) => state.selectedConversation);
  const channels = useWorkspaceStore((state) => state.channels);
  const members = useWorkspaceStore((state) => state.members);
  const openCreateModal = useWorkspaceStore((state) => state.openCreateModal);
  const conversationUnreadCounts = useWorkspaceStore((state) => state.conversationUnreadCounts);
  const {
    syncWorkspace,
    replaceConversationUnreadCounts,
    setSelectedConversation,
    appendChannel,
    appendMember,
    clearConversationUnreadCount,
    incrementConversationUnreadCount,
    setMemberActivity,
    upsertGlobalActiveRun,
    setPendingApprovals,
    trackApproval,
    hydrateClientPersisted,
  } = useWorkspaceStore(
    useShallow((state) => ({
      syncWorkspace: state.syncWorkspace,
      replaceConversationUnreadCounts: state.replaceConversationUnreadCounts,
      setSelectedConversation: state.setSelectedConversation,
      appendChannel: state.appendChannel,
      appendMember: state.appendMember,
      clearConversationUnreadCount: state.clearConversationUnreadCount,
      incrementConversationUnreadCount: state.incrementConversationUnreadCount,
      setMemberActivity: state.setMemberActivity,
      upsertGlobalActiveRun: state.upsertGlobalActiveRun,
      setPendingApprovals: state.setPendingApprovals,
      trackApproval: state.trackApproval,
      hydrateClientPersisted: state.hydrateClientPersisted,
    }))
  );
  const seenApprovalNotifications = useRef(new Set<string>());
  const goalModeSyncing = useRef(false);
  const activeConversationRef = useRef<SelectedConversation | undefined>(undefined);
  const membersRef = useRef(members);
  const channelsRef = useRef(bootstrap.channels);

  useEffect(() => {
    hydrateClientPersisted();
  }, [hydrateClientPersisted]);

  useEffect(() => {
    membersRef.current = members;
  }, [members]);

  // The page's bootstrap is only as fresh as the last page load; the store
  // follows live changes, but is empty until the first effect fills it.
  const liveChannels = channels.length > 0 ? channels : bootstrap.channels;
  const liveMembers = members.length > 0 ? members : bootstrap.members;
  useEffect(() => {
    channelsRef.current = liveChannels;
  }, [liveChannels]);

  const requestedView = onWorkspaceRoute ? searchParams.get("view") : null;
  const view: WorkspaceView | undefined =
    pathname.startsWith("/workflows") || requestedView === "workflows"
      ? "workflows"
      : requestedView === "tasks" || requestedView === "questions"
        ? requestedView
        : undefined;
  // Old links open the workflows page.
  useEffect(() => {
    if (requestedView === "workflows") router.replace("/workflows");
  }, [requestedView, router]);
  // A URL that names no conversation always shows the one this page opened with,
  // so Back returns to it.
  const [openedWith] = useState(selected);
  const resolved =
    resolveSelectedConversationFromSearchParams(searchParams, {
      channels: liveChannels,
      members: liveMembers,
    }) ??
    normalizeConversationSelection(openedWith, liveChannels, liveMembers) ??
    resolveDefaultConversation(liveChannels);
  const { type: resolvedType, id: resolvedId, name: resolvedName = "" } = resolved ?? {};
  // Keep one identity while channels and members change: a new one reloads the conversation.
  const resolvedSelected = useMemo<SelectedConversation | undefined>(
    () =>
      resolvedType && resolvedId
        ? { type: resolvedType, id: resolvedId, name: resolvedName }
        : undefined,
    [resolvedType, resolvedId, resolvedName],
  );
  const chatKey = chatStorageKey(bootstrap);
  const activeConversation = view || !onWorkspaceRoute ? undefined : resolvedSelected;
  useEffect(() => {
    activeConversationRef.current = activeConversation;
    // Back, Forward and deep links change the URL without a click.
    if (!activeConversation) return;
    setSelectedConversation(activeConversation);
    try {
      sessionStorage.setItem(chatKey, workspaceSearch("", activeConversation));
    } catch {
      // Storage is optional. The chat URL still works on its own.
    }
  }, [activeConversation, chatKey, setSelectedConversation]);

  const navigateTo = useCallback((target: SelectedConversation | "tasks" | "questions") => {
    // Native history, not router.push: the page's server work must not run again
    // for a switch the client can already show. Next.js keeps useSearchParams in sync.
    const search = workspaceSearch(window.location.search, target);
    if (onWorkspaceRoute) window.history.pushState(null, "", search);
    else router.push(`/workspace${search}`);
  }, [onWorkspaceRoute, router]);

  const handleSelect = useCallback(
    (conversation: SelectedConversation) => {
      setSelectedConversation(conversation);
      setNavOpen(false);
      navigateTo(conversation);
    },
    [navigateTo, setSelectedConversation],
  );

  const handleOpenView = useCallback(
    (target: WorkspaceView) => {
      setNavOpen(false);
      if (target === "workflows") router.push("/workflows");
      else navigateTo(target);
    },
    [navigateTo, router],
  );
  const openSearch = useCallback(() => setPaletteOpen(true), []);
  const handleAgentEditorHandled = useCallback(() => setAgentEditorTargetId(null), []);

  const goalModeKey = useMemo(
    () =>
      activeConversation
        ? goalModePreferenceKey(bootstrap.organization?.id, activeConversation.id)
        : null,
    [activeConversation, bootstrap.organization?.id],
  );

  useEffect(() => {
    if (!goalModeKey) return;
    goalModeSyncing.current = true;
    queueMicrotask(() => {
      setGoalMode(readGoalModePreference(goalModeKey));
    });
  }, [goalModeKey]);

  useEffect(() => {
    if (!goalModeKey) return;
    if (goalModeSyncing.current) {
      goalModeSyncing.current = false;
      return;
    }
    writeGoalModePreference(goalModeKey, goalMode);
  }, [goalMode, goalModeKey]);

  const handleOrgShellApprovalModeChange = useCallback(
    async (shellApprovalMode: ShellApprovalMode) => {
      const previous = orgShellApprovalMode;
      setOrgShellApprovalMode(shellApprovalMode);
      if (!organizationId) return;

      await clientFetchJson<unknown>(`/api/orgs/${encodeURIComponent(organizationId)}/policies`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          organizationId,
          shellApprovalMode,
        }),
      }, "Unable to update policies.").catch((error) => {
        setOrgShellApprovalMode(previous);
        throw error;
      });
    },
    [organizationId, orgShellApprovalMode],
  );

  const handleCreateChannel = useCallback(
    async (name: string) => {
      if (!organizationId) {
        throw new Error("Missing organization context for channel creation.");
      }
      const channel = await clientFetchJson<WorkspaceChannel>(`/api/orgs/${organizationId}/channels`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name }),
      }, "Unable to create channel.");
      appendChannel(channel);
      const created = { type: "channel" as const, id: channel.id, name: channel.name };
      handleSelect(created);
      return created;
    },
    [appendChannel, handleSelect, organizationId],
  );

  const refreshTeamSettings = useCallback(async () => {
    if (!organizationId) return;
    const settings = await clientFetchJson<WorkspaceTeamSettings>(
      `/api/settings/team?organizationId=${encodeURIComponent(organizationId)}`,
    ).catch(() => null);
    if (settings) setTeamSettings(settings);
  }, [organizationId]);

  const handleCreateAgent = useCallback(
    async (input: {
      name: string;
      roleName: string;
      channelIds: string[];
      llm: string;
      model: string;
      role: WorkspaceRoleInput;
    }) => {
      if (!organizationId) {
        throw new Error("Missing organization context for agent creation.");
      }
      const member = await clientFetchJson<WorkspaceMember>(`/api/orgs/${organizationId}/members`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...input,
          kind: "agent",
        }),
      }, "Unable to create agent.");
      appendMember(member);
      await refreshTeamSettings();
      return { type: "agent" as const, id: member.id, name: member.name };
    },
    [appendMember, organizationId, refreshTeamSettings],
  );

  const handleUpdateAgent = useCallback(
    async (input: {
      previousAgentId: string;
      previousRoleName: string;
      memberId: string;
      name: string;
      roleName: string;
      personalityName: string;
      channelIds: string[];
      llm: string;
      model: string;
      role: WorkspaceRoleInput;
    }) => {
      if (!organizationId) {
        throw new Error("Missing organization context for agent updates.");
      }
      const member = await clientFetchJson<WorkspaceMember>(
        `/api/orgs/${organizationId}/members/${input.memberId}`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            name: input.name,
            roleName: input.roleName,
            personalityName: input.personalityName,
            channelIds: input.channelIds,
            llm: input.llm,
            model: input.model,
            role: input.role,
          }),
        },
        "Unable to update agent.",
      );
      appendMember(member);
      await refreshTeamSettings();
      return member;
    },
    [appendMember, organizationId, refreshTeamSettings],
  );

  useLayoutEffect(() => {
    const conversationName = view
      ? { tasks: "Tasks", workflows: "Workflows", questions: "Questions" }[view]
      : activeConversation?.name?.trim();
    document.title = conversationName
      ? `Ujima Agents - ${conversationName}`
      : "Ujima Agents";
  }, [activeConversation?.id, activeConversation?.name, activeConversation?.type, view]);

  const applyBootstrap = useCallback(
    (snapshot: BootstrapResponse) => {
      membersRef.current = snapshot.members;
      syncWorkspace({
        channels: snapshot.channels,
        members: snapshot.members,
        conversationUnreadCounts: snapshot.conversationUnreadCounts,
        selectedConversation: activeConversationRef.current,
        globalActiveRuns: snapshot.activeRuns,
      });
      setPendingApprovals(snapshot.pendingApprovals);
      const openId = activeConversationRef.current?.id;
      replaceConversationUnreadCounts({
        ...snapshot.conversationUnreadCounts,
        ...(openId ? { [openId]: 0 } : {}),
      });
      for (const run of snapshot.activeRuns) {
        const member = snapshot.members.find((entry) => entry.id === run.agentId);
        const activity = runStatusToActivityState(run.status, member?.presence);
        if (activity) setMemberActivity(run.agentId, activity);
      }
    },
    [replaceConversationUnreadCounts, setMemberActivity, setPendingApprovals, syncWorkspace],
  );

  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key === "k") {
        e.preventDefault();
        setPaletteOpen((open) => !open);
      }
    };
    document.addEventListener("keydown", handler);
    return () => document.removeEventListener("keydown", handler);
  }, []);

  useEffect(() => {
    applyBootstrap(bootstrap);
  }, [applyBootstrap, bootstrap]);

  const currentMemberId = bootstrap.auth.member?.id;
  const liveProblem = useWorkspaceLiveStream(currentMemberId ? organizationId : undefined);

  useEffect(() => {
    if (!organizationId || !currentMemberId) return;
    const loader = createLiveLoader<{ run?: RunState; approval?: ApprovalRequest; unread?: string }>({
      load: async (signal) => {
        const body = await clientFetchJson<unknown>("/api/bootstrap", { signal });
        applyBootstrap(BootstrapResponseSchema.parse(body));
      },
      apply: ({ run, approval, unread }) => {
        if (approval) trackApproval(approval);
        // A snapshot loaded meanwhile may be older than this message: keep the badge.
        if (
          unread &&
          unread !== activeConversationRef.current?.id &&
          !useWorkspaceStore.getState().conversationUnreadCounts[unread]
        ) {
          incrementConversationUnreadCount(unread);
        }
        if (!run) return;
        updateRunActivity(run, membersRef.current, setMemberActivity);
        upsertGlobalActiveRun(run);
      },
      // The page keeps its last known state; the next connection loads again.
      onError: () => undefined,
    });
    const stopReady = subscribeWorkspaceReady(loader.load);
    const stopEvents = subscribeWorkspaceLiveEvents(({ event, payload }) => {
      const { run, approval, threadId } = payload as {
        run?: RunState;
        approval?: ApprovalRequest;
        threadId?: string;
      };
      if (isRunEvent(event) && run) {
        loader.receive({ run });
        return;
      }

      const openConversationId = activeConversationRef.current?.id;
      if (approval) {
        loader.receive({ approval: { ...approval, threadId: threadId ?? approval.threadId } });
        if (event !== SocketEventNames.approvalRequested) return;
        const conversation = approvalConversation(
          { threadId, requestedByMemberId: approval.requestedBy },
          currentMemberId,
          { channels: channelsRef.current, members: membersRef.current },
        );
        if (conversation?.id === openConversationId) return;
        if (seenApprovalNotifications.current.has(approval.id)) return;
        seenApprovalNotifications.current.add(approval.id);
        playApprovalSound();
        return;
      }

      const conversationId = unreadConversationId(event, payload, currentMemberId, channelsRef.current);
      if (!conversationId) return;
      if (activeConversationRef.current && conversationId === openConversationId) {
        clearConversationUnreadCount(conversationId);
        void markConversationRead(
          organizationId,
          getConversationThreadId(activeConversationRef.current, currentMemberId),
        );
      } else {
        incrementConversationUnreadCount(conversationId);
        loader.receive({ unread: conversationId });
      }
    });
    return () => {
      stopReady();
      stopEvents();
      loader.stop();
    };
  }, [
    applyBootstrap,
    clearConversationUnreadCount,
    currentMemberId,
    incrementConversationUnreadCount,
    organizationId,
    setMemberActivity,
    trackApproval,
    upsertGlobalActiveRun,
  ]);

  useEffect(() => {
    if (!organizationId || !bootstrap.auth.member || !activeConversation) return;
    clearConversationUnreadCount(activeConversation.id);
    void markConversationRead(
      organizationId,
      getConversationThreadId(activeConversation, bootstrap.auth.member.id),
    );
  }, [activeConversation, bootstrap.auth.member, clearConversationUnreadCount, organizationId]);

  const searchResults = useMemo(() => {
    const results: SearchResult[] = [];
    for (const ch of channels) {
      results.push({
        id: `channel:${ch.id}`,
        type: "channel",
        label: `#${ch.name}`,
        subtitle: [ch.topic, `${ch.memberIds?.length ?? 0} members`].filter(Boolean).join(", "),
        leading: <Tile icon={Hash} />,
        onSelect: () => handleSelect({ type: "channel", id: ch.id, name: ch.name }),
      });
    }
    for (const m of members) {
      if (m.kind === "agent") {
        results.push({
          id: `agent:${m.id}`,
          type: "agent",
          label: m.name,
          subtitle: teamSettings?.roles.find((role) => role.name === m.roleName)?.title ?? m.roleName,
          leading: <AgentFace name={m.name} index={agentIndex(members, m.id)} />,
          onSelect: () => handleSelect({ type: "agent", id: m.id, name: m.name }),
        });
      }
    }
    return results;
  }, [channels, members, teamSettings, handleSelect]);

  const searchMessages = useCallback(
    async (query: string, signal: AbortSignal) => {
      if (!organizationId || !currentMemberId) return [];
      const params = new URLSearchParams({ organizationId, query });
      const body = await clientFetchJson<unknown>(`/api/messages/search?${params}`, { signal }, "Unable to search messages.");
      return MessageSearchResponseSchema.parse(body).messages.flatMap((message): SearchResult[] => {
        const conversation = threadConversation(message.threadId, currentMemberId, { channels, members });
        if (!conversation) return [];
        const sender = members.find((member) => member.id === message.senderId);
        return [{
          id: `message:${message.id}`,
          type: "message",
          label: message.snippet,
          subtitle: `${sender?.name ?? message.senderId} in ${conversation.type === "channel" ? "#" : ""}${conversation.name}, ${new Date(message.createdAt).toLocaleDateString()}`,
          leading: sender ? <MemberFace member={sender} members={members} size={40} /> : undefined,
          onSelect: () => handleSelect(conversation),
        }];
      });
    },
    [channels, currentMemberId, handleSelect, members, organizationId],
  );

  const questions = useQuestions();
  useQuestionAlerts(questions, currentMemberId, handleSelect);
  const canGoBack = useSyncExternalStore(subscribeHistory, () => window.navigation?.canGoBack ?? true, () => false);
  const canGoForward = useSyncExternalStore(subscribeHistory, () => window.navigation?.canGoForward ?? true, () => false);
  const unreadElsewhere = Object.entries(conversationUnreadCounts)
    .reduce((sum, [id, count]) => (id === activeConversation?.id ? sum : sum + count), 0);
  const waiting = unreadElsewhere + (view === "questions" ? 0 : questions.length);
  const history = useMemo(
    () => ({
      canGoBack,
      canGoForward,
      goBack: () => router.back(),
      goForward: () => router.forward(),
      openNav: () => setNavOpen(true),
      waiting,
    }),
    [canGoBack, canGoForward, router, waiting],
  );

  return (
    <WorkspaceHistory.Provider value={history}>
      <AppFrame
        navLabel="Workspace"
        navWidth={navPercent === null ? undefined : `${navPercent}%`}
        phoneView={navOpen ? "nav" : "page"}
        handle={<DragHandle onResize={setNavPercent} />}
        nav={
          <WorkspaceSidebar
            bootstrap={bootstrap}
            rolePresets={props.rolePresets}
            teamSettings={teamSettings}
            selected={activeConversation}
            view={view}
            questions={questions}
            agentEditorTargetId={agentEditorTargetId}
            onSelect={handleSelect}
            onOpenView={handleOpenView}
            onSearch={openSearch}
            onCreateChannel={handleCreateChannel}
            onCreateAgent={handleCreateAgent}
            onUpdateAgent={handleUpdateAgent}
            onAgentEditorHandled={handleAgentEditorHandled}
          />
        }
      >
        <div className="flex min-w-0 flex-1 flex-col gap-3">
          {/* In the flow, so it covers no control. */}
          {liveProblem ? <Notice title={liveProblem} className="shrink-0 max-md:m-2" /> : null}
          <div className="flex min-h-0 flex-1 gap-3">
            {!onWorkspaceRoute ? (
              props.children
            ) : view === "workflows" ? null : view === "tasks" ? (
              <WorkspaceTasksView key="workspace-goals" members={members} selfMemberId={bootstrap.auth.member?.id} />
            ) : view === "questions" ? (
              <QuestionsView
                questions={questions}
                organizationId={organizationId}
                currentMemberId={currentMemberId ?? ""}
                onOpenConversation={handleSelect}
              />
            ) : activeConversation ? (
              <ChannelView
                key={`${activeConversation.type}:${activeConversation.id}`}
                bootstrap={bootstrap}
                conversation={activeConversation}
                channels={liveChannels}
                members={members}
                roles={teamSettings?.roles}
                live={!liveProblem}
                orgShellApprovalMode={orgShellApprovalMode}
                goalMode={goalMode}
                onGoalModeChange={setGoalMode}
                onSelectConversation={handleSelect}
                onMemberUpdated={appendMember}
                onOrgShellApprovalModeChange={handleOrgShellApprovalModeChange}
                onOpenAgentEditor={() => {
                  if (activeConversation.type === "agent") {
                    setAgentEditorTargetId(activeConversation.id);
                  }
                }}
              />
            ) : (
              <NoConversationSelected
                workspaceEmpty={isWorkspaceEmpty(channels, members)}
                onAddAgent={() => openCreateModal("agent")}
                onCreateChannel={() => openCreateModal("channel")}
              />
            )}
          </div>
        </div>
      </AppFrame>
      {paletteOpen ? (
        <CommandPalette results={searchResults} searchMessages={searchMessages} onClose={() => setPaletteOpen(false)} />
      ) : null}
      <CallSignIn />
      <WorkflowRunDrawer
        runId={workflowRunDrawerId}
        onClose={closeWorkflowRunDrawer}
      />
    </WorkspaceHistory.Provider>
  );
}

/** Where the browser can say whether there is a page to go to; elsewhere both buttons stay on. */
function subscribeHistory(notify: () => void) {
  // Next.js changes the URL inside an effect that may not update state at once.
  const later = () => queueMicrotask(notify);
  window.navigation?.addEventListener("currententrychange", later);
  return () => window.navigation?.removeEventListener("currententrychange", later);
}

export function DragHandle({
  side,
  onResize,
}: {
  side?: "left" | "right";
  onResize: (pct: number) => void;
}) {
  const dragging = useRef(false);
  const onMoveRef = useRef<((e: PointerEvent) => void) | null>(null);
  const onUpRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    return () => {
      if (onMoveRef.current) window.removeEventListener("pointermove", onMoveRef.current);
      if (onUpRef.current) {
        window.removeEventListener("pointerup", onUpRef.current);
        window.removeEventListener("pointercancel", onUpRef.current);
      }
    };
  }, []);

  const onPointerDown = useCallback(
    (event: React.PointerEvent) => {
      event.preventDefault();
      dragging.current = true;
      const handle = event.currentTarget as HTMLDivElement;
      const sidebar = handle.parentElement;
      const container = sidebar?.parentElement;
      if (!sidebar || !container) return;
      const pointerId = event.pointerId;
      handle.setPointerCapture(pointerId);
      document.body.style.cursor = "col-resize";
      document.body.style.userSelect = "none";

      const onMove = (e: PointerEvent) => {
        if (!dragging.current) return;
        const { left, right, width } = container.getBoundingClientRect();
        const rawPct =
          side === "right"
            ? ((right - e.clientX) / width) * 100
            : ((e.clientX - left) / width) * 100;
        const minPct = side === "right" ? 33 : 15;
        const pct = Math.max(minPct, Math.min(side === "right" ? 46 : 40, rawPct));
        onResize(pct);
      };

      const onUp = () => {
        dragging.current = false;
        document.body.style.cursor = "";
        document.body.style.userSelect = "";
        if (handle.hasPointerCapture(pointerId)) {
          handle.releasePointerCapture(pointerId);
        }
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
        window.removeEventListener("pointercancel", onUp);
        onMoveRef.current = null;
        onUpRef.current = null;
      };

      onMoveRef.current = onMove;
      onUpRef.current = onUp;

      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
      window.addEventListener("pointercancel", onUp);
    },
    [onResize, side],
  );

  return (
    <div
      className="relative z-10 -mx-0.5 hidden w-1 shrink-0 cursor-col-resize touch-none transition-colors hover:bg-tint-strong active:bg-tint-strong md:block"
      data-side={side}
      onPointerDown={onPointerDown}
    >
      <div className="absolute inset-y-0 -left-1 -right-1" />
    </div>
  );
}

function getConversationThreadId(conversation: SelectedConversation, currentMemberId: string): string {
  return conversation.type === "agent"
    ? getDirectMessageThreadId(currentMemberId, conversation.id)
    : conversation.id;
}

async function markConversationRead(organizationId: string, threadId: string): Promise<void> {
  await clientFetchVoid(
    `/api/conversations/${encodeURIComponent(threadId)}/read?organizationId=${encodeURIComponent(organizationId)}`,
    { method: "POST" },
  ).catch(() => undefined);
}

function updateRunActivity(
  run: Pick<RunState, "agentId" | "status">,
  members: WorkspaceMember[],
  setMemberActivity: (memberId: string, activity: "working" | "error" | "idle" | "online" | "offline" | "loading") => void,
): void {
  const member = members.find((entry) => entry.id === run.agentId);
  const activity = runStatusToActivityState(run.status, member?.presence);
  if (activity) {
    setMemberActivity(run.agentId, activity);
  }
}

function playApprovalSound(): void {
  if (typeof window === "undefined") return;
  const AudioContextCtor =
    typeof window !== "undefined"
      ? window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
      : undefined;
  if (!AudioContextCtor) return;
  try {
    const context = new AudioContextCtor();
    const oscillator = context.createOscillator();
    const gain = context.createGain();
    oscillator.type = "sine";
    oscillator.frequency.value = 880;
    gain.gain.value = 0.0001;
    oscillator.connect(gain);
    gain.connect(context.destination);
    oscillator.start();
    gain.gain.exponentialRampToValueAtTime(0.12, context.currentTime + 0.01);
    gain.gain.exponentialRampToValueAtTime(0.0001, context.currentTime + 0.18);
    oscillator.stop(context.currentTime + 0.2);
    void context.close().catch(() => undefined);
  } catch {
    // Ignore
  }
}

function NoConversationSelected({
  workspaceEmpty,
  onAddAgent,
  onCreateChannel,
}: {
  workspaceEmpty: boolean;
  onAddAgent: () => void;
  onCreateChannel: () => void;
}) {
  return (
    <Card>
      <PageHeader leading={<HistoryButtons />} title="Team" />
      <EmptyState
        picture={<AgentFace name="Agent" index={0} size={96} />}
        title={workspaceEmpty ? "Add your first agent" : "No conversation selected"}
        description={workspaceEmpty ? "Agents reply when you message or @mention them." : "Pick a channel or an agent on the left."}
        action={
          workspaceEmpty ? (
            <>
              <Button onClick={onAddAgent}>Add an agent</Button>
              <Button kind="soft" onClick={onCreateChannel}>
                Create a channel
              </Button>
            </>
          ) : undefined
        }
      />
    </Card>
  );
}
