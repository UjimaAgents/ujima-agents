import { proxyToDaemon } from "@/server/daemon-proxy";
import { refuseOtherSite } from "@/server/setup-origin";
import { getServerBootstrap } from "@/server/ujima-daemon";

export const dynamic = "force-dynamic";

/** The daemon asks for the owner's session, but only after setup. Until then the sender is checked here. */
export async function POST(request: Request) {
  const refusal = refuseOtherSite(request);
  const setUp = refusal && (await getServerBootstrap().catch(() => null))?.organizations.length;
  if (refusal && !setUp) return refusal;
  return proxyToDaemon("POST", request);
}
