import {
  isDirectMessageThread,
  resolveDmPeerMemberId,
  SocketEventNames,
  type Message,
  type SocketEventName,
} from "@ujima/shared/browser";

interface EventBody {
  threadId?: string;
  message?: Partial<Message>;
  run?: { threadId?: string };
}

/** The sidebar conversation for a thread: the other member of a DM, or the channel itself. */
export function threadConversationId(
  threadId: string | undefined,
  currentMemberId: string,
  channels: readonly { id: string }[],
): string | undefined {
  if (!threadId) return undefined;
  if (isDirectMessageThread(threadId)) return resolveDmPeerMemberId(threadId, currentMemberId);
  return channels.some((channel) => channel.id === threadId) ? threadId : undefined;
}

/**
 * The conversation whose unread badge this event raises. Badges count messages
 * from other members, the same rule as `countMessagesSince` in the daemon: not
 * run events, approvals, trace records, edits or replies inside delegate threads.
 */
export function unreadConversationId(
  event: SocketEventName,
  payload: unknown,
  currentMemberId: string,
  channels: readonly { id: string }[],
): string | undefined {
  if (
    event !== SocketEventNames.channelMessage &&
    event !== SocketEventNames.threadMessage &&
    event !== SocketEventNames.dmMessage
  ) {
    return undefined;
  }
  const { message } = payload as EventBody;
  if (!message || message.senderId === currentMemberId) return undefined;
  if (message.metadata?.traceOnly || message.editedAt) return undefined;
  return threadConversationId(message.threadId, currentMemberId, channels);
}
