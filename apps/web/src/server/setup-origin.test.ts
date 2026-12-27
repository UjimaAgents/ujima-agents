import { afterEach, describe, expect, it, vi } from "vitest";
import { POST as startCodexLogin } from "@/app/api/auth/openai/codex/start/route";
import { POST as onboard } from "@/app/api/onboarding/route";
import { POST as pickWorkspaceRoot } from "@/app/api/onboarding/pick-workspace-root/route";
import { POST as testProvider } from "@/app/api/onboarding/test-provider/route";
import { refuseOtherSite } from "./setup-origin";

vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined }) }));

/** A request as the server sees it in Docker: it listens on 0.0.0.0, the browser uses another address. */
function sent(headers: Record<string, string>, listensOn = "http://0.0.0.0:3452", path = "/api/onboarding") {
  return new Request(`${listensOn}${path}`, { method: "POST", headers });
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("origin check of the setup routes", () => {
  it.each(["localhost:8080", "192.168.1.20:3452", "[::1]:3452"])("accepts the page opened at %s", (host) => {
    expect(refuseOtherSite(sent({ origin: `http://${host}`, host, "sec-fetch-site": "same-origin" }))).toBeNull();
  });

  it("accepts the address the server listens on, and a client that is not a browser", () => {
    const own = "http://ujima.lan:3452";
    expect(refuseOtherSite(sent({ origin: own, host: "ujima.lan:3452" }, own))).toBeNull();
    expect(refuseOtherSite(sent({ host: "localhost:3452" }))).toBeNull();
  });

  it.each([
    ["another site", { origin: "https://evil.test", host: "localhost:3452" }],
    ["another port of the same computer", { origin: "http://localhost:9999", host: "localhost:3452" }],
    ["an insecure page of the same address", { origin: "http://10.0.0.5", host: "10.0.0.5", "sec-fetch-site": "cross-site" }],
    ["a page without an origin", { origin: "null", host: "localhost:3452" }],
  ])("refuses %s", async (_name, headers) => {
    const refusal = refuseOtherSite(sent(headers as Record<string, string>));
    expect(refusal?.status).toBe(403);
    expect((await refusal?.json()).message).toBe("Requests from another site are not allowed.");
  });

  // Another site can point its own name at this server. Origin and Host then agree.
  it("refuses a host name it was not started with, and says what to do", async () => {
    const refusal = refuseOtherSite(sent({ origin: "http://evil.test:3452", host: "evil.test:3452", "sec-fetch-site": "same-origin" }));
    expect(refusal?.status).toBe(403);
    expect((await refusal?.json()).message).toMatch(/"evil\.test".*localhost or the IP address/);
  });

  it("guards every setup route", async () => {
    const daemon = vi.fn();
    vi.stubGlobal("fetch", daemon);
    for (const post of [onboard, testProvider, pickWorkspaceRoot]) {
      expect((await post(sent({ origin: "https://evil.test", host: "localhost:3452" }))).status).toBe(403);
    }
    expect(daemon).not.toHaveBeenCalled();
  });

  it("guards the Codex login only until setup, when the daemon starts to ask for the owner", async () => {
    const organizations: unknown[] = [];
    const daemon = vi.fn(async (_url: string, _init?: RequestInit) => Response.json({ organizations }));
    vi.stubGlobal("fetch", daemon);
    vi.stubEnv("UJIMA_TOKEN", "machine-token");
    const headers = { origin: "https://team.example", host: "localhost:3452" };
    const start = () => startCodexLogin(sent(headers, undefined, "/api/auth/openai/codex/start"));

    expect((await start()).status).toBe(403);
    expect(daemon.mock.calls.filter(([, init]) => init?.method === "POST")).toEqual([]);

    organizations.push({ id: "org-1" });
    expect((await start()).status).toBe(200);
    expect(daemon.mock.lastCall?.[1]).toMatchObject({ method: "POST" });
  });
});
