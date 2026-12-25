import { describe, expect, it } from "vitest";
import { applyResolvedApproval } from "./hooks/use-approval-resolution";
import {
  isAgentOnlyThread,
  mergeConversationUnreadCounts,
  normalizeConversationSelection,
  useWorkspaceStore,
  type WorkspaceChannel,
  type WorkspaceMember,
} from "./workspace-store";

describe("workspace-store helpers", () => {
  const channels: WorkspaceChannel[] = [
    { id: "general", name: "ops", kind: "general", topic: "", memberIds: [] },
    { id: "random", name: "random", kind: "general", topic: "", memberIds: [] },
  ];
  const members: WorkspaceMember[] = [
    {
      id: "ava",
      organizationId: "org",
      name: "Ava",
      kind: "agent",
      roleName: "assistant",
      presence: "offline",
    },
    {
      id: "bo",
      organizationId: "org",
      name: "Bo",
      kind: "agent",
      roleName: "assistant",
      presence: "offline",
    },
    {
      id: "human",
      organizationId: "org",
      name: "Human",
      kind: "human",
      roleName: "operator",
      presence: "offline",
    },
  ];

  it("keeps the latest channel or member name in the selected conversation", () => {
    expect(
      normalizeConversationSelection(
        { type: "channel", id: "general", name: "general" },
        channels,
        members,
      ),
    ).toEqual({ type: "channel", id: "general", name: "ops" });

    expect(
      normalizeConversationSelection(
        { type: "channel", id: "missing", name: "general" },
        channels,
        members,
      ),
    ).toBeUndefined();

    expect(
      normalizeConversationSelection(
        { type: "agent", id: "ava", name: "old name" },
        channels,
        members,
      ),
    ).toEqual({ type: "agent", id: "ava", name: "Ava" });
  });

  it("preserves local read state while seeding new unread counts from bootstrap", () => {
    expect(
      mergeConversationUnreadCounts(
        { general: 0, ava: 3, stale: 7 },
        { general: 4, random: 2, ava: 1 },
        channels,
        members,
      ),
    ).toEqual({ general: 0, random: 2, ava: 3 });
  });

  it("merges consecutive reasoning run chunks into one activity row", () => {
    const store = useWorkspaceStore.getState();
    store.resetConversationFeed("org:thread");

    for (let index = 0; index < 1_200; index += 1) {
      useWorkspaceStore.getState().appendRunChunk(undefined, {
        event_id: `chunk-${index}`,
        type: "run_chunk",
        publisher: "ava",
        timestamp: new Date(index).toISOString(),
        payload: {
          runId: "run-1",
          threadId: "thread",
          agentId: "ava",
          kind: "reasoning",
          delta: ".",
        },
      });
    }

    const activity = useWorkspaceStore.getState().activity;
    expect(activity).toHaveLength(1);
    expect((activity[0]?.payload as { delta?: string }).delta).toHaveLength(1_200);
  });

  it("deduplicates activity events within one store instance", () => {
    const store = useWorkspaceStore.getState();
    store.resetConversationFeed("org:thread:dedupe");
    const event = {
      event_id: "duplicate",
      type: "run_started" as const,
      publisher: "ava",
      timestamp: new Date().toISOString(),
      payload: { runId: "run-1", threadId: "thread" },
    };

    store.appendActivity(event);
    store.appendActivity(event);

    expect(useWorkspaceStore.getState().activity).toHaveLength(1);
  });

  it("rejects delayed run chunks from a previous conversation", () => {
    const event = {
      event_id: "stale-chunk",
      type: "run_chunk" as const,
      publisher: "ava",
      timestamp: new Date().toISOString(),
      payload: { runId: "run-1", threadId: "old-thread", agentId: "ava", kind: "text", delta: "old" },
    };
    useWorkspaceStore.getState().resetConversationFeed("org:current");
    useWorkspaceStore.getState().appendRunChunk(undefined, event, "org:old");
    expect(useWorkspaceStore.getState().activity).toHaveLength(0);
    useWorkspaceStore.getState().appendRunChunk(undefined, event, "org:current");
    expect(useWorkspaceStore.getState().activity).toHaveLength(1);
  });

  it("detects agent-only channels and DMs", () => {
    const state = {
      channels: [
        { id: "agents", name: "agents", kind: "general" as const, topic: "", memberIds: ["ava", "bo"] },
        { id: "mixed", name: "mixed", kind: "general" as const, topic: "", memberIds: ["ava", "human"] },
      ],
      members,
    };

    expect(isAgentOnlyThread("agents", state)).toBe(true);
    expect(isAgentOnlyThread("dm:ava:bo", state)).toBe(true);
    expect(isAgentOnlyThread("dm:ava:ava", state)).toBe(true);
    expect(isAgentOnlyThread("mixed", state)).toBe(false);
    expect(isAgentOnlyThread("dm:ava:human", state)).toBe(false);
  });

});

describe("pending approvals", () => {
  const approval = (id: string, runId: string, status = "pending") =>
    ({ id, runId, status, organizationId: "org" }) as never;
  const ids = () => useWorkspaceStore.getState().pendingApprovals.map((item) => item.id);

  it("follows requests, answers and finished runs in every conversation", () => {
    const store = useWorkspaceStore.getState();
    store.setPendingApprovals([approval("a", "run-1"), approval("b", "run-2")]);
    store.trackApproval(approval("c", "run-2"));
    store.trackApproval(approval("c", "run-2"));
    expect(ids()).toEqual(["a", "b", "c"]);

    store.trackApproval(approval("a", "run-1", "approved"));
    expect(ids()).toEqual(["b", "c"]);

    store.upsertGlobalActiveRun({ id: "run-2", status: "cancelled" } as never);
    expect(ids()).toEqual([]);
  });

  it("keeps an answer for another conversation out of the open one", () => {
    const store = useWorkspaceStore.getState();
    const request = (id: string, status: string) =>
      ({ ...(approval(id, `run-${id}`, status) as object), reason: "", requestedBy: "ava" }) as never;
    const card = { id: "here", title: "", description: "", status: "pending" } as const;
    store.replaceApprovals([card as never]);
    store.setPendingApprovals([request("here", "pending"), request("elsewhere", "pending")]);
    const logged = useWorkspaceStore.getState().activity.length;

    applyResolvedApproval(request("elsewhere", "approved"));
    expect(ids()).toEqual(["here"]);
    expect(useWorkspaceStore.getState().approvals.map((item) => item.id)).toEqual(["here"]);
    expect(useWorkspaceStore.getState().activity).toHaveLength(logged);

    applyResolvedApproval(request("here", "approved"));
    expect(ids()).toEqual([]);
    expect(useWorkspaceStore.getState().approvals).toMatchObject([{ id: "here", status: "approved" }]);
    expect(useWorkspaceStore.getState().activity).toHaveLength(logged + 1);
  });
});

describe("create modal state", () => {
  it("opens and closes the shared create-agent / create-channel modal", () => {
    const store = useWorkspaceStore;
    store.getState().openCreateModal("agent");
    expect(store.getState().createModal).toBe("agent");
    store.getState().openCreateModal("channel");
    expect(store.getState().createModal).toBe("channel");
    store.getState().closeCreateModal();
    expect(store.getState().createModal).toBeNull();
  });
});
