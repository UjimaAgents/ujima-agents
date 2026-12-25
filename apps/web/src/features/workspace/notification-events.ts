import {
  isDirectMessageThread,
  resolveDmPeerMemberId,
  SocketEventNames,
  type Message,
  type SocketEventName,
} from "@ujima/shared/browser";

import type { ApprovalCardData } from "./components/chat";
import type { SelectedConversation } from "./types";
import {
  agentOnlyThreadName,
  isAgentOnlyThread,
  type WorkspaceChannel,
  type WorkspaceMember,
} from "./workspace-store";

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

interface WorkspaceLists {
  channels: WorkspaceChannel[];
  members: WorkspaceMember[];
}

/** The conversation to open for a thread. */
export function threadConversation(
  threadId: string | undefined,
  currentMemberId: string,
  workspace: WorkspaceLists,
): SelectedConversation | undefined {
  if (threadId && isAgentOnlyThread(threadId, workspace)) {
    return { type: "channel", id: threadId, name: agentOnlyThreadName(threadId, workspace) ?? "Agent chat" };
  }
  const id = threadConversationId(threadId, currentMemberId, workspace.channels);
  const channel = workspace.channels.find((item) => item.id === id);
  if (channel) return { type: "channel", id: channel.id, name: channel.name };
  const member = workspace.members.find((item) => item.id === id);
  return member && { type: "agent", id: member.id, name: member.name };
}

/** Where a person can read and answer an approval. */
export function approvalConversation(
  approval: Pick<ApprovalCardData, "threadId" | "requestedByMemberId">,
  currentMemberId: string,
  workspace: WorkspaceLists,
): SelectedConversation | undefined {
  const asked = threadConversation(approval.threadId, currentMemberId, workspace);
  if (asked) return asked;
  const agent = workspace.members.find(
    (item) => item.id === approval.requestedByMemberId && item.kind === "agent",
  );
  return agent && { type: "agent", id: agent.id, name: agent.name };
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
