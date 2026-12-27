import { redirect } from "next/navigation";
import { DaemonUnavailablePanel } from "@/features/system/daemon-unavailable-panel";
import { getServerBootstrap } from "@/server/ujima-daemon";

export const dynamic = "force-dynamic";

export default async function Home() {
  // Fetch inside try/catch, redirect outside it: redirect() throws NEXT_REDIRECT,
  // which a surrounding catch would swallow.
  const bootstrap = await getServerBootstrap().catch(() => null);
  if (!bootstrap) {
    return <DaemonUnavailablePanel />;
  }
  if (bootstrap.auth.authenticated) {
    redirect("/workspace");
  }
  // A local install lands in setup (or sign-in), not on the marketing page.
  redirect(bootstrap.onboardingStatus === "ready" ? "/login" : "/onboarding");
}
