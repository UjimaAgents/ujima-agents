import { redirect } from "next/navigation";
import {
  getServerBootstrap,
  getServerRolePresets,
  getServerTeamSettings,
} from "@/server/ujima-daemon";
import { DaemonUnavailablePanel } from "@/features/system/daemon-unavailable-panel";
import { WorkspaceShell } from "@/features/workspace/components/workspace-shell";
import { resolveSelectedConversationFromSearchParams } from "@/features/workspace/conversation-routing";
import { resolveDefaultConversation } from "@/features/workspace/workspace-channels";

export default async function WorkspacePage({
  searchParams,
}: {
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
}) {
  const bootstrapRequest = getServerBootstrap().catch(() => null);
  const [bootstrap, rolePresets, teamSettings] = await Promise.all([
    bootstrapRequest,
    getServerRolePresets().catch(() => []),
    // Only the bootstrap knows the signed-in organization.
    bootstrapRequest.then((snapshot) =>
      snapshot?.organization ? getServerTeamSettings(snapshot.organization.id).catch(() => null) : null,
    ),
  ]);
  if (!bootstrap) {
    return <DaemonUnavailablePanel />;
  }

  if (bootstrap.onboardingStatus === "pending" && !bootstrap.auth.authenticated) {
    redirect("/onboarding");
  }
  if (
    !bootstrap.auth.authenticated ||
    !bootstrap.auth.user ||
    !bootstrap.auth.member
  ) {
    redirect("/login");
  }

  const resolvedSearchParams = await Promise.resolve(searchParams);
  const initialConversation =
    resolveSelectedConversationFromSearchParams(resolvedSearchParams, bootstrap) ??
    resolveDefaultConversation(bootstrap.channels);

  return (
    <WorkspaceShell
      bootstrap={bootstrap}
      rolePresets={rolePresets}
      teamSettings={teamSettings}
      initialConversation={initialConversation}
    />
  );
}
