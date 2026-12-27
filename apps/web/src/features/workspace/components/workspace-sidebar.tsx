"use client";

import { ChevronDown, ChevronRight, Folder, Columns3, Clock, LogOut, Moon, Plus, Search, Settings, Trash2, User, Workflow } from "lucide-react";
import type { BootstrapResponse } from "@ujima/api-schema";
import { listCustomRoleToolIds, slugifyMemberId } from "@ujima/shared";
import { useState, useMemo, useEffect, memo, useCallback } from "react";
import { useRouter } from "next/navigation";
import { useTheme } from "next-themes";
import { AgentFace, Logo, PersonFace, agentIndex } from "@/components/ui/agent-face";
import { IconButton } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { NavGroup, NavItem } from "@/components/ui/frame";
import { Menu, MenuItem, MenuLine } from "@/components/ui/menu";
import { Count, Toggle } from "@/components/ui/parts";
import type { CallTarget } from "@/features/calls/api";
import { MiniCall, useCallLine } from "@/features/calls/call-controls";
import { useCall } from "@/features/calls/call-store";
import { useRunningWorkflowCount } from "@/features/workflows/use-running-workflows";
import { APP_VERSION } from "@/lib/app-version";
import { clientFetchJson, clientFetchVoid } from "@/lib/client-api";
import type { CreateAgentHandler, UpdateAgentHandler } from "@/features/team/agent-mutations";
import type { SelectedConversation, WorkspaceRoleInput } from "../types";
import type { RolePresetTemplate } from "../../onboarding/types";
import { defaultModelForProvider } from "../../onboarding/types";
import { resolveMemberActivity, useWorkspaceStore } from "../workspace-store";
import { useFaceState } from "../hooks/use-face-state";
import { liveActivityTextForRuns } from "../live-activity-text";
import { AgentEditorModal } from "./sidebar/agent-editor-modal";
import { CreateAgentModal } from "./sidebar/create-agent-modal";
import { CreateChannelModal } from "./sidebar/create-channel-modal";
import { SidebarSectionEmpty } from "./sidebar/sidebar-section-empty";
import type { Question } from "./questions-view";
import { switchOrganization, switchToWorkspace, orgWorkspaceId } from "../switch-workspace";
import { visibleWorkspaceChannels } from "../workspace-channels";
import {
  WorkspaceCreateModal,
  type WorkspaceCreateSubmitInput,
} from "../../settings/organization/components/workspaces/workspace-create-modal";
import { createWorkspaceApi } from "../workspace-api";

export type WorkspaceView = "tasks" | "workflows" | "questions";

export interface WorkspaceSidebarProps {
  bootstrap: BootstrapResponse;
  rolePresets: RolePresetTemplate[];
  teamSettings: {
    agents: { name: string; roleName: string; personalityName: string; kind: string }[];
    roles: {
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
    }[];
    // Full org tool catalog (id → capability).
    tools?: Record<string, { id: string; name?: string; description?: string }>;
  } | null;
  agentEditorTargetId?: string | null;
  onAgentEditorHandled?: () => void;
  selected?: SelectedConversation;
  view?: WorkspaceView;
  questions: Question[];
  onOpenView: (view: WorkspaceView) => void;
  onSearch: () => void;
  onSelect: (conv: SelectedConversation) => void;
  onCreateChannel: (name: string) => Promise<SelectedConversation | null>;
  onCreateAgent: CreateAgentHandler;
  onUpdateAgent: UpdateAgentHandler;
}

export function slugifyRoleName(value: string) {
  return slugifyMemberId(value);
}

export function roleFromTemplate(
  template: RolePresetTemplate,
  instructions: string,
): WorkspaceRoleInput {
  return {
    id: template.name,
    name: template.name,
    title: template.title,
    description: template.description,
    instructions,
    kind: "agent",
    workspaceScopes: template.workspaceScopes,
    tools: template.tools ?? [],
    channels: ["general"],
    skills: template.skills ?? [],
  };
}

export function customRole(title: string, instructions: string): WorkspaceRoleInput {
  const name = slugifyRoleName(title) || "custom-agent";
  return {
    id: name,
    name,
    title: title.trim(),
    description: "",
    instructions: instructions.trim(),
    kind: "agent",
    workspaceScopes: ["."],
    tools: [],
    channels: ["general"],
    skills: [],
  };
}

export interface AgentEditorDraft {
  originalName: string;
  originalRoleName: string;
  memberId: string;
  name: string;
  roleName: string;
  personalityName: string;
  llm: string;
  model: string;
  title: string;
  description: string;
  /** Null until loaded: saving before that would erase the role's instructions. */
  instructions: string | null;
  workspaceScopes: string[];
  tools: string[];
  withheldTools: string[];
  channels: string[];
  skills: string[];
}

export function buildAgentEditorDraft({
  agent,
  teamSettings,
  rolePresets,
  channels,
}: {
  agent: BootstrapResponse["members"][number];
  teamSettings: WorkspaceSidebarProps["teamSettings"];
  rolePresets: RolePresetTemplate[];
  channels: BootstrapResponse["channels"];
}) {
  const role =
    teamSettings?.roles.find((item) => item.name === agent.roleName) ??
    rolePresets.find((item) => item.name === agent.roleName);
  const provider = role && "provider" in role ? role.provider : undefined;
  const model = role && "model" in role ? role.model : undefined;
  const personalityName =
    teamSettings?.agents.find((item) => item.name === agent.id)?.personalityName ??
    "direct";

  return {
    originalName: agent.name,
    originalRoleName: agent.roleName,
    memberId: agent.id,
    name: agent.name,
    roleName: agent.roleName,
    personalityName,
    llm: agent.llm ?? provider ?? "openai",
    model:
      agent.model ??
      model ??
      defaultModelForProvider(agent.llm ?? provider ?? "openai"),
    title: role?.title ?? agent.roleName,
    description: role?.description ?? "",
    instructions: null,
    workspaceScopes: role?.workspaceScopes ?? [],
    tools: listCustomRoleToolIds(role?.tools ?? []),
    withheldTools: (role && "withheldTools" in role && role.withheldTools) || [],
    channels: (role?.channels ?? ["general"])
      .map((channelName) => channels.find((channel) => channel.name === channelName)?.id)
      .filter((id): id is string => Boolean(id)),
    skills: role?.skills ?? [],
  } satisfies AgentEditorDraft;
}

export const PERSONALITY_OPTIONS = [
  { value: "direct", label: "Direct" },
  { value: "thoughtful", label: "Thoughtful" },
  { value: "precise", label: "Precise" },
  { value: "warm", label: "Warm" },
  { value: "skeptical", label: "Skeptical" },
  { value: "pragmatic", label: "Pragmatic" },
] as const;

export function listCsvValues(value: string) {
  return value
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
}

export function joinCsvValues(values: string[]) {
  return values.join(", ");
}

/** One line of plain text: Markdown signs would only be noise at this size. */
export function lastMessageLine(last: { senderId: string; text: string } | undefined, selfId: string | undefined): string {
  const text = last?.text
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/[*`#>|]+|~~|__/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return text ? `${last?.senderId === selfId ? "You: " : ""}${text}` : "Idle";
}

const callConversation = ({ agentId, channelId, name }: CallTarget): SelectedConversation =>
  agentId ? { type: "agent", id: agentId, name } : { type: "channel", id: channelId ?? "", name: name.replace("#", "") };

export const WorkspaceSidebar = memo(function WorkspaceSidebar({
  bootstrap,
  rolePresets,
  teamSettings,
  agentEditorTargetId,
  onAgentEditorHandled,
  selected,
  view,
  questions,
  onOpenView,
  onSearch,
  onSelect,
  onCreateChannel,
  onCreateAgent,
  onUpdateAgent,
}: WorkspaceSidebarProps) {
  const router = useRouter();
  const { resolvedTheme, setTheme } = useTheme();
  const channels = useWorkspaceStore((state) => state.channels);
  const members = useWorkspaceStore((state) => state.members);
  const memberActivity = useWorkspaceStore((state) => state.memberActivity);
  const globalActiveRuns = useWorkspaceStore((state) => state.globalActiveRuns);
  const activity = useWorkspaceStore((state) => state.activity);
  const unread = useWorkspaceStore((state) => state.conversationUnreadCounts);
  const lastMessages = useWorkspaceStore((state) => state.lastMessages);
  const createModal = useWorkspaceStore((state) => state.createModal);
  const openCreateModal = useWorkspaceStore((state) => state.openCreateModal);
  const closeCreateModal = useWorkspaceStore((state) => state.closeCreateModal);
  const faceState = useFaceState();
  const callLine = useCallLine();
  const callTarget = useCall((state) => state.target);
  const callIsOpen = selected?.id === (callTarget?.agentId ?? callTarget?.channelId);
  const runningWorkflows = useRunningWorkflowCount();
  const [isCreateWorkspaceOpen, setIsCreateWorkspaceOpen] = useState(false);
  const [switchingOrgId, setSwitchingOrgId] = useState<string | null>(null);
  const [pendingDelete, setPendingDelete] = useState<{ workspaceId: string; name: string } | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [deletingWorkspace, setDeletingWorkspace] = useState(false);
  const [loggingOut, setLoggingOut] = useState(false);
  const [workspaces, setWorkspaces] = useState<{ id: string; root_path: string | null; label: string | null }[]>([]);
  const initialProvider = bootstrap.providers.find((provider) => provider.hasKey)?.name ?? "openai";
  const memberName = bootstrap.auth.member?.name || "Admin";
  const orgId = bootstrap.organization?.id;

  const visibleChannels = useMemo(() => visibleWorkspaceChannels(channels), [channels]);
  const primaryChannel =
    visibleChannels.find((channel) => channel.name === "general") ?? visibleChannels[0];
  const agentMembers = useMemo(() => members.filter((member) => member.kind === "agent"), [members]);
  const waitingAgents = [...new Set(questions.map((question) => question.agentId))]
    .map((id) => agentMembers.find((agent) => agent.id === id))
    .filter((agent) => agent !== undefined)
    .slice(0, 3);

  useEffect(() => {
    let cancelled = false;

    void (async () => {
      try {
        const body = await clientFetchJson<{
          workspaces?: { id: string; root_path: string | null; label: string | null }[];
        }>("/api/workspaces").catch(() => null);
        if (cancelled) return;
        setWorkspaces(body?.workspaces ?? []);
      } catch {
        if (!cancelled) setWorkspaces([]);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, []);

  const handleSwitch = useCallback(
    async (organizationId: string) => {
      setSwitchingOrgId(organizationId);
      try {
        await switchOrganization(router, organizationId, "/workspace");
      } catch {
        setSwitchingOrgId(null);
      }
    },
    [router],
  );

  const handleCreateWorkspace = useCallback(async (input: WorkspaceCreateSubmitInput) => {
    const created = await createWorkspaceApi(input);
    await switchToWorkspace(router, created.id, "/workspace");
  }, [router]);

  const handleDeleteWorkspace = useCallback(async () => {
    if (!pendingDelete) return;
    setDeletingWorkspace(true);
    setDeleteError(null);
    try {
      await clientFetchVoid(
        `/api/workspaces/${encodeURIComponent(pendingDelete.workspaceId)}`,
        { method: "DELETE" },
        "Failed to delete workspace",
      );
      setPendingDelete(null);
      window.location.reload();
    } catch (err) {
      setDeleteError(err instanceof Error ? err.message : "Failed to delete workspace");
    } finally {
      setDeletingWorkspace(false);
    }
  }, [pendingDelete]);

  const handleLogout = useCallback(async () => {
    if (loggingOut) return;
    setLoggingOut(true);
    try {
      await clientFetchVoid("/api/auth/logout", { method: "POST" }, "Unable to sign out.");
      router.replace("/login");
      router.refresh();
    } finally {
      setLoggingOut(false);
    }
  }, [loggingOut, router]);

  /** Rows are taller under a finger. */
  const touchRows = "max-md:[&_a]:min-h-11 max-md:[&>button]:min-h-11";
  const profileItem = (description?: string) => (
    <MenuItem icon={<User />} href="/profile" description={description}>
      Your profile
    </MenuItem>
  );
  const signOutItem = (
    <MenuItem icon={<LogOut />} disabled={loggingOut} onClick={() => void handleLogout()}>
      Sign out
    </MenuItem>
  );

  return (
    <>
      <Menu
        label="Workspace menu"
        align="start"
        panelClassName="w-full"
        trigger={(props) => (
          <button type="button" {...props} className="flex w-full items-center gap-2.5 rounded-field px-2 py-1 text-left font-bold hover:bg-fill-strong">
            <Logo />
            <span className="min-w-0 flex-1 truncate">{bootstrap.organization?.name || "Ujima Agents"}</span>
            <ChevronDown className="size-4 shrink-0" aria-hidden="true" />
          </button>
        )}
      >
        <p className="px-3 py-1 text-label text-mute">Workspaces</p>
        {bootstrap.organizations.map((org) => {
          const active = org.id === orgId;
          const path = workspaces.find((workspace) => workspace.id === orgWorkspaceId(org.id))?.root_path;
          return (
            <div key={org.id} className="flex items-center gap-1">
              <div className="min-w-0 flex-1">
                <MenuItem
                  icon={switchingOrgId === org.id ? <Clock className="motion-safe:animate-pulse" /> : <Folder />}
                  description={path ? <span className="block truncate">{path}</span> : undefined}
                  selected={active}
                  disabled={Boolean(switchingOrgId)}
                  onClick={() => {
                    if (!active) void handleSwitch(org.id);
                  }}
                >
                  <span className="block truncate">{org.name}</span>
                </MenuItem>
              </div>
              {active ? null : (
                <IconButton
                  label={`Delete ${org.name}`}
                  size="sm"
                  onClick={() => {
                    setDeleteError(null);
                    setPendingDelete({ workspaceId: orgWorkspaceId(org.id), name: org.name });
                  }}
                >
                  <Trash2 />
                </IconButton>
              )}
            </div>
          );
        })}
        <MenuItem icon={<Plus />} onClick={() => setIsCreateWorkspaceOpen(true)}>
          New workspace
        </MenuItem>
        <MenuLine />
        <MenuItem icon={<Settings />} href="/settings/organization">
          Settings
        </MenuItem>
        <MenuItem icon={<Clock />} href="/settings/organization?tab=schedules">
          Schedules
        </MenuItem>
        {profileItem()}
        <div className="flex items-center gap-3 px-3 py-2 font-semibold">
          <Moon className="size-4.5 shrink-0" aria-hidden="true" />
          <span className="flex-1">Dark theme</span>
          <Toggle label="Dark theme" checked={resolvedTheme === "dark"} onChange={(dark) => setTheme(dark ? "dark" : "light")} />
        </div>
        {signOutItem}
      </Menu>

      {callTarget && !callIsOpen ? (
        <MiniCall onOpen={() => onSelect(callConversation(callTarget))} />
      ) : null}

      {questions.length > 0 ? (
        <button
          type="button"
          onClick={() => onOpenView("questions")}
          aria-current={view === "questions" ? "page" : undefined}
          className="flex shrink-0 items-center gap-2 rounded-group bg-tint-strong p-3 text-left whitespace-nowrap font-extrabold text-accent-ink"
        >
          <span className="flex -space-x-2.5 empty:hidden" aria-hidden="true">
            {waitingAgents.map((agent) => (
              <AgentFace key={agent.id} name={agent.name} index={agentIndex(members, agent.id)} state="waiting" size={28} />
            ))}
          </span>
          <span className="min-w-0 flex-1">
            {questions.length === 1 ? "1 question" : `${questions.length} questions`} for you
          </span>
          <ChevronRight className="-mr-1 size-4 shrink-0" aria-hidden="true" />
        </button>
      ) : null}

      <div className={touchRows}>
        <NavItem icon={Search} label="Search" right="⌘K" onClick={onSearch} />
        <NavItem icon={Columns3} label="Tasks" active={view === "tasks"} onClick={() => onOpenView("tasks")} />
        <NavItem
          icon={Workflow}
          label="Workflows"
          right={runningWorkflows > 0 ? `${runningWorkflows} open` : undefined}
          active={view === "workflows"}
          onClick={() => onOpenView("workflows")}
        />
      </div>

      <NavGroup
        title="Team"
        action={
          <IconButton label="Add agent" size="sm" onClick={() => openCreateModal("agent")}>
            <Plus />
          </IconButton>
        }
      >
        {agentMembers.length === 0 ? (
          <SidebarSectionEmpty message="No agents yet." actionLabel="Add agent" onAction={() => openCreateModal("agent")} />
        ) : (
          agentMembers.map((agent) => {
            const state = faceState(agent.id);
            const doing =
              state === "waiting"
                ? "Has a question"
                : state === "working"
                  ? (liveActivityTextForRuns(globalActiveRuns.filter((run) => run.agentId === agent.id), activity) ?? "Working")
                  : callLine(agent.id) ?? (resolveMemberActivity(agent, memberActivity) === "error"
                    ? "Had an error"
                    : lastMessageLine(lastMessages[agent.id], bootstrap.auth.member?.id));
            const calm = state === "idle" && !callLine(agent.id);
            const active = selected?.type === "agent" && selected.id === agent.id;
            return (
              <button
                key={agent.id}
                type="button"
                title={teamSettings?.roles.find((role) => role.name === agent.roleName)?.title ?? agent.roleName}
                aria-current={active ? "page" : undefined}
                onClick={() => onSelect({ type: "agent", id: agent.id, name: agent.name })}
                className={`flex w-full items-center gap-3 rounded-[18px] px-2.5 py-1.75 text-left ${active ? "bg-tint-strong" : "hover:bg-fill-strong"}`}
              >
                <AgentFace name={agent.name} index={agentIndex(members, agent.id)} state={calm || state !== "idle" ? state : "working"} size={38} />
                <span className="min-w-0 flex-1 leading-[19px]">
                  <span className="block truncate font-bold">{agent.name}</span>
                  <span className={`block truncate text-small ${calm ? "text-mute" : "font-bold text-accent-ink"}`}>{doing}</span>
                </span>
                {unread[agent.id] > 0 ? <Count>{unread[agent.id]}</Count> : null}
              </button>
            );
          })
        )}
      </NavGroup>

      <NavGroup
        title="Channels"
        action={
          <IconButton label="Add channel" size="sm" onClick={() => openCreateModal("channel")}>
            <Plus />
          </IconButton>
        }
      >
        {visibleChannels.length === 0 ? (
          <SidebarSectionEmpty message="No channels yet." actionLabel="Add channel" onAction={() => openCreateModal("channel")} />
        ) : (
          <div className={touchRows}>
            {visibleChannels.map((channel) => (
              <NavItem
                key={channel.id}
                label={`# ${channel.name}`}
                right={unread[channel.id] > 0 ? <Count>{unread[channel.id]}</Count> : undefined}
                active={selected?.type === "channel" && selected.id === channel.id}
                onClick={() => onSelect({ type: "channel", id: channel.id, name: channel.name })}
              />
            ))}
          </div>
        )}
      </NavGroup>

      <Menu
        label="Your account"
        align="start"
        side="top"
        className="mt-auto"
        panelClassName="w-full"
        trigger={(props) => (
          <button type="button" {...props} className="flex w-full items-center gap-2.5 rounded-field px-2 py-1 text-left hover:bg-fill-strong">
            <span aria-hidden="true">
              <PersonFace name={memberName} size={34} />
            </span>
            <span className="min-w-0 flex-1 leading-[19px]">
              <span className="block truncate font-bold">{memberName}</span>
              <span className="block truncate text-label text-mute capitalize">{bootstrap.auth.member?.roleName}</span>
            </span>
            <ChevronDown className="size-4 shrink-0" aria-hidden="true" />
          </button>
        )}
      >
        {profileItem(bootstrap.auth.user?.email)}
        {signOutItem}
        <p className="px-3 py-1 text-label text-mute">v{APP_VERSION}</p>
      </Menu>

      <CreateChannelModal
        isOpen={createModal === "channel"}
        onClose={closeCreateModal}
        onCreateChannel={onCreateChannel}
        onSelect={onSelect}
      />

      <WorkspaceCreateModal
        isOpen={isCreateWorkspaceOpen}
        onClose={() => setIsCreateWorkspaceOpen(false)}
        configuredProviders={bootstrap.providers}
        workspaces={workspaces}
        onSubmit={handleCreateWorkspace}
      />

      <CreateAgentModal
        isOpen={createModal === "agent"}
        onClose={closeCreateModal}
        rolePresets={rolePresets}
        initialProvider={initialProvider}
        channels={visibleChannels.map((channel) => ({ id: channel.id, name: channel.name }))}
        primaryChannelId={primaryChannel?.id}
        orgId={orgId}
        onCreateAgent={onCreateAgent}
        onSelect={onSelect}
      />

      <ConfirmDialog
        isOpen={Boolean(pendingDelete)}
        onClose={() => setPendingDelete(null)}
        title="Delete workspace"
        message={`Delete "${pendingDelete?.name}" with its messages, uploaded files, and stored keys? Your project folder stays. This cannot be undone.`}
        confirmLabel="Delete"
        danger
        busy={deletingWorkspace}
        errorMessage={deleteError ?? undefined}
        onConfirm={handleDeleteWorkspace}
      />

      {agentEditorTargetId ? (
        <AgentEditorModal
          key={agentEditorTargetId}
          agent={agentMembers.find((item) => item.id === agentEditorTargetId) ?? null}
          teamSettings={teamSettings}
          rolePresets={rolePresets}
          visibleChannels={visibleChannels}
          orgId={orgId}
          onClose={() => onAgentEditorHandled?.()}
          onSelect={onSelect}
          onUpdateAgent={onUpdateAgent}
        />
      ) : null}
    </>
  );
});
