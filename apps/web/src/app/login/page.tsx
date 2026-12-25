import { redirect } from "next/navigation";
import { LoginForm } from "@/features/auth/components/login-form";
import { DaemonUnavailablePanel } from "@/features/system/daemon-unavailable-panel";
import { getServerBootstrap } from "@/server/ujima-daemon";

export default async function LoginPage() {
  const bootstrap = await getServerBootstrap().catch(() => null);
  if (!bootstrap) {
    return <DaemonUnavailablePanel />;
  }

  if (bootstrap.onboardingStatus === "pending") {
    redirect("/onboarding");
  }

  if (bootstrap.auth.authenticated) {
    redirect("/workspace");
  }

  return <LoginForm organizations={bootstrap.organizations} />;
}
