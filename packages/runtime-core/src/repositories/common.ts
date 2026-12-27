import type { SqliteDbHandle as DbHandle } from '@ujima/context-store';

type Row = Record<string, unknown>;

export function now(): string {
  return new Date().toISOString();
}

export function rowString(row: Row, key: string): string {
  const value = row[key];
  if (typeof value !== 'string') {
    throw new Error(`Expected string column "${key}"`);
  }
  return value;
}

export function optionalRowString(row: Row, key: string): string | undefined {
  const value = row[key];
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

export function parseJsonObject(value: unknown): Record<string, string[]> {
  if (typeof value !== 'string' || value.length === 0) {
    return {};
  }
  const parsed = JSON.parse(value) as unknown;
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return {};
  }
  return parsed as Record<string, string[]>;
}

export function parseJsonArray(value: unknown): string[] {
  if (typeof value !== 'string' || value.length === 0) {
    return [];
  }
  const parsed = JSON.parse(value) as unknown;
  return Array.isArray(parsed)
    ? parsed.filter((item): item is string => typeof item === 'string')
    : [];
}

export function parseJsonArrayRaw(value: unknown): unknown[] {
  if (typeof value !== 'string' || value.length === 0) {
    return [];
  }
  const parsed = JSON.parse(value) as unknown;
  return Array.isArray(parsed) ? parsed : [];
}

/**
 * Replace the channel_members rows for one tenant's channel. Scoping by
 * organization_id is required here and for threads: channel and thread ids are
 * only unique inside an organization, so deleting by id alone would wipe
 * another tenant's identically-named channel or thread.
 */
export function replaceChannelMemberLinks(
  db: DbHandle,
  organizationId: string,
  channelId: string,
  memberIds: string[],
): void {
  db.prepare(
    'DELETE FROM channel_members WHERE organization_id = ? AND channel_id = ?',
  ).run(organizationId, channelId);
  addChannelMemberLinks(db, organizationId, channelId, memberIds);
}

export function addChannelMemberLinks(
  db: DbHandle,
  organizationId: string,
  channelId: string,
  memberIds: string[],
): void {
  const insert = db.prepare(
    'INSERT OR IGNORE INTO channel_members (organization_id, channel_id, member_id) VALUES (?, ?, ?)',
  );
  for (const memberId of memberIds) {
    insert.run(organizationId, channelId, memberId);
  }
}

export function replaceThreadMemberLinks(
  db: DbHandle,
  organizationId: string,
  threadId: string,
  memberIds: string[],
): void {
  db.prepare('DELETE FROM thread_members WHERE organization_id = ? AND thread_id = ?').run(
    organizationId,
    threadId,
  );
  const insert = db.prepare(
    'INSERT OR IGNORE INTO thread_members (organization_id, thread_id, member_id) VALUES (?, ?, ?)',
  );
  for (const memberId of memberIds) {
    insert.run(organizationId, threadId, memberId);
  }
}
