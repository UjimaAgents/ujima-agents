import { daemonFetch, getSessionTokenFromCookie } from "@/server/ujima-daemon";

export const dynamic = "force-dynamic";

/**
 * Where a connector's provider sends the owner back after sign-in. The daemon
 * hands out this address (connector-sign-in.ts) and checks what arrives here.
 */
export async function GET(request: Request) {
  const answer = Object.fromEntries(new URL(request.url).searchParams);
  const finished = await daemonFetch(
    "/api/settings/mcps/sign-in/finish",
    { method: "POST", body: JSON.stringify(answer) },
    await getSessionTokenFromCookie(),
  ).then(
    (response) => response.ok,
    () => false,
  );
  // Moves on at once, so that the code does not stay in the address bar. The
  // address is relative because the server may not know its public name.
  return new Response(null, {
    status: 303,
    headers: { location: `/settings/organization?tab=mcps&signIn=${finished ? "done" : "failed"}` },
  });
}
