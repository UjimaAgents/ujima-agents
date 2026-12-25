import { describe, expect, it } from "vitest";
import { SocketEventNames } from "@ujima/shared/browser";
import { unreadConversationId } from "./notification-events";

const CHANNELS = [{ id: "channel-general" }];
const unread = (event: Parameters<typeof unreadConversationId>[0], payload: unknown) =>
  unreadConversationId(event, payload, "owner", CHANNELS);

const message = (overrides: Record<string, unknown> = {}) => ({
  threadId: "channel-general",
  channelId: "channel-general",
  senderId: "agent-1",
  ...overrides,
});

describe("unreadConversationId", () => {
  it("counts a new channel message and a new direct message", () => {
    expect(
      unread(SocketEventNames.channelMessage, { channelId: "channel-general", message: message() }),
    ).toBe("channel-general");
    expect(
      unread(SocketEventNames.dmMessage, {
        message: message({ threadId: "dm:agent-1:owner", channelId: "dm:agent-1:owner" }),
      }),
    ).toBe("agent-1");
  });

  it("does not count run events or approvals", () => {
    const run = { threadId: "dm:agent-1:owner", agentId: "agent-1", status: "running" };
    expect(unread(SocketEventNames.runStarted, { run })).toBeUndefined();
    expect(unread(SocketEventNames.runUpdated, { run })).toBeUndefined();
    expect(unread(SocketEventNames.runCompleted, { run })).toBeUndefined();
    expect(
      unread(SocketEventNames.approvalRequested, { threadId: "dm:agent-1:owner", approval: { id: "a" } }),
    ).toBeUndefined();
  });

  it("does not count own messages, trace records, edits or delegate threads", () => {
    const channelMessage = (overrides: Record<string, unknown>) =>
      unread(SocketEventNames.channelMessage, {
        channelId: "channel-general",
        message: message(overrides),
      });
    expect(channelMessage({ senderId: "owner" })).toBeUndefined();
    expect(channelMessage({ metadata: { traceOnly: true } })).toBeUndefined();
    expect(channelMessage({ editedAt: "2026-05-03T10:00:00.000Z" })).toBeUndefined();
    expect(channelMessage({ threadId: "delegate:one" })).toBeUndefined();
    expect(
      unread(SocketEventNames.dmMessage, { message: message({ threadId: "dm:agent-1:someone-else" }) }),
    ).toBeUndefined();
  });
});
