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
  const bootstrap = await getServerBootstrap().catch(() => null);
  if (!bootstrap) {
    return <DaemonUnavailablePanel />;
  }
  const rolePresets = await getServerRolePresets().catch(() => []);
  const teamSettings = await getServerTeamSettings(bootstrap.organization?.id).catch(() => null);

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
