import { afterEach, describe, expect, it, vi } from "vitest";
import { resolveWorkflowGate, workflowApprovalToCard } from "./use-workflow-approvals";

function gateCard(id: string) {
  return workflowApprovalToCard({
    id,
    workflowRunId: "wr-1",
    workflowName: "Ship it",
    nodeId: `node-${id}`,
    prompt: "",
    channelId: "general",
    requestedBy: "owner",
    createdAt: "2026-01-01T00:00:00.000Z",
  });
}

describe("resolveWorkflowGate", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("sends a new key for each gate of a run, and the same key for a double click", async () => {
    const keys: string[] = [];
    vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
      keys.push(JSON.parse(String(init.body)).idempotency_key);
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    });

    await resolveWorkflowGate(gateCard("gate-1"), "allow_once");
    await resolveWorkflowGate(gateCard("gate-1"), "allow_once");
    await resolveWorkflowGate(gateCard("gate-2"), "allow_once");

    expect(keys[1]).toBe(keys[0]);
    expect(keys[2]).not.toBe(keys[0]);
  });
});
