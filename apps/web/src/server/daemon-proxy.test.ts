import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { proxyToDaemon } from "./daemon-proxy";

vi.mock("next/headers", () => ({
  cookies: async () => ({ get: () => ({ value: "session-1" }) }),
}));

const daemon = vi.fn<typeof fetch>();

beforeEach(() => {
  vi.stubEnv("UJIMA_TOKEN", "machine-token");
  vi.stubEnv("UJIMA_API_URL", "http://daemon.test");
  vi.stubGlobal("fetch", daemon);
  daemon.mockReset().mockImplementation(async () => Response.json({ ok: true }));
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

function send(method: string, path: string, init: RequestInit = {}) {
  return proxyToDaemon(method, new Request(`http://web.test/api/${path}`, { method, ...init }));
}

describe("daemon proxy", () => {
  it("forwards method, query, body and session", async () => {
    const body = '{"name":"Release"}';
    const response = await send("PUT", "workflows/wf-1?q=a%20b&q=c", { body });

    expect(response.status).toBe(200);
    const [url, init] = daemon.mock.calls[0];
    expect(url).toBe("http://daemon.test/api/workflows/wf-1?q=a%20b&q=c");
    expect(init).toMatchObject({ method: "PUT", body });
    const headers = new Headers(init?.headers);
    expect(headers.get("authorization")).toBe("Bearer machine-token");
    expect(headers.get("x-ujima-session")).toBe("session-1");
    expect(headers.get("content-type")).toBe("application/json");
  });

  it("sends no JSON content type when there is no body", async () => {
    await send("POST", "goals/g-1/implement", { headers: { "content-type": "application/json" } });

    const init = daemon.mock.calls[0][1];
    expect(init?.body).toBeUndefined();
    expect(new Headers(init?.headers).has("content-type")).toBe(false);
  });

  it("does not let another site change data", async () => {
    for (const site of ["cross-site", "same-site"]) {
      const response = await send("POST", "goals/g-1/implement", { headers: { "sec-fetch-site": site } });
      expect(response.status).toBe(403);
    }
    const form = await send("POST", "schedules", { body: new URLSearchParams({ name: "x" }) });
    expect(form.status).toBe(400);
    expect(daemon).not.toHaveBeenCalled();

    const own = await send("POST", "goals/g-1/implement", { headers: { "sec-fetch-site": "same-origin" } });
    expect(own.status).toBe(200);
  });

  it("never calls the daemon for a path or method that is not listed", async () => {
    expect((await send("GET", "tasks")).status).toBe(404);
    expect((await send("DELETE", "messages")).status).toBe(405);
    expect(daemon).not.toHaveBeenCalled();
  });

  it("returns the daemon's answer as it is", async () => {
    daemon.mockResolvedValueOnce(new Response(null, { status: 204 }));
    const empty = await send("DELETE", "schedules/s-1");
    expect([empty.status, await empty.text()]).toEqual([204, ""]);

    for (const answer of [
      { code: "ERR_INVALID_WORKFLOW", message: "Invalid workflow graph", issues: [{ code: "cycle" }] },
      { ok: false, tools: [], testedAt: "2026-01-01T00:00:00.000Z", error: "refused" },
    ]) {
      daemon.mockResolvedValueOnce(Response.json(answer, { status: 422 }));
      const response = await send("POST", "workflows", { body: "{}" });
      expect([response.status, await response.json()]).toEqual([422, answer]);
    }
  });

  it("explains an empty error and an unreachable daemon", async () => {
    daemon.mockResolvedValueOnce(new Response("", { status: 500 }));
    const failed = await send("GET", "goals");
    expect(failed.status).toBe(500);
    expect(await failed.json()).toMatchObject({ code: "ERR_INTERNAL", message: expect.stringContaining("Try again") });

    daemon.mockRejectedValueOnce(new Error("connect ECONNREFUSED"));
    const down = await send("GET", "goals");
    expect(down.status).toBe(503);
    expect(await down.json()).toMatchObject({ message: expect.stringContaining("ujima start") });
  });
});
