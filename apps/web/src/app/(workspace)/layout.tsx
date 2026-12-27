import { redirect } from "next/navigation";
import { DaemonUnavailablePanel } from "@/features/system/daemon-unavailable-panel";
import { WorkspaceLoginRedirect, WorkspaceShell } from "@/features/workspace/components/workspace-shell";
import { getServerBootstrap, getServerRolePresets, getServerTeamSettings } from "@/server/ujima-daemon";

export const dynamic = "force-dynamic";

/** The team list, live state and dialogs stay in place while the page on the right changes. */
export default async function WorkspaceLayout({ children }: { children: React.ReactNode }) {
  const bootstrapRequest = getServerBootstrap().catch(() => null);
  const [bootstrap, rolePresets, teamSettings] = await Promise.all([
    bootstrapRequest,
    getServerRolePresets().catch(() => []),
    // Only the bootstrap knows the signed-in organization.
    bootstrapRequest.then((snapshot) =>
      snapshot?.organization ? getServerTeamSettings(snapshot.organization.id).catch(() => null) : null,
    ),
  ]);
  if (!bootstrap) return <DaemonUnavailablePanel />;
  if (bootstrap.onboardingStatus === "pending" && !bootstrap.auth.authenticated) redirect("/onboarding");
  if (!bootstrap.auth.authenticated || !bootstrap.auth.user || !bootstrap.auth.member) return <WorkspaceLoginRedirect />;

  return (
    <WorkspaceShell bootstrap={bootstrap} rolePresets={rolePresets} teamSettings={teamSettings}>
      {children}
    </WorkspaceShell>
  );
}
