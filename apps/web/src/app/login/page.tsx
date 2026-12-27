import { redirect } from "next/navigation";
import { workspaceLocationSearch } from "@/features/workspace/conversation-routing";
import { LoginForm } from "@/features/auth/components/login-form";
import { DaemonUnavailablePanel } from "@/features/system/daemon-unavailable-panel";
import { getServerBootstrap } from "@/server/ujima-daemon";

export default async function LoginPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const bootstrap = await getServerBootstrap().catch(() => null);
  if (!bootstrap) {
    return <DaemonUnavailablePanel />;
  }

  if (bootstrap.onboardingStatus === "pending") {
    redirect("/onboarding");
  }

  const destination = `/workspace${workspaceLocationSearch(await searchParams)}`;
  if (bootstrap.auth.authenticated) {
    redirect(destination);
  }

  return <LoginForm destination={destination} organizations={bootstrap.organizations} />;
}
