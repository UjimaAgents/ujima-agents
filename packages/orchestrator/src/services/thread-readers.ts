import type { Channel, ConversationThread } from '@ujima/shared';
import type { ApiRepository } from './repository-reader.js';

type ThreadReaderRepository = Pick<ApiRepository, 'getThread' | 'getChannel' | 'listMembers'>;

/** The only members who may read a thread, or null when every member may. */
export function threadReaders(
  repo: ThreadReaderRepository,
  organizationId: string,
  threadId: string,
): string[] | null {
  const thread = repo.getThread(organizationId, threadId);
  const channel = repo.getChannel(organizationId, thread?.channelId ?? threadId);
  return resolveThreadReaders(thread, channel, () => agentMemberIds(repo, organizationId));
}

export function agentMemberIds(repo: Pick<ApiRepository, 'listMembers'>, organizationId: string): Set<string> {
  return new Set(
    repo.listMembers(organizationId).filter((member) => member.kind === 'agent').map((member) => member.id),
  );
}

export function resolveThreadReaders(
  thread: ConversationThread | null,
  channel: Channel | null,
  getAgentIds: () => ReadonlySet<string>,
): string[] | null {
  if (channel && channel.kind !== 'self' && channel.kind !== 'dm') return null;

  const readers = [...new Set([...(thread?.memberIds ?? []), ...(channel?.memberIds ?? [])])];
  const agentIds = getAgentIds();
  // People may watch the conversations that only agents take part in.
  return readers.length > 0 && readers.every((id) => agentIds.has(id)) ? null : readers;
}

/** Work without a thread belongs to the whole workspace. */
export function canReadThread(
  repo: ThreadReaderRepository,
  organizationId: string,
  threadId: string | undefined,
  memberId: string,
): boolean {
  if (!threadId) return true;
  return threadReaders(repo, organizationId, threadId)?.includes(memberId) ?? true;
}
