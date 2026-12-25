import { beforeEach, describe, expect, it, vi } from "vitest";
import { handleWorkflowApiRequest } from "./workflow-api-router";

const { daemonFetch } = vi.hoisted(() => ({ daemonFetch: vi.fn() }));
vi.mock("@/server/ujima-daemon", () => ({
  daemonFetch,
  getSessionTokenFromCookie: () => Promise.resolve("session"),
}));

describe("workflow API proxy", () => {
  beforeEach(() => {
    daemonFetch.mockReset().mockResolvedValue(new Response("{}", { status: 200 }));
  });

  it.each([
    ["POST", { segment: "workflows" }, "/api/workflows"],
    ["PUT", { segment: "workflows", rest: ["w1"] }, "/api/workflows/w1"],
    ["POST", { segment: "workflow-runs", rest: ["r1", "transition"] }, "/api/workflow-runs/r1/transition"],
  ])("forwards the method and body of a %s request", async (method, params, daemonPath) => {
    const request = new Request(`http://localhost${daemonPath}`, { method, body: '{"action":"approve"}' });
    const response = await handleWorkflowApiRequest(method, request, Promise.resolve(params));
    expect(response.status).toBe(200);
    expect(daemonFetch).toHaveBeenCalledWith(
      daemonPath,
      { method, body: '{"action":"approve"}' },
      "session",
    );
  });
});
