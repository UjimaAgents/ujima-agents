import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { GET } from "./route";

vi.mock("next/headers", () => ({
  cookies: async () => ({ get: () => ({ value: "session-1" }) }),
}));

const daemon = vi.fn<typeof fetch>();

beforeEach(() => {
  vi.stubEnv("UJIMA_TOKEN", "machine-token");
  vi.stubEnv("UJIMA_API_URL", "http://daemon.test");
  vi.stubGlobal("fetch", daemon);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

it("hands the answer to the daemon and takes the code out of the address bar", async () => {
  daemon.mockResolvedValue(new Response(null, { status: 204 }));
  const response = await GET(new Request("http://0.0.0.0:3452/api/connectors/callback?code=c-1&state=s-1&iss=i-1"));

  const [url, init] = daemon.mock.calls[0];
  expect(url).toBe("http://daemon.test/api/settings/mcps/sign-in/finish");
  expect(JSON.parse(String(init?.body))).toEqual({ code: "c-1", state: "s-1", iss: "i-1" });
  expect(new Headers(init?.headers).get("x-ujima-session")).toBe("session-1");
  expect(response.status).toBe(303);
  expect(response.headers.get("location")).toBe("/settings/organization?tab=mcps&signIn=done");
});

it("returns to the settings when the sign-in fails or the daemon is gone", async () => {
  for (const answer of [() => Response.json({}, { status: 400 }), () => Promise.reject(new Error("down"))]) {
    daemon.mockImplementation(async () => answer());
    const response = await GET(new Request("http://localhost/api/connectors/callback?error=access_denied&state=s-1"));
    expect(response.headers.get("location")).toBe("/settings/organization?tab=mcps&signIn=failed");
  }
});
