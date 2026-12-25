import type { BootstrapResponse } from "@ujima/api-schema";
import type { WsFrame } from "@ujima/api-schema";
import type { ReasoningEffort, SocketEventName } from "@ujima/shared/browser";
import { getDirectMessageThreadId } from "@ujima/shared/browser";
import type { SelectedConversation } from "./types";

export interface ConversationTransport {
  organizationId: string;
  threadId: string;
  recipientId?: string;
  channelIds: string[];
  threadIds: string[];
  memberIds: string[];
}

export interface ConversationMessageMetadata {
  goalMode?: boolean;
  scheduleMode?: boolean;
  reasoningEffort?: ReasoningEffort;
  /**
   * Trace-only messages carry an agent's reasoning for a silent
   * (channel.pass) turn with empty `content`. They feed the reasoning
   * trace but must NOT render as (blank) bubbles in the channel timeline.
   */
  traceOnly?: boolean;
}

export type ConversationStreamEnvelope =
  | { type: "ready" }
  | { type: "error"; message: string }
  | { type: "frame"; frame: WsFrame }
  | { type: "socket"; event: SocketEventName; payload: unknown };

/** What the stream carries once it is open. */
export type ConversationLiveEnvelope = Exclude<
  ConversationStreamEnvelope,
  { type: "ready" } | { type: "error" }
>;

export function parseStreamEnvelope(value: string): ConversationStreamEnvelope | null {
  try {
    const parsed = JSON.parse(value) as ConversationStreamEnvelope;
    if (!parsed || typeof parsed !== "object" || !("type" in parsed)) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function buildConversationStreamParams(transport: ConversationTransport): URLSearchParams {
  const params = new URLSearchParams({
    organizationId: transport.organizationId,
    threadId: transport.threadId,
  });
  for (const channelId of transport.channelIds) {
    params.append("channelIds", channelId);
  }
  for (const memberId of transport.memberIds) {
    params.append("memberIds", memberId);
  }
  for (const threadId of transport.threadIds) {
    params.append("threadIds", threadId);
  }
  return params;
}

export function buildConversationMessagePayload(
  transport: ConversationTransport,
  conversationType: SelectedConversation["type"],
  conversationId: string,
  senderId: string,
  content: string,
  parentMessageId?: string,
  attachmentIds?: string[],
  metadata?: ConversationMessageMetadata,
  clientMessageId?: string,
):
  | {
      organizationId: string;
      senderId: string;
      recipientId: string;
      content: string;
      attachmentIds?: string[];
      parentMessageId?: string;
      metadata?: ConversationMessageMetadata;
      clientMessageId?: string;
    }
  | {
      organizationId: string;
      senderId: string;
      threadId: string;
      channelId?: string;
      content: string;
      attachmentIds?: string[];
      parentMessageId?: string;
      metadata?: ConversationMessageMetadata;
      clientMessageId?: string;
    } {
  if (transport.recipientId) {
    return {
      organizationId: transport.organizationId,
      senderId,
      recipientId: transport.recipientId,
      content,
      attachmentIds,
      parentMessageId,
      ...(metadata ? { metadata } : {}),
      ...(clientMessageId ? { clientMessageId } : {}),
    };
  }

  return {
    organizationId: transport.organizationId,
    senderId,
    threadId: transport.threadId,
    channelId: conversationType === "channel" ? conversationId : undefined,
    content,
    attachmentIds,
    parentMessageId,
    ...(metadata ? { metadata } : {}),
    ...(clientMessageId ? { clientMessageId } : {}),
  };
}

export function resolveConversationTransport(
  bootstrap: BootstrapResponse,
  conversation: SelectedConversation,
): ConversationTransport | null {
  const organizationId = bootstrap.organization?.id;
  const senderId = bootstrap.auth.member?.id;
  if (!organizationId || !senderId) return null;

  if (conversation.type === "channel") {
    return {
      organizationId,
      threadId: conversation.id,
      channelIds: [conversation.id],
      threadIds: [conversation.id],
      memberIds: [],
    };
  }

  const threadId = getDirectMessageThreadId(senderId, conversation.id);
  return {
    organizationId,
    threadId,
    recipientId: conversation.id,
    channelIds: [threadId],
    threadIds: [threadId],
    memberIds: [senderId, conversation.id],
  };
}
