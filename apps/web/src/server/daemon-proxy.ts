import { NextResponse } from "next/server";
import { upstreamUnavailable } from "@/server/api-response";
import { matchDaemonRoute } from "@/server/daemon-routes";
import { daemonFetch, getSessionTokenFromCookie } from "@/server/ujima-daemon";

function refuse(status: number, code: string, message: string): NextResponse {
  return NextResponse.json({ code, message }, { status });
}

function isJson(text: string): boolean {
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
}

/** Forward a request to the daemon if the route table lists its method and path. */
export async function proxyToDaemon(method: string, request: Request): Promise<NextResponse> {
  const { pathname, search } = new URL(request.url);
  const route = matchDaemonRoute(method, pathname);
  if (route === 404) return refuse(404, "ERR_NOT_FOUND", "Not found.");
  if (route === 405) return refuse(405, "ERR_METHOD_NOT_ALLOWED", `Method ${method} is not allowed here.`);

  let body: string | undefined;
  if (method !== "GET") {
    // The session cookie is sameSite=lax, which still lets a page on another
    // port of this host post a form. Browsers name the sender, so refuse it.
    const site = request.headers.get("sec-fetch-site");
    if (site && site !== "same-origin") {
      return refuse(403, "ERR_FORBIDDEN", "Requests from another site are not allowed.");
    }
    body = (await request.text()) || undefined;
    if (body && !isJson(body)) {
      return refuse(400, "ERR_BAD_REQUEST", "The request body must be JSON.");
    }
  }

  try {
    const response = await daemonFetch(
      `${route.path}${search}`,
      { method, body },
      await getSessionTokenFromCookie(),
      { timeoutMs: route.timeoutMs },
    );
    if (response.status === 204) return new NextResponse(null, { status: 204 });
    const type = response.headers.get("content-type") ?? "";
    // The voice of an agent. It plays while the rest still arrives.
    if (response.ok && type.startsWith("audio/")) {
      return new NextResponse(response.body, { headers: { "content-type": type, "cache-control": "no-store" } });
    }
    const payload: unknown = await response.json().catch(() => null);
    // The daemon explains its errors, and the UI reads more than the message:
    // workflow issues, MCP test results. Fill in only for an empty answer.
    return response.ok || payload
      ? NextResponse.json(payload, { status: response.status })
      : refuse(response.status, "ERR_INTERNAL", "Ujima could not complete this request. Try again.");
  } catch (error) {
    return NextResponse.json(
      upstreamUnavailable(error instanceof Error ? error.message : "Unable to reach the Ujima daemon."),
      { status: 503 },
    );
  }
}
