import { NextResponse } from "next/server";
import { eventThreadId } from "@ujima/shared";
import {
  daemonFetch,
  getSessionTokenFromCookie,
  getServerAuthState,
} from "@/server/ujima-daemon";
import { createSocketEventStream } from "@/server/socket-event-stream";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const sessionToken = await getSessionTokenFromCookie();
  if (!sessionToken) {
    return NextResponse.json(
      { code: "ERR_UNAUTHORIZED", message: "Sign in before opening conversation streams." },
      { status: 401 },
    );
  }

  const url = new URL(request.url);
  const organizationId = url.searchParams.get("organizationId");
  const threadId = url.searchParams.get("threadId");

  if (!organizationId || !threadId) {
    return NextResponse.json(
      { code: "ERR_BAD_REQUEST", message: "Invalid conversation stream request." },
      { status: 400 },
    );
  }

  let memberId: string;
  try {
    const authState = await getServerAuthState();
    if (!authState.member || authState.user?.organizationId !== organizationId) {
      return NextResponse.json(
        { code: "ERR_FORBIDDEN", message: "Unauthorized for this organization." },
        { status: 403 },
      );
    }
    memberId = authState.member.id;

    const params = new URLSearchParams({ organizationId });
    const verifyResponse = await daemonFetch(
      `/api/threads/${encodeURIComponent(threadId)}/verify?${params.toString()}`,
      {},
      sessionToken,
    );
    if (!verifyResponse.ok) {
      return NextResponse.json(
        { code: "ERR_FORBIDDEN", message: "Unauthorized for this thread." },
        { status: 403 },
      );
    }
  } catch {
    return NextResponse.json(
      { code: "ERR_UNAUTHORIZED", message: "Sign in before opening conversation streams." },
      { status: 401 },
    );
  }

  return createSocketEventStream(request, {
    subscription: { organizationId, memberId, threadId },
    shouldForward: (_event, payload) => eventThreadId(payload) === threadId,
  });
}
