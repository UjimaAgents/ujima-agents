import {
  SocketEventNames,
  SocketEventSchemas,
  eventThreadId,
  type SocketEventName,
} from '@ujima/shared';
import { SocketSubscribeSchema, type SocketSubscribe } from '@ujima/api-schema';
import { threadReaders } from '@ujima/orchestrator';
import type { Repository } from '@ujima/runtime-core';
import type { Server, Socket } from 'socket.io';

type SubscribeReply = { ok: true } | { ok: false; message: string };

/** Frequent, and only an open conversation shows them. */
const OPEN_THREAD_EVENTS: ReadonlySet<SocketEventName> = new Set([
  SocketEventNames.runChunk,
  SocketEventNames.runTokens,
  SocketEventNames.toolCalled,
  SocketEventNames.toolResult,
]);

// Ids are unique inside an organization only.
const orgRoom = (organizationId: string) => `org:${organizationId}`;
const memberRoom = (organizationId: string, memberId: string) => `member:${organizationId}:${memberId}`;
const threadRoom = (organizationId: string, threadId: string) => `thread:${organizationId}:${threadId}`;

export class RealtimeService {
  constructor(
    private readonly io: Server,
    private readonly repo: Repository,
  ) {
    this.io.on('connection', (socket: Socket) => {
      socket.on('subscribe', (raw, confirm?: (reply: SubscribeReply) => void) => {
        try {
          this.subscribe(socket, SocketSubscribeSchema.parse(raw));
          confirm?.({ ok: true });
        } catch (err) {
          const { message } = err as Error;
          socket.emit('error', { code: 'ERR_BAD_REQUEST', message });
          confirm?.({ ok: false, message });
        }
      });
    });
  }

  private subscribe(socket: Socket, { organizationId, memberId, threadId }: SocketSubscribe) {
    if (!this.repo.getOrganization(organizationId)) {
      throw new Error(`Organization not found: ${organizationId}`);
    }
    void socket.join(orgRoom(organizationId));
    void socket.join(memberRoom(organizationId, memberId));
    if (threadId) void socket.join(threadRoom(organizationId, threadId));
  }

  emit<T extends SocketEventName>(
    event: T,
    payload: { organizationId: string } & Record<string, unknown>,
  ) {
    SocketEventSchemas[event].parse(payload);
    const rooms = this.audience(event, payload);
    // Socket.IO sends to everybody when the list is empty.
    if (rooms.length > 0) this.io.to(rooms).emit(event, payload);
  }

  /** Senders do not choose who gets an event, so none of them can leak a private conversation. */
  private audience(event: SocketEventName, payload: { organizationId: string }): string[] {
    const { organizationId } = payload;
    const threadId = eventThreadId(payload);
    if (OPEN_THREAD_EVENTS.has(event)) return threadId ? [threadRoom(organizationId, threadId)] : [];
    const readers = threadId ? threadReaders(this.repo, organizationId, threadId) : null;
    return readers?.map((id) => memberRoom(organizationId, id)) ?? [orgRoom(organizationId)];
  }
}
