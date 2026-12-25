import { OnboardingExperience } from "@/features/onboarding/onboarding-experience";
import { buildStarterDraft, INITIAL_DRAFT, type RolePresetTemplate } from "@/features/onboarding/types";
import { getServerBootstrap, getServerRolePresets } from "@/server/ujima-daemon";
import { redirect } from "next/navigation";
import { DaemonUnavailablePanel } from "@/features/system/daemon-unavailable-panel";

export const dynamic = "force-dynamic";

export default async function OnboardingPage() {
  // redirect() must run outside try/catch: it throws NEXT_REDIRECT.
  const bootstrap = await getServerBootstrap().catch(() => null);
  if (!bootstrap) {
    // Testing the provider and creating the organization both need the daemon.
    return <DaemonUnavailablePanel />;
  }
  if (bootstrap.onboardingStatus === "ready") {
    redirect(bootstrap.auth.authenticated ? "/workspace" : "/login");
  }

  const starterDraft = buildStarterDraft();
  let roleTemplates: RolePresetTemplate[] = [];

  try {
    roleTemplates = await getServerRolePresets();
  } catch {
    // Fall back to the local starter draft if the role catalog is unavailable.
    roleTemplates = INITIAL_DRAFT.roles.map((role) => ({
      name: role.name,
      title: role.title,
      description: role.instructions,
      instructions: role.instructions,
      channels: [],
      workspaceScopes: ["."],
      industry: "general",
      key: role.name,
    }));
  }

  return <OnboardingExperience starterDraft={starterDraft} roleTemplates={roleTemplates} />;
}
