import { isIP } from "node:net";
import { NextResponse } from "next/server";

/**
 * Guard for the setup routes, which work before anyone can sign in. Returns the
 * refusal for a request that a page of another site sent, or null.
 *
 * `request.url` holds the address the server listens on. That is not the one in
 * the browser when it listens on 0.0.0.0 or Docker maps the port, so the Host
 * header is compared too. It counts only for localhost and IP addresses: another
 * site can point its own name at this server, and Origin and Host then agree.
 */
export function refuseOtherSite(request: Request): NextResponse | null {
  const origin = request.headers.get("origin");
  if (!origin || origin === new URL(request.url).origin) return null;

  const sent = URL.canParse(origin) ? new URL(origin) : null;
  const sameHost = sent !== null && sent.host === request.headers.get("host");
  const site = request.headers.get("sec-fetch-site");
  if (sameHost && (!site || site === "same-origin")) {
    if (sent.hostname === "localhost" || isIP(sent.hostname.replace(/^\[|\]$/g, ""))) return null;
    return refuse(
      `Setup does not accept the host name "${sent.hostname}". Open this page with localhost or the IP address of the server, or set WEB_HOST to that name and restart Ujima.`,
    );
  }
  return refuse("Requests from another site are not allowed.");
}

function refuse(message: string): NextResponse {
  return NextResponse.json({ code: "ERR_FORBIDDEN", message }, { status: 403 });
}
