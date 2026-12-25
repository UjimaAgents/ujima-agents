"use client";

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { GripVertical, MessageSquare } from "lucide-react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import {
  getDirectMessageThreadId,
  SocketEventNames,
  type ApprovalRequest,
  type RunState,
} from "@ujima/shared/browser";
import { WorkspaceSidebar } from "./workspace-sidebar";
import { normalizeOrgShellApprovalMode, type ShellApprovalMode } from "@ujima/shared/browser";
import { ChannelView } from "./channel-view";
import { ChannelGoalsBoard } from "./channel-goals-board";
import { WorkspaceTasksView } from "./tasks/workspace-tasks-view";
import { WorkflowsList } from "@/features/workflows/workflows-list";
import { WorkspaceTabBar, type WorkspaceTabItem } from "./workspace-tab-bar";
import { GlobalApprovalIndicator } from "./global-approval-indicator";
import { WorkflowRunsIndicator } from "@/features/workflows/workflow-runs-indicator";
import { WorkflowRunDrawer } from "@/features/workflows/workflow-run-drawer";
import { useWorkflowApprovalsLive } from "../use-workflow-approvals";
import { CommandPalette, type SearchResult } from "@/components/ui/command-palette";
import {
  BootstrapResponseSchema,
  MessageSearchResponseSchema,
  type BootstrapResponse,
} from "@ujima/api-schema";
import {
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

export const WORKSPACE_MAIN_GRID_TRANSITION =
  "transition-[grid-template-columns] duration-300 ease-out motion-reduce:transition-none motion-reduce:duration-0";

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

export function WorkspaceShell(props: {
  bootstrap: BootstrapResponse;
  rolePresets: RolePresetTemplate[];
  teamSettings: WorkspaceTeamSettings;
  /** A page with its own route, such as a workflow. */
  children: React.ReactNode;
}) {
  const { bootstrap } = props;
  const onWorkspaceRoute = usePathname() === "/workspace";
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
  /** The text the search palette opens with, or null while it is closed. */
  const [paletteQuery, setPaletteQuery] = useState<string | null>(null);
  const sidebarWidth = useWorkspaceStore((state) => state.sidebarWidth);
  const showDetails = useWorkspaceStore((state) => state.showDetails);
  const selected = useWorkspaceStore((state) => state.selectedConversation);
  const channels = useWorkspaceStore((state) => state.channels);
  const members = useWorkspaceStore((state) => state.members);
  const openCreateModal = useWorkspaceStore((state) => state.openCreateModal);
  const agentColorIndexById = useMemo(
    () => new Map(members.filter((member) => member.kind === "agent").map((member, index) => [member.id, index])),
    [members],
  );
  const memberActivity = useWorkspaceStore((state) => state.memberActivity);
  const globalActiveRuns = useWorkspaceStore((state) => state.globalActiveRuns);
  const conversationUnreadCounts = useWorkspaceStore((state) => state.conversationUnreadCounts);
  const {
    setSidebarWidth,
    setShowDetails,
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
      setSidebarWidth: state.setSidebarWidth,
      setShowDetails: state.setShowDetails,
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

  const workspaceTasksActive = searchParams.get("view") === "tasks";
  const workspaceWorkflowsActive = searchParams.get("view") === "workflows";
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
  const activeConversation =
    workspaceTasksActive || workspaceWorkflowsActive || !onWorkspaceRoute ? undefined : resolvedSelected;
  useEffect(() => {
    activeConversationRef.current = activeConversation;
    // Back, Forward and deep links change the URL without a click.
    if (activeConversation) setSelectedConversation(activeConversation);
  }, [activeConversation, setSelectedConversation]);

  // ---------- Notion Top Tab Bar state ----------
  const [openTabs, setOpenTabs] = useState<WorkspaceTabItem[]>(() => {
    const list: WorkspaceTabItem[] = [];
    if (workspaceWorkflowsActive) {
      list.push({ id: "view:workflows", type: "workflows", title: "Workflows", targetId: "workflows" });
    }
    if (workspaceTasksActive) {
      list.push({ id: "view:tasks", type: "tasks", title: "Tasks", targetId: "tasks" });
    }
    if (resolvedSelected) {
      list.push({
        id: `${resolvedSelected.type}:${resolvedSelected.id}`,
        type: resolvedSelected.type === "channel" ? "channel" : "agent",
        title: resolvedSelected.name,
        targetId: resolvedSelected.id,
        conversation: resolvedSelected,
      });
    }
    if (list.length === 0) {
      list.push({ id: "view:tasks", type: "tasks", title: "Tasks", targetId: "tasks" });
    }
    return list;
  });

  const activeTabId = useMemo(() => {
    if (workspaceWorkflowsActive) return "view:workflows";
    if (workspaceTasksActive) return "view:tasks";
    if (activeConversation) return `${activeConversation.type}:${activeConversation.id}`;
    return openTabs[0]?.id ?? "view:tasks";
  }, [workspaceWorkflowsActive, workspaceTasksActive, activeConversation, openTabs]);

  // Native-history navigation counters for < > buttons
  const [navPast, setNavPast] = useState(0);
  const [navFuture, setNavFuture] = useState(0);
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false);

  const navigateTo = useCallback((target: SelectedConversation | "tasks" | "workflows") => {
    setNavPast((p) => p + 1);
    setNavFuture(0);
    // Native history, not router.push: the page's server work must not run again
    // for a switch the client can already show. Next.js keeps useSearchParams in sync.
    const search = workspaceSearch(window.location.search, target);
    if (onWorkspaceRoute) window.history.pushState(null, "", search);
    else router.push(`/workspace${search}`);
  }, [onWorkspaceRoute, router]);

  // Persist the open-tab working set across reloads (per organization)
  const tabsStorageKey = `workspaceTabs:v1:${bootstrap.organization?.id ?? "none"}`;
  const tabsHydratedRef = useRef(false);
  useEffect(() => {
    let raf = 0;
    // Restore after hydration commit (pre-paint) so server HTML and first
    // client render stay identical — persisted tabs merge in right after.
    raf = requestAnimationFrame(() => {
      try {
        const raw = window.localStorage.getItem(tabsStorageKey);
        if (raw) {
          const parsed = JSON.parse(raw) as WorkspaceTabItem[];
          if (Array.isArray(parsed) && parsed.length > 0) {
            setOpenTabs((prev) => {
              const merged = [...prev];
              for (const tab of parsed) {
                if (!merged.some((t) => t.id === tab.id)) merged.push(tab);
              }
              return merged;
            });
          }
        }
      } catch {
        /* ignore malformed persisted state */
      }
      tabsHydratedRef.current = true;
    });
    return () => cancelAnimationFrame(raf);
  }, [tabsStorageKey]);
  useEffect(() => {
    if (!tabsHydratedRef.current) return;
    try {
      window.localStorage.setItem(tabsStorageKey, JSON.stringify(openTabs));
    } catch {
      /* ignore quota errors */
    }
  }, [openTabs, tabsStorageKey]);

  const handleSelect = useCallback(
    (conversation: SelectedConversation) => {
      setSelectedConversation(conversation);
      setMobileSidebarOpen(false);
      const tabId = `${conversation.type}:${conversation.id}`;

      setOpenTabs((prev) => {
        if (prev.some((t) => t.id === tabId)) {
          return prev.map((t) => (t.id === tabId ? { ...t, title: conversation.name, conversation } : t));
        }
        return [
          ...prev,
          {
            id: tabId,
            type: conversation.type === "channel" ? "channel" : "agent",
            title: conversation.name,
            targetId: conversation.id,
            conversation,
          },
        ];
      });

      navigateTo(conversation);
    },
    [navigateTo, setSelectedConversation]
  );

  const handleOpenTasks = useCallback(() => {
    const tabId = "view:tasks";
    setOpenTabs((prev) => {
      if (prev.some((t) => t.id === tabId)) return prev;
      return [...prev, { id: tabId, type: "tasks", title: "Tasks", targetId: "tasks" }];
    });

    navigateTo("tasks");
  }, [navigateTo]);

  const handleOpenWorkflows = useCallback(() => {
    const tabId = "view:workflows";
    setOpenTabs((prev) => {
      if (prev.some((t) => t.id === tabId)) return prev;
      return [...prev, { id: tabId, type: "workflows", title: "Workflows", targetId: "workflows" }];
    });

    navigateTo("workflows");
  }, [navigateTo]);

  const handleNavigateBack = useCallback(() => {
    if (navPast <= 0) return;
    setNavPast((p) => p - 1);
    setNavFuture((f) => f + 1);
    router.back();
  }, [navPast, router]);

  const handleNavigateForward = useCallback(() => {
    if (navFuture <= 0) return;
    setNavFuture((f) => f - 1);
    setNavPast((p) => p + 1);
    router.forward();
  }, [navFuture, router]);

  const handleSelectTabItem = useCallback(
    (tab: WorkspaceTabItem) => {
      if (tab.type === "workflows") {
        handleOpenWorkflows();
      } else if (tab.type === "tasks") {
        handleOpenTasks();
      } else if (tab.conversation) {
        handleSelect(tab.conversation);
      } else if (tab.targetId && tab.type === "channel") {
        const ch = channels.find((c) => c.id === tab.targetId);
        if (ch) handleSelect({ type: "channel", id: ch.id, name: ch.name });
      } else if (tab.targetId && tab.type === "agent") {
        const ag = members.find((m) => m.id === tab.targetId);
        if (ag) handleSelect({ type: "agent", id: ag.id, name: ag.name });
      }
    },
    [channels, handleOpenTasks, handleOpenWorkflows, handleSelect, members]
  );

  const handleCloseTabItem = useCallback(
    (tabId: string) => {
      setOpenTabs((prev) => {
        if (prev.length <= 1) return prev;
        const next = prev.filter((t) => t.id !== tabId);
        if (tabId === activeTabId && next.length > 0) {
          const fallback = next[next.length - 1];
          setTimeout(() => handleSelectTabItem(fallback), 0);
        }
        return next;
      });
    },
    [activeTabId, handleSelectTabItem]
  );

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
    const conversationName = workspaceWorkflowsActive
      ? "Workflows"
      : workspaceTasksActive
      ? "Tasks"
      : activeConversation?.name?.trim();
    document.title = conversationName
      ? `Ujima Agents - ${conversationName}`
      : "Ujima Agents";
  }, [activeConversation?.id, activeConversation?.name, activeConversation?.type, workspaceTasksActive, workspaceWorkflowsActive]);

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
        setPaletteQuery((query) => (query === null ? "" : null));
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
        label: ch.name,
        subtitle: `${ch.memberIds?.length ?? 0} members`,
        onSelect: () => handleSelect({ type: "channel", id: ch.id, name: ch.name }),
      });
    }
    for (const m of members) {
      if (m.kind === "agent") {
        results.push({
          id: `agent:${m.id}`,
          type: "agent",
          label: m.name,
          subtitle: m.roleName ?? "Agent",
          onSelect: () => handleSelect({ type: "agent", id: m.id, name: m.name }),
        });
      }
    }
    return results;
  }, [channels, members, handleSelect]);

  const searchMessages = useCallback(
    async (query: string, signal: AbortSignal) => {
      if (!organizationId || !currentMemberId) return [];
      const params = new URLSearchParams({ organizationId, query });
      const body = await clientFetchJson<unknown>(`/api/messages/search?${params}`, { signal }, "Unable to search messages.");
      return MessageSearchResponseSchema.parse(body).messages.flatMap((message): SearchResult[] => {
        const conversation = threadConversation(message.threadId, currentMemberId, { channels, members });
        if (!conversation) return [];
        const sender = members.find((member) => member.id === message.senderId)?.name ?? message.senderId;
        return [{
          id: `message:${message.id}`,
          type: "message",
          label: message.snippet,
          subtitle: `${sender} in ${conversation.name}, ${new Date(message.createdAt).toLocaleDateString()}`,
          onSelect: () => handleSelect(conversation),
        }];
      });
    },
    [channels, currentMemberId, handleSelect, members, organizationId],
  );

  return (
    <div className="relative flex h-full min-h-0">
      <div
        className={`shrink-0 flex-col overflow-hidden border-r border-zinc-200 bg-zinc-50 dark:border-zinc-800 dark:bg-zinc-950 ${
          mobileSidebarOpen
            ? "absolute inset-y-0 left-0 z-40 flex w-[85vw] max-w-xs shadow-2xl"
            : "hidden"
        } md:relative md:z-auto md:flex md:h-full md:max-w-none md:shadow-none md:w-[var(--sidebar-w)]`}
        style={{ "--sidebar-w": `${sidebarWidth}%` } as React.CSSProperties}
      >
        <WorkspaceSidebar
          bootstrap={bootstrap}
          rolePresets={props.rolePresets}
          teamSettings={teamSettings}
          goalMode={goalMode}
          channels={channels}
          members={members}
          memberActivity={memberActivity}
          globalActiveRuns={globalActiveRuns}
          selected={activeConversation}
          tasksActive={workspaceTasksActive}
          workflowsActive={workspaceWorkflowsActive}
          agentEditorTargetId={agentEditorTargetId}
          conversationUnreadCounts={conversationUnreadCounts}
          onSelect={handleSelect}
          onOpenTasks={handleOpenTasks}
          onOpenWorkflows={handleOpenWorkflows}
          onSearchMessages={setPaletteQuery}
          onCreateChannel={handleCreateChannel}
          onCreateAgent={handleCreateAgent}
          onUpdateAgent={handleUpdateAgent}
          onAgentEditorHandled={() => setAgentEditorTargetId(null)}
        />
      </div>
      {mobileSidebarOpen ? (
        <div
          className="absolute inset-0 z-30 bg-zinc-950/40 backdrop-blur-sm md:hidden"
          onClick={() => setMobileSidebarOpen(false)}
          aria-hidden="true"
        />
      ) : null}
      <DragHandle onResize={setSidebarWidth} />
      <main className="flex h-full min-w-0 flex-1 flex-col overflow-hidden bg-white dark:bg-[#09090b]">
        {/* Notion/Ramp HQ Top Workspace Tab Bar */}
        <WorkspaceTabBar
          openTabs={openTabs}
          activeTabId={activeTabId}
          onSelectTab={handleSelectTabItem}
          onCloseTab={handleCloseTabItem}
          onNewTab={() => setPaletteQuery("")}
          onNavigateBack={handleNavigateBack}
          onNavigateForward={handleNavigateForward}
          canNavigateBack={navPast > 0}
          canNavigateForward={navFuture > 0}
          showDetails={showDetails}
          onToggleDetails={
            activeConversation
              ? () => setShowDetails(!showDetails, { userIntent: true })
              : undefined
          }
          onToggleSidebar={() => setMobileSidebarOpen(true)}
          agentColorIndexById={agentColorIndexById}
        />

        {liveProblem ? (
          <div
            className="absolute left-1/2 top-14 z-30 -translate-x-1/2 rounded-md bg-amber-100 px-3 py-2 text-xs text-amber-900 shadow dark:bg-amber-950 dark:text-amber-100"
            role="status"
          >
            {liveProblem}
          </div>
        ) : null}

        <div className="flex min-w-0 flex-1 flex-col overflow-hidden relative">
          {!onWorkspaceRoute ? (
            props.children
          ) : workspaceWorkflowsActive ? (
            <div className="h-full overflow-y-auto bg-white dark:bg-zinc-950">
              <div className="mx-auto max-w-5xl p-6">
                <WorkflowsList />
              </div>
            </div>
          ) : workspaceTasksActive ? (
            <WorkspaceTasksView key="workspace-goals" members={members} selfMemberId={bootstrap.auth.member?.id} />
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
      </main>
      {paletteQuery === null ? null : (
        <CommandPalette
          results={searchResults}
          searchMessages={searchMessages}
          initialQuery={paletteQuery}
          onClose={() => setPaletteQuery(null)}
        />
      )}
      {organizationId && currentMemberId ? (
        <GlobalApprovalIndicator
          organizationId={organizationId}
          currentMemberId={currentMemberId}
          onOpenConversation={handleSelect}
        />
      ) : null}
      {organizationId ? <WorkflowRunsIndicator /> : null}
      <WorkflowRunDrawer
        runId={workflowRunDrawerId}
        onClose={closeWorkflowRunDrawer}
      />
    </div>
  );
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
      className="relative hidden w-1 shrink-0 cursor-col-resize touch-none bg-transparent transition-colors hover:bg-violet-500/20 group md:block"
      data-side={side}
      onPointerDown={onPointerDown}
    >
      <div className="absolute inset-y-0 -left-1 -right-1" />
      <GripVertical className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 h-5 w-5 text-zinc-300 opacity-0 group-hover:opacity-100 transition-opacity dark:text-zinc-600" />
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
    <div className="flex h-full flex-col items-center justify-center px-6 text-center">
      <div className="flex h-14 w-14 items-center justify-center rounded-2xl border border-zinc-200 bg-zinc-50 dark:border-zinc-800 dark:bg-zinc-900">
        <MessageSquare className="h-7 w-7 text-zinc-400" />
      </div>
      <h3 className="mt-4 text-sm font-semibold text-zinc-900 dark:text-white">
        {workspaceEmpty ? "Add your first agent" : "No conversation selected"}
      </h3>
      <p className="mt-1 max-w-sm text-xs text-zinc-500">
        {workspaceEmpty
          ? "Agents reply when you message or @mention them."
          : "Pick a channel or agent on the left."}
      </p>
      {workspaceEmpty ? (
        <div className="mt-5 flex items-center gap-3">
          <button
            type="button"
            onClick={onAddAgent}
            className="inline-flex h-8 items-center rounded-lg bg-violet-600 px-3 text-xs font-semibold text-white transition hover:bg-violet-700"
          >
            Add agent
          </button>
          <button
            type="button"
            onClick={onCreateChannel}
            className="inline-flex h-8 items-center rounded-lg border border-zinc-200 px-3 text-xs font-medium text-zinc-700 transition hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-900"
          >
            Create channel
          </button>
        </div>
      ) : null}
    </div>
  );
}
