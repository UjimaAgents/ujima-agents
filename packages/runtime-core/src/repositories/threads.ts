import type { SqliteDbHandle as DbHandle } from '@ujima/context-store';
import { ConversationThreadSchema, type ConversationThread } from '@ujima/shared';
import {
  addChannelMemberLinks,
  now,
  optionalRowString,
  replaceThreadMemberLinks,
  rowString,
} from './common.js';

type Row = Record<string, unknown>;

export function saveThread(db: DbHandle, thread: ConversationThread): ConversationThread {
  const payload = ConversationThreadSchema.parse({
    ...thread,
    memberIds: thread.memberIds ?? [],
  });

  db.prepare(
    `INSERT INTO threads (id, organization_id, channel_id, title, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(organization_id, id) DO UPDATE SET
       channel_id = excluded.channel_id,
       title = excluded.title,
       updated_at = excluded.updated_at`,
  ).run(
    payload.id,
    payload.organizationId,
    payload.channelId ?? null,
    payload.title,
    payload.createdAt,
    now(),
  );

  replaceThreadMemberLinks(db, payload.organizationId, payload.id, payload.memberIds);
  // A new channel gets its first members from its own thread. Delegate and
  // workflow threads have their own members, which must not reach the channel.
  if (payload.id === payload.channelId) {
    addChannelMemberLinks(db, payload.organizationId, payload.id, payload.memberIds);
  }
  return payload;
}

export function ensureThread(
  db: DbHandle,
  thread: ConversationThread,
): ConversationThread {
  const existing = getThread(db, thread.organizationId, thread.id);
  return existing ?? saveThread(db, thread);
}

export function getThread(
  db: DbHandle,
  organizationId: string,
  threadId: string,
): ConversationThread | null {
  const row = db
    .prepare('SELECT * FROM threads WHERE organization_id = ? AND id = ?')
    .get(organizationId, threadId) as Row | null;

  if (!row) {
    return null;
  }

  return ConversationThreadSchema.parse({
    id: rowString(row, 'id'),
    organizationId: rowString(row, 'organization_id'),
    channelId: optionalRowString(row, 'channel_id'),
    memberIds: listThreadMemberIds(db, organizationId, threadId),
    title: rowString(row, 'title'),
    createdAt: rowString(row, 'created_at'),
  });
}

function listThreadMemberIds(db: DbHandle, organizationId: string, threadId: string): string[] {
  const rows = db
    .prepare(
      'SELECT member_id FROM thread_members WHERE organization_id = ? AND thread_id = ? ORDER BY member_id ASC',
    )
    .all(organizationId, threadId) as { member_id: string }[];

  return rows.map((row) => row.member_id);
}
