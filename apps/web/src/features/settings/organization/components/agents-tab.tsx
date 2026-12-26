"use client";

import { AgentFace, agentIndex } from "@/components/ui/agent-face";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { EmptyState } from "@/components/ui/empty-state";
import { MenuItem, MoreMenu } from "@/components/ui/menu";
import { Group, Row, Section } from "@/components/ui/parts";
import { Bot, Plus, Trash2 } from "lucide-react";
import { useCallback, useMemo, useState } from "react";
import type {
  BootstrapResponse,
  OrganizationSettingsResponse,
  ProviderStatus,
  TeamSettingsResponse,
} from "@ujima/api-schema";
import type { RolePresetTemplate } from "@/features/onboarding/types";
import type { TeamSettingsSummary } from "@/features/team/role-instructions";
import type {
  CreateAgentHandler,
  UpdateAgentHandler,
} from "@/features/team/agent-mutations";
import { DecisionsCard } from "@/features/decisions/decisions-card";
import { settingsFetch, settingsFetchVoid } from "@/features/settings/shared/settings-api";
import { AgentEditorModal } from "@/features/workspace/components/sidebar/agent-editor-modal";
import { CreateAgentModal } from "@/features/workspace/components/sidebar/create-agent-modal";
import { SettingsTabActions } from "@/features/settings/shared/settings-layout";
import { normalizeProviderKey, providerLabelFromToken } from "@/features/providers/catalog";
import { roleTitle } from "@/features/team/role-title";
import { getModelOptionsForProvider } from "@ujima/shared/browser";

type Member = NonNullable<OrganizationSettingsResponse["members"]>[number];

export function AgentsTab({
  orgId,
  members,
  teamSettings,
  channels,
  providers,
  rolePresets,
  onTeamSettingsChange,
  onProvidersChange,
  onMemberUpdated,
  onMemberCreated,
}: {
  orgId: string;
  members: Member[];
  teamSettings: TeamSettingsSummary | null;
  channels: BootstrapResponse["channels"];
  providers: ProviderStatus[];
  rolePresets: RolePresetTemplate[];
  onTeamSettingsChange: (settings: TeamSettingsSummary) => void;
  onProvidersChange: (providers: ProviderStatus[]) => void;
  onMemberUpdated: (member: Member) => void;
  onMemberCreated: (member: Member) => void;
}) {
  const agentMembers = members.filter((m) => m.kind === "agent");
  const activeAgents = agentMembers.filter((m) => !m.retiredAt);
  const retiredAgents = agentMembers.filter((m) => m.retiredAt);
  const [editingAgent, setEditingAgent] = useState<Member | null>(null);
  const [showCreate, setShowCreate] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<Member | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const initialProvider = useMemo(() => {
    const configured = providers.find((p) => p.hasKey);
    return configured ? normalizeProviderKey(configured.name) : "openai";
  }, [providers]);
  const refreshTeamSettings = useCallback(
    () =>
      settingsFetch<TeamSettingsResponse>(
        `/api/settings/team?organizationId=${encodeURIComponent(orgId)}`,
        undefined,
        "Failed to refresh team settings.",
      ).then(onTeamSettingsChange, () => undefined),
    [onTeamSettingsChange, orgId],
  );

  const onUpdateAgent: UpdateAgentHandler = useCallback(
    async (input) => {
      if (!orgId) throw new Error("Missing organization context.");
      const member = await settingsFetch<Member>(
        `/api/orgs/${encodeURIComponent(orgId)}/members/${encodeURIComponent(input.memberId)}`,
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
        "Failed to update agent.",
      );
      onMemberUpdated(member);
      await refreshTeamSettings();
      return member;
    },
    [orgId, onMemberUpdated, refreshTeamSettings],
  );

  const onCreateAgent: CreateAgentHandler = useCallback(
    async (input) => {
      if (!orgId) throw new Error("Missing organization context.");
      const member = await settingsFetch<Member>(
        `/api/orgs/${encodeURIComponent(orgId)}/members`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            ...input,
            kind: "agent",
          }),
        },
        "Failed to create agent.",
      );
      onMemberCreated(member);
      await refreshTeamSettings();
      return { type: "agent" as const, id: member.id, name: member.name };
    },
    [orgId, onMemberCreated, refreshTeamSettings],
  );

  const deleteAgent = async () => {
    if (!deleteTarget || !orgId) return;
    setDeleting(true);
    setError(null);
    try {
      await settingsFetchVoid(
        `/api/orgs/${encodeURIComponent(orgId)}/members/${encodeURIComponent(deleteTarget.id)}`,
        { method: "DELETE" },
        "Failed to delete agent.",
      );
      onMemberUpdated({
        ...deleteTarget,
        retiredAt: new Date().toISOString(),
      });
      await refreshTeamSettings();
      setDeleteTarget(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to delete agent.");
    } finally {
      setDeleting(false);
    }
  };

  const face = (member: Member, size: number) => (
    <AgentFace name={member.name} index={agentIndex(members, member.id)} size={size} />
  );
  const modelName = (member: Member) => {
    const provider = member.llm ?? teamSettings?.roles.find((r) => r.name === member.roleName)?.provider ?? "";
    const option = getModelOptionsForProvider(provider).find((item) => item.value === member.model);
    return option?.label ?? member.model ?? providerLabelFromToken(provider);
  };
  // The team's own title for a role wins over the preset's.
  const titles = [...(teamSettings?.roles ?? []), ...rolePresets];
  const channelCount = channels.filter(
    (c) => (c.kind === "group" || c.kind === "general") && c.memberIds.includes(deleteTarget?.id ?? ""),
  ).length;
  const addButton = (
    <Button onClick={() => setShowCreate(true)}>
      <Plus />
      New agent
    </Button>
  );

  return (
    <>
      <SettingsTabActions>{addButton}</SettingsTabActions>

      {agentMembers.length === 0 ? <EmptyState icon={Bot} title="No agents" action={addButton} /> : null}

      {/* One agent answers everything, so there is nothing to decide. */}
      {teamSettings && (activeAgents.length > 1 || teamSettings.policies.decisionModel) ? (
        <DecisionsCard
          orgId={orgId}
          agents={activeAgents.map(({ id, name }) => ({ id, name, face: agentIndex(members, id) }))}
          decisionModel={teamSettings.policies.decisionModel}
          onChange={(decisionModel) =>
            onTeamSettingsChange({ ...teamSettings, policies: { ...teamSettings.policies, decisionModel } })
          }
          onProvidersChange={onProvidersChange}
        />
      ) : null}

      {activeAgents.length > 0 ? (
        <div className="grid gap-3.5 sm:grid-cols-[repeat(auto-fill,minmax(320px,1fr))]">
          {activeAgents.map((member) => (
            <article key={member.id} className="flex items-center gap-4.5 rounded-panel bg-fill p-5.5">
              {face(member, 72)}
              <div className="min-w-0 flex-1">
                <h2 className="truncate text-section">{member.name}</h2>
                <p className="truncate">{roleTitle(member.roleName, titles)}</p>
                <p className="mb-2.5 truncate text-sub text-mute">{modelName(member)}</p>
                <div className="flex items-center justify-between gap-1.5">
                  <Button kind="card" size="sm" aria-label={`Edit ${member.name}`} onClick={() => setEditingAgent(member)}>
                    Edit
                  </Button>
                  <MoreMenu name={member.name}>
                    <MenuItem danger icon={<Trash2 />} onClick={() => setDeleteTarget(member)}>
                      Delete
                    </MenuItem>
                  </MoreMenu>
                </div>
              </div>
            </article>
          ))}
        </div>
      ) : null}

      {retiredAgents.length > 0 ? (
        <Section title="Retired">
          <Group>
            {retiredAgents.map((member) => (
              <Row
                key={member.id}
                leading={face(member, 40)}
                primary={member.name}
                secondary={roleTitle(member.roleName, titles)}
              />
            ))}
          </Group>
        </Section>
      ) : null}

      <CreateAgentModal
        isOpen={showCreate}
        members={members}
        onClose={() => setShowCreate(false)}
        rolePresets={rolePresets}
        initialProvider={initialProvider}
        channels={channels.map((c) => ({ id: c.id, name: c.name }))}
        orgId={orgId}
        onCreateAgent={onCreateAgent}
        onSelect={() => setShowCreate(false)}
      />

      {editingAgent ? (
        <AgentEditorModal
          agent={editingAgent}
          members={members}
          teamSettings={teamSettings}
          rolePresets={rolePresets}
          visibleChannels={channels}
          orgId={orgId}
          onClose={() => setEditingAgent(null)}
          onSelect={() => setEditingAgent(null)}
          onUpdateAgent={onUpdateAgent}
        />
      ) : null}

      <ConfirmDialog
        isOpen={Boolean(deleteTarget)}
        onClose={() => {
          setDeleteTarget(null);
          setError(null);
        }}
        title={`Delete ${deleteTarget?.name}?`}
        message={
          deleteTarget ? (
            <div className="flex items-center gap-4 text-ink">
              {face(deleteTarget, 52)}
              <p>
                {channelCount > 0
                  ? `${deleteTarget.name} leaves ${channelCount} ${channelCount === 1 ? "channel" : "channels"}. `
                  : ""}
                The messages stay. You cannot undo this.
              </p>
            </div>
          ) : null
        }
        cancelLabel={`Keep ${deleteTarget?.name}`}
        confirmLabel={`Delete ${deleteTarget?.name}`}
        danger
        busy={deleting}
        errorMessage={error ?? undefined}
        onConfirm={deleteAgent}
      />
    </>
  );
}
