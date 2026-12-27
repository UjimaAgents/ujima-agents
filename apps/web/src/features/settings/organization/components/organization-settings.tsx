"use client";

import { useSearchParams } from "next/navigation";
import type {
  BootstrapResponse,
  OrganizationSettingsResponse,
  ProviderStatus,
} from "@ujima/api-schema";
import type { McpServerPublic } from "@ujima/shared";
import type { RolePresetTemplate } from "@/features/onboarding/types";
import type { TeamSettingsSummary } from "@/features/team/role-instructions";
import { chatStorageKey } from "@/features/workspace/conversation-routing";
import { SettingsLayout } from "@/features/settings/shared/settings-layout";
import { settingsTab } from "@/features/settings/shared/settings-pages";
import {
  SettingsPageProvider,
  useSettingsPage,
} from "@/features/settings/shared/settings-workspace-context";
import { GeneralTab } from "./general-tab";
import { AgentsTab } from "./agents-tab";
import { ChannelsTab } from "./channels-tab";
import { OrgChartTab } from "./org-chart-tab";
import { PoliciesTab } from "./policies-tab";
import { ProvidersTab } from "./providers-tab";
import { PluginsTab } from "./plugins-tab";
import { SchedulesTab } from "./schedules-tab";
import { HeartbeatsTab } from "./heartbeats-tab";
import { SelfImprovementTab } from "./self-improvement-tab";
import { McpsTab } from "./mcps-tab";
import { WorkspacesTab } from "./workspaces-tab";
import { CultureTab } from "@/features/settings/shared/culture-tab";
import { NotificationsTab } from "./notifications-tab";
import { VoiceTab } from "./voice-tab";
import { TokenUsageTab } from "./token-usage-tab";

export function OrganizationSettingsPage({
  bootstrap,
  orgSettings,
  teamSettings,
  providers,
  mcpServers,
  rolePresets,
}: {
  bootstrap: BootstrapResponse;
  orgSettings: OrganizationSettingsResponse | null;
  teamSettings: TeamSettingsSummary | null;
  providers: ProviderStatus[];
  mcpServers: McpServerPublic[];
  rolePresets: RolePresetTemplate[];
}) {
  return (
    <SettingsPageProvider
      initial={{
        orgSettings,
        teamSettings,
        members: orgSettings?.members ?? bootstrap.members ?? [],
        channels: orgSettings?.channels ?? bootstrap.channels ?? [],
        providers,
        mcpServers,
      }}
    >
      <OrganizationSettingsContent bootstrap={bootstrap} rolePresets={rolePresets} />
    </SettingsPageProvider>
  );
}

function OrganizationSettingsContent({
  bootstrap,
  rolePresets,
}: {
  bootstrap: BootstrapResponse;
  rolePresets: RolePresetTemplate[];
}) {
  const page = settingsTab(useSearchParams().get("tab"));
  const activeTab = page ?? "general";
  const {
    orgSettings,
    teamSettings,
    members,
    channels,
    providers,
    setOrgSettings,
    setTeamSettings,
    setMembers,
    setChannels,
    setProviders,
  } = useSettingsPage();

  const orgId = bootstrap.organization?.id ?? "";
  const organizationName = orgSettings?.organization.name ?? bootstrap.organization?.name ?? "";
  const createdBy = bootstrap.auth.member?.id ?? "";
  const auth = bootstrap.auth;
  const workspaceRoot = orgSettings?.organization.workspace.root ?? teamSettings?.workspace.root ?? "";
  const onSettingsUpdate = (patch: { name?: string; workspaceRoot?: string }) => {
    setOrgSettings((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        organization: {
          ...prev.organization,
          ...(patch.name !== undefined ? { name: patch.name } : {}),
          workspace: {
            ...prev.organization.workspace,
            ...(patch.workspaceRoot !== undefined ? { root: patch.workspaceRoot } : {}),
          },
        },
      };
    });
  };

  return (
    <SettingsLayout chatKey={chatStorageKey(bootstrap)} page={page} workspaceName={organizationName} personName={auth.member?.name ?? ""}>
        {activeTab === "general" && (
          <GeneralTab
            orgId={orgId}
            auth={auth}
            organizationName={organizationName}
            workspaceRoot={workspaceRoot}
            onUpdate={onSettingsUpdate}
          />
        )}
        {activeTab === "workspaces" && (
          <WorkspacesTab
            currentWorkspaceRoot={workspaceRoot}
            configuredProviders={providers}
          />
        )}
        {activeTab === "culture" && (
          <CultureTab organizationId={orgId} channelId={null} members={members} />
        )}
        {activeTab === "agents" && (
          <AgentsTab
            orgId={orgId}
            members={members}
            teamSettings={teamSettings}
            channels={channels}
            providers={providers}
            rolePresets={rolePresets}
            onTeamSettingsChange={setTeamSettings}
            onMemberUpdated={(member) => {
              setMembers((prev) =>
                prev.map((m) => (m.id === member.id ? { ...m, ...member } : m)),
              );
            }}
            onMemberCreated={(member) => {
              setMembers((prev) => [...prev, member]);
            }}
          />
        )}
        {activeTab === "channels" && (
          <ChannelsTab
            orgId={orgId}
            members={members}
            channels={channels}
            onChannelsChange={setChannels}
          />
        )}
        {activeTab === "org-chart" && (
          <OrgChartTab
            orgId={orgId}
            members={members}
            organizationChart={teamSettings?.organizationChart ?? { reportsTo: {} }}
            rolePresets={[...(teamSettings?.roles ?? []), ...rolePresets]}
            onSaved={(organizationChart) => setTeamSettings((prev) => prev && { ...prev, organizationChart })}
          />
        )}
        {activeTab === "policies" && (
          <PoliciesTab
            orgId={orgId}
            policies={
              teamSettings?.policies ?? {
                requireApprovalForWrites: false,
                shellApprovalMode: "always_review",
                workspaceBoundaryMode: "hard",
              }
            }
            onSaved={(saved) =>
              setTeamSettings((prev) => prev && { ...prev, policies: { ...prev.policies, ...saved } })
            }
          />
        )}
        {activeTab === "providers" && (
          <ProvidersTab
            orgId={orgId}
            providers={providers}
            onProvidersChange={setProviders}
          />
        )}
        {activeTab === "plugins" && (
          <PluginsTab bootstrap={bootstrap} createdBy={createdBy} />
        )}
        {activeTab === "schedules" && <SchedulesTab />}
        {activeTab === "heartbeats" && <HeartbeatsTab />}
        {activeTab === "self-improvement" && <SelfImprovementTab />}
        {activeTab === "voice" && <VoiceTab orgId={orgId} members={members} />}
        {activeTab === "token-usage" && <TokenUsageTab orgId={orgId} />}
        {activeTab === "notifications" && <NotificationsTab />}
        {activeTab === "mcps" && (
          <McpsTab orgId={orgId} createdBy={createdBy} members={members} />
        )}
    </SettingsLayout>
  );
}
