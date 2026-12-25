import { redirect } from "next/navigation";
import {
  getServerBootstrap,
  getServerTeamSettings,
  getServerRolePresets,
  daemonJson,
  getSessionTokenFromCookie,
} from "@/server/ujima-daemon";
import type {
  McpServerListResponse,
  OrganizationSettingsResponse,
  ProviderStatus,
} from "@ujima/api-schema";
import { OrganizationSettingsPage } from "@/features/settings/organization/components/organization-settings";
import { DaemonUnavailablePanel } from "@/features/system/daemon-unavailable-panel";

export const dynamic = "force-dynamic";

export default async function OrganizationSettingsRoute() {
  const bootstrap = await getServerBootstrap().catch(() => null);
  if (!bootstrap) {
    return <DaemonUnavailablePanel />;
  }

  if (bootstrap.onboardingStatus === "pending") {
    redirect("/onboarding");
  }
  if (!bootstrap.auth.authenticated) {
    redirect("/login");
  }

  const sessionToken = await getSessionTokenFromCookie();
  const orgId = bootstrap.organization?.id;
  const loadForOrganization = <T,>(path: string): Promise<T | null> =>
    orgId
      ? daemonJson<T>(`${path}?organizationId=${encodeURIComponent(orgId)}`, {}, sessionToken).catch(
          () => null,
        )
      : Promise.resolve(null);

  const [orgSettings, teamSettings, providers, mcps, rolePresets] = await Promise.all([
    loadForOrganization<OrganizationSettingsResponse>("/api/settings/organization"),
    orgId ? getServerTeamSettings(orgId).catch(() => null) : null,
    loadForOrganization<ProviderStatus[]>("/api/settings/providers"),
    loadForOrganization<McpServerListResponse>("/api/settings/mcps"),
    getServerRolePresets().catch(() => []),
  ]);

  return (
    <OrganizationSettingsPage
      bootstrap={bootstrap}
      orgSettings={orgSettings}
      teamSettings={teamSettings}
      providers={providers ?? []}
      mcpServers={mcps?.servers ?? []}
      rolePresets={rolePresets}
    />
  );
}
