import type { SqliteDbHandle as DbHandle } from '@ujima/context-store';
import { MessageMetadataSchema, MessageSchema, type Attachment, type Message } from '@ujima/shared';
import { parseJsonArray, parseJsonArrayRaw, rowString, optionalRowString } from './common.js';
import { cursorWhereClause, decodeCursor, encodeCursor } from '@ujima/shared';
import { listMessageAttachmentsForMessageIds } from './attachments.js';

type Row = Record<string, unknown>;

export interface PaginatedMessages {
  data: Message[];
  nextCursor?: string;
  hasMore: boolean;
  searchRanks?: Record<string, number>;
}

function messagePage(db: DbHandle, rows: Row[], limit: number): PaginatedMessages {
  const hasMore = rows.length > limit;
  if (hasMore) rows.shift();
  const attachments = listMessageAttachmentsForMessageIds(
    db,
    rows.map((row) => rowString(row, 'id')),
  );
  const data = rows.map((row) =>
    rowToMessage(row, attachments.get(rowString(row, 'id'))),
  );
  const head = hasMore ? data[0] : undefined;
  return {
    data,
    hasMore,
    nextCursor: head ? encodeCursor(head.createdAt, head.id) : undefined,
  };
}

export function saveMessage(db: DbHandle, message: Message): Message {
  const payload = MessageSchema.parse(message);

  // L10 — persist the client-supplied idempotency key into the
  // metadata JSON blob so `findMessageByClientId` can recover it
  // on retry. We deliberately do not add a SQL column today; the
  // JSON-scan path is enough for the retry-glitch use case and
  // avoids a larger schema migration. Keep the blob shape:
  //   { ...metadata, clientMessageId: '...' }
  //
  // Race-safety: migration 021 created a UNIQUE partial index on
  // (organization_id, sender_id, json_extract(metadata,
  // '$.clientMessageId')). Two concurrent inserts with the same
  // (org, sender, clientMessageId) will both pass the application
  // lookup but only one will commit — the other hits
  // SQLITE_CONSTRAINT, and we recover by returning the row that
  // won the race. This matches the lookup-hit semantics in
  // conversations.ts (request returns the existing message,
  // wake-fanout fires only once).
  const metadataBlob: Record<string, unknown> = {
    ...(payload.metadata ?? {}),
    ...(payload.clientMessageId ? { clientMessageId: payload.clientMessageId } : {}),
  };

  try {
    db.prepare(
      `INSERT INTO messages (
        id,
        organization_id,
        thread_id,
        channel_id,
        parent_message_id,
        sender_id,
        sender_kind,
        kind,
        content,
        reasoning_content,
        input_tokens,
        output_tokens,
        mentions,
        tool_calls,
        metadata,
        created_at,
        edited_at,
        deleted_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      payload.id,
      payload.organizationId,
      payload.threadId,
      payload.channelId ?? null,
      payload.parentMessageId ?? null,
      payload.senderId,
      payload.senderKind,
      payload.kind,
      payload.content,
      payload.reasoningContent ?? null,
      payload.inputTokens ?? null,
      payload.outputTokens ?? null,
      JSON.stringify(payload.mentions),
      JSON.stringify(payload.toolCalls ?? []),
      JSON.stringify(metadataBlob),
      payload.createdAt,
      payload.editedAt ?? null,
      payload.deletedAt ?? null,
    );
    return payload;
  } catch (error) {
    if (isUniqueConstraintViolation(error) && payload.clientMessageId) {
      // Another concurrent insert won the race for this
      // clientMessageId. Recover by returning the winner — same
      // semantics as the lookup-hit path. No wake fanout from
      // this caller because we're not the one who inserted.
      const winner = findMessageByClientId(
        db,
        payload.organizationId,
        payload.senderId,
        payload.threadId,
        payload.clientMessageId,
      );
      if (winner) return winner;
    }
    throw error;
  }
}

/**
 * SQLite UNIQUE constraint detection. Bun's sqlite + better-sqlite3
 * both surface the constraint as a regular Error with the code
 * `SQLITE_CONSTRAINT_UNIQUE` (or the broader `SQLITE_CONSTRAINT`).
 * String-matching the message keeps this driver-agnostic.
 */
function isUniqueConstraintViolation(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const err = error as { code?: unknown; message?: unknown };
  if (typeof err.code === 'string') {
    if (err.code === 'SQLITE_CONSTRAINT_UNIQUE') return true;
    if (err.code === 'SQLITE_CONSTRAINT') return true;
  }
  if (typeof err.message === 'string') {
    if (/UNIQUE\s+constraint\s+failed/i.test(err.message)) return true;
  }
  return false;
}

export function updateMessage(db: DbHandle, message: Message): Message {
  const payload = MessageSchema.parse(message);

  // B4 fix — preserve `clientMessageId` inside the stored metadata
  // blob on update, matching the saveMessage path. Without this,
  // any edit / re-publish / compaction strips the idempotency
  // token and a subsequent retry would no longer dedupe.
  // Reactions are only added. Keep those that the caller's older copy does not have.
  const stored = getMessage(db, payload.organizationId, payload.id)?.metadata;
  const reactions = [...(stored?.reactions ?? [])];
  for (const added of payload.metadata?.reactions ?? []) {
    if (!reactions.some((r) => r.memberId === added.memberId && r.emoji === added.emoji)) reactions.push(added);
  }
  const takenBy = payload.metadata?.takenBy ?? stored?.takenBy;
  const metadata = {
    ...payload.metadata,
    ...(reactions.length ? { reactions } : {}),
    ...(takenBy ? { takenBy } : {}),
  };
  const metadataBlob: Record<string, unknown> = {
    ...metadata,
    ...(payload.clientMessageId ? { clientMessageId: payload.clientMessageId } : {}),
  };

  db.prepare(
    `UPDATE messages
        SET thread_id = ?,
            channel_id = ?,
            parent_message_id = ?,
            sender_id = ?,
            sender_kind = ?,
            kind = ?,
            content = ?,
            reasoning_content = ?,
            input_tokens = ?,
            output_tokens = ?,
            mentions = ?,
            tool_calls = ?,
            metadata = ?,
            edited_at = ?,
            deleted_at = ?
      WHERE organization_id = ? AND id = ?`,
  ).run(
    payload.threadId,
    payload.channelId ?? null,
    payload.parentMessageId ?? null,
    payload.senderId,
    payload.senderKind,
    payload.kind,
    payload.content,
    payload.reasoningContent ?? null,
    payload.inputTokens ?? null,
    payload.outputTokens ?? null,
    JSON.stringify(payload.mentions),
    JSON.stringify(payload.toolCalls ?? []),
    JSON.stringify(metadataBlob),
    payload.editedAt ?? null,
    payload.deletedAt ?? null,
    payload.organizationId,
    payload.id,
  );

  return { ...payload, metadata };
}

export function getMessage(
  db: DbHandle,
  organizationId: string,
  messageId: string,
): Message | null {
  const row = db
    .prepare('SELECT * FROM messages WHERE organization_id = ? AND id = ?')
    .get(organizationId, messageId) as Row | null;

  if (!row) return null;
  const attachments = listMessageAttachmentsForMessageIds(db, [messageId]).get(messageId);
  return rowToMessage(row, attachments);
}

/**
 * L10 — idempotency lookup. Searches for a previously saved message
 * whose metadata JSON blob carries the same `clientMessageId` from
 * the same sender in the same org and thread. Uses SQLite's
 * json_extract so the scan is bounded by the (org, sender, thread)
 * prefix on the messages table; even on busy orgs this is cheap
 * because clientMessageId dedup only runs when the client explicitly
 * sends one (so only for retried POSTs).
 */
export function findMessageByClientId(
  db: DbHandle,
  organizationId: string,
  senderId: string,
  threadId: string,
  clientMessageId: string,
): Message | null {
  const row = db
    .prepare(
      `SELECT * FROM messages
       WHERE organization_id = ? AND sender_id = ? AND thread_id = ?
         AND json_extract(metadata, '$.clientMessageId') = ?
       ORDER BY created_at DESC, id DESC
       LIMIT 1`,
    )
    .get(organizationId, senderId, threadId, clientMessageId) as Row | null;

  if (!row) return null;
  const messageId = rowString(row, 'id');
  const attachments = listMessageAttachmentsForMessageIds(db, [messageId]).get(messageId);
  return rowToMessage(row, attachments);
}

export function getLatestHumanMessageInThread(
  db: DbHandle,
  organizationId: string,
  threadId: string,
): Message | null {
  const row = db
    .prepare(
      `SELECT * FROM messages
       WHERE organization_id = ? AND thread_id = ? AND kind = 'human'
       ORDER BY created_at DESC, id DESC
       LIMIT 1`,
    )
    .get(organizationId, threadId) as Row | null;

  if (!row) return null;
  const messageId = rowString(row, 'id');
  const attachments = listMessageAttachmentsForMessageIds(db, [messageId]).get(messageId);
  return rowToMessage(row, attachments);
}

export function listMessages(
  db: DbHandle,
  organizationId: string,
  threadId: string,
  cursor?: string,
  limit = 50,
): PaginatedMessages {
  const params: (string | number)[] = [organizationId, threadId];
  let innerQuery = 'SELECT * FROM messages WHERE organization_id = ? AND thread_id = ?';

  const decoded = decodeCursor(cursor);
  if (decoded) {
    const { sql, params: cursorParams } = cursorWhereClause(decoded, 'created_at', 'id');
    innerQuery += ` AND ${sql}`;
    params.push(...cursorParams);
  }

  innerQuery += ' ORDER BY created_at DESC, id DESC LIMIT ?';
  params.push(limit + 1);

  const query = `SELECT * FROM (${innerQuery}) ORDER BY created_at ASC, id ASC`;
  const rows = db.prepare(query).all(...params) as Row[];

  return messagePage(db, rows, limit);
}

// Trace records and compacted sources are hidden from unread counts.
const VISIBLE_MESSAGE = `COALESCE(json_extract(metadata, '$.traceOnly'), 0) = 0
    AND json_extract(metadata, '$.compactedInto') IS NULL`;

/** Use each thread's read cursor as the lower bound of its history index scan. */
export function countUnreadByThread(
  db: DbHandle,
  organizationId: string,
  memberId: string,
  threadIds: readonly string[],
): Map<string, number> {
  if (!threadIds.length) return new Map();
  const rows = db.prepare(
    `SELECT requested.value AS thread_id,
       (SELECT COUNT(*) FROM messages
        WHERE organization_id = ? AND thread_id = requested.value
          AND created_at > COALESCE(r.last_read_at, '')
          AND sender_id <> ? AND ${VISIBLE_MESSAGE}) AS unread
     FROM json_each(?) AS requested
     LEFT JOIN conversation_reads AS r
       ON r.organization_id = ? AND r.member_id = ? AND r.thread_id = requested.value`,
  ).all(organizationId, memberId, JSON.stringify(threadIds), organizationId, memberId) as {
    thread_id: string; unread: number;
  }[];
  return new Map(rows.map(({ thread_id, unread }) => [thread_id, unread]));
}

/** The newest message people see in each thread. */
export function lastMessageByThread(
  db: DbHandle,
  organizationId: string,
  threadIds: readonly string[],
): Map<string, { senderId: string; content: string }> {
  const rows = db.prepare(
    `SELECT requested.value AS thread_id, m.sender_id, m.content
     FROM json_each(?) AS requested
     JOIN messages AS m ON m.rowid = (
       SELECT rowid FROM messages
        WHERE organization_id = ? AND thread_id = requested.value
          AND kind <> 'system' AND content <> '' AND ${VISIBLE_MESSAGE}
        ORDER BY created_at DESC, id DESC LIMIT 1)`,
  ).all(JSON.stringify(threadIds), organizationId) as { thread_id: string; sender_id: string; content: string }[];
  return new Map(rows.map((row) => [row.thread_id, { senderId: row.sender_id, content: row.content }]));
}

/** Files whose name has every term, newest first, each with the last message that carries it. */
export function searchThreadFiles(
  db: DbHandle,
  organizationId: string,
  threadIds: readonly string[],
  terms: readonly string[],
  limit: number,
): { id: string; filename: string; messageId: string; threadId: string; senderId: string; createdAt: string }[] {
  return db.prepare(
    `SELECT a.id, a.filename, m.id AS messageId, m.thread_id AS threadId, m.sender_id AS senderId,
            MAX(m.created_at) AS createdAt
     FROM attachments AS a
     JOIN message_attachments AS ma ON ma.attachment_id = a.id
     JOIN messages AS m ON m.id = ma.message_id
     WHERE a.organization_id = ? AND m.thread_id IN (SELECT value FROM json_each(?)) AND ${VISIBLE_MESSAGE}
       ${terms.map(() => 'AND instr(lower(a.filename), ?) > 0').join(' ')}
     GROUP BY a.id ORDER BY createdAt DESC LIMIT ?`,
  ).all(organizationId, JSON.stringify(threadIds), ...terms, limit) as never;
}

export function countMessagesSince(
  db: DbHandle,
  organizationId: string,
  threadId: string,
  input: {
    since?: string;
    excludeSenderId?: string;
  } = {},
): number {
  const params: (string | number)[] = [organizationId, threadId];
  let query = `SELECT COUNT(*) AS count FROM messages WHERE organization_id = ? AND thread_id = ?
    AND ${VISIBLE_MESSAGE}`;

  if (input.since) {
    query += ' AND created_at > ?';
    params.push(input.since);
  }
  if (input.excludeSenderId) {
    query += ' AND sender_id <> ?';
    params.push(input.excludeSenderId);
  }

  const row = db.prepare(query).get(...params) as { count?: number } | undefined;
  return typeof row?.count === 'number' ? row.count : 0;
}

/** The messages of a thread or channel that no summary has replaced, oldest first. */
export function listUncompactedMessages(
  db: DbHandle,
  organizationId: string,
  scope: { threadId: string } | { channelId: string },
): Message[] {
  const [column, id] = 'threadId' in scope ? ['thread_id', scope.threadId] : ['channel_id', scope.channelId];
  const rows = db.prepare(
    `SELECT * FROM messages
     WHERE organization_id = ?
       AND ${column} = ?
       AND json_extract(metadata, '$.compactedInto') IS NULL
     ORDER BY created_at ASC, id ASC`,
  ).all(organizationId, id) as Row[];
  return messagePage(db, rows, rows.length).data;
}

export interface TokenUsageRow {
  memberId: string;
  /** UTC date, YYYY-MM-DD. */
  day: string;
  inputTokens: number;
  outputTokens: number;
}

/**
 * Tokens of the runs since `since`, per member and day, newest day first.
 * Older runs have no tokens of their own, so theirs come from their messages.
 */
export function listTokenUsage(db: DbHandle, organizationId: string, since: string): TokenUsageRow[] {
  return db.prepare(
    `WITH used AS (
       SELECT agent_id AS member_id, started_at AS at, input_tokens, output_tokens
         FROM runs
        WHERE organization_id = ? AND started_at >= ? AND output_tokens IS NOT NULL
       UNION ALL
       SELECT sender_id, created_at, input_tokens, output_tokens
         FROM messages
        WHERE organization_id = ? AND created_at >= ?
          AND COALESCE(input_tokens, output_tokens) IS NOT NULL
          AND NOT EXISTS (
            SELECT 1 FROM runs
             WHERE runs.id = json_extract(messages.metadata, '$.runId') AND runs.output_tokens IS NOT NULL
          )
     )
     SELECT member_id AS memberId,
            substr(at, 1, 10) AS day,
            SUM(COALESCE(input_tokens, 0)) AS inputTokens,
            SUM(COALESCE(output_tokens, 0)) AS outputTokens
       FROM used
      GROUP BY day, member_id
      ORDER BY day DESC, member_id`,
  ).all(organizationId, since, organizationId, since) as TokenUsageRow[];
}

/** Size of the messages that no summary has replaced, with the tool work of their runs. */
export function countUncompactedMessageChars(
  db: DbHandle,
  organizationId: string,
  threadId: string,
): number {
  const row = db.prepare(
    `WITH visible AS (
       SELECT LENGTH(content) + LENGTH(tool_calls) AS chars, json_extract(metadata, '$.runId') AS run_id
       FROM messages
       WHERE organization_id = ?
         AND thread_id = ?
         AND json_extract(metadata, '$.compactedInto') IS NULL
     )
     SELECT
       (SELECT COALESCE(SUM(chars), 0) FROM visible)
       + (SELECT COALESCE(SUM(LENGTH(input) + LENGTH(COALESCE(output, ''))), 0)
          FROM run_steps
          WHERE organization_id = ? AND run_id IN (SELECT run_id FROM visible)) AS count`,
  ).get(organizationId, threadId, organizationId) as { count?: number } | undefined;
  return typeof row?.count === 'number' ? row.count : 0;
}

export function listChannelMessages(
  db: DbHandle,
  organizationId: string,
  channelId: string,
  options: {
    cursor?: string;
    since?: string;
    limit?: number;
  } = {},
): PaginatedMessages {
  const limit = options.limit ?? 50;
  const params: (string | number)[] = [organizationId, channelId];
  let innerQuery = 'SELECT * FROM messages WHERE organization_id = ? AND channel_id = ?';

  if (options.since) {
    innerQuery += ' AND created_at >= ?';
    params.push(options.since);
  }
  const decoded = decodeCursor(options.cursor);
  if (decoded) {
    const { sql, params: cursorParams } = cursorWhereClause(decoded, 'created_at', 'id');
    innerQuery += ` AND ${sql}`;
    params.push(...cursorParams);
  }

  innerQuery += ' ORDER BY created_at DESC, id DESC LIMIT ?';
  params.push(limit + 1);

  const query = `SELECT * FROM (${innerQuery}) ORDER BY created_at ASC, id ASC`;
  const rows = db.prepare(query).all(...params) as Row[];
  return messagePage(db, rows, limit);
}

/** One channel with all its threads, or a set of threads. */
export type MessageSearchScope = string | { threadIds: readonly string[] };

export interface MessageSearchOptions {
  cursor?: string;
  since?: string;
  limit?: number;
  ranked?: boolean;
  /** Also match words that only start with a search term. */
  prefix?: boolean;
}

function searchScopeClause(scope: MessageSearchScope): { sql: string; param: string } {
  return typeof scope === 'string'
    ? { sql: 'channel_id = ?', param: scope }
    : { sql: 'thread_id IN (SELECT value FROM json_each(?))', param: JSON.stringify(scope.threadIds) };
}

export function searchChannelMessages(
  db: DbHandle,
  organizationId: string,
  scope: MessageSearchScope,
  queryText: string,
  options: MessageSearchOptions = {},
): PaginatedMessages {
  const limit = options.limit ?? 50;
  const terms = normalizeSearchTerms(queryText);
  const safeFtsQuery = buildSafeFtsQuery(terms, options.prefix);
  const scopeClause = searchScopeClause(scope);
  const params: (string | number)[] = [organizationId, scopeClause.param, safeFtsQuery];
  let innerQuery = `
    SELECT m.*, bm25(messages_fts) AS search_rank
      FROM messages_fts f
      JOIN messages m ON m.rowid = f.rowid
     WHERE m.organization_id = ?
       AND m.${scopeClause.sql}
       AND messages_fts MATCH ?
  `;

  if (options.since) {
    innerQuery += ' AND m.created_at >= ?';
    params.push(options.since);
  }
  const decoded = decodeCursor(options.cursor);
  if (decoded) {
    const { sql, params: cursorParams } = cursorWhereClause(decoded, 'm.created_at', 'm.id');
    innerQuery += ` AND ${sql}`;
    params.push(...cursorParams);
  }

  innerQuery += options.ranked
    ? ' ORDER BY search_rank ASC, m.created_at DESC, m.id DESC LIMIT ?'
    : ' ORDER BY m.created_at DESC, m.id DESC LIMIT ?';
  params.push(limit + 1);

  try {
    const query = options.ranked
      ? innerQuery
      : `SELECT * FROM (${innerQuery}) ORDER BY created_at ASC, id ASC`;
    const rows = db.prepare(query).all(...params) as Row[];
    const hasMore = rows.length > limit;
    if (hasMore) {
      if (options.ranked) {
        rows.pop();
      } else {
        rows.shift();
      }
    }
    const attachmentsByMessageId = listMessageAttachmentsForMessageIds(
      db,
      rows.map((row) => rowString(row, 'id')),
    );
    const data = rows.map((row) => rowToMessage(row, attachmentsByMessageId.get(rowString(row, 'id'))));
    const head = hasMore ? data[0] : undefined;
    const searchRanks = options.ranked
      ? Object.fromEntries(data.map((message, index) => [message.id, rowSearchRank(rows[index])]))
      : undefined;
    return {
      data,
      hasMore,
      nextCursor: options.ranked ? undefined : head ? encodeCursor(head.createdAt, head.id) : undefined,
      ...(searchRanks ? { searchRanks } : {}),
    };
  } catch {
    // User-entered search text can contain broken FTS syntax like unmatched
    // quotes. Fall back to substring search instead of surfacing an SQL error.
    return searchChannelMessagesBySubstring(db, organizationId, scope, terms, options);
  }
}

function rowSearchRank(row: Row | undefined): number {
  if (!row) return Number.POSITIVE_INFINITY;
  const raw = row['search_rank'];
  const rank = typeof raw === 'number' ? raw : typeof raw === 'string' ? Number(raw) : NaN;
  return Number.isFinite(rank) ? rank : Number.POSITIVE_INFINITY;
}

function rowToMessage(row: Row, attachments: Attachment[] = []): Message {
  const kind = rowString(row, 'kind');
  const content = rowString(row, 'content');
  const { metadata, clientMessageId } = parseRowMetadata(row.metadata);
  const inputTokens = rowInteger(row, 'input_tokens');
  const outputTokens = rowInteger(row, 'output_tokens');
  return MessageSchema.parse({
    id: rowString(row, 'id'),
    organizationId: rowString(row, 'organization_id'),
    threadId: rowString(row, 'thread_id'),
    channelId: optionalRowString(row, 'channel_id'),
    parentMessageId: optionalRowString(row, 'parent_message_id'),
    senderId: rowString(row, 'sender_id'),
    senderKind: rowString(row, 'sender_kind'),
    kind,
    content,
    reasoningContent: optionalRowString(row, 'reasoning_content'),
    ...(inputTokens !== undefined ? { inputTokens } : {}),
    ...(outputTokens !== undefined ? { outputTokens } : {}),
    mentions: parseJsonArray(row.mentions),
    toolCalls: parseJsonArrayRaw(row.tool_calls),
    attachments,
    ...(metadata ? { metadata } : {}),
    ...(clientMessageId ? { clientMessageId } : {}),
    createdAt: rowString(row, 'created_at'),
    editedAt: optionalRowString(row, 'edited_at'),
    deletedAt: optionalRowString(row, 'deleted_at'),
  });
}

/**
 * Split the stored metadata blob into the structured metadata
 * (parsed by MessageMetadataSchema) and the top-level
 * `clientMessageId` field. L10 — clientMessageId is persisted
 * inside the same blob to avoid a SQL migration, but exposed as
 * a top-level field on the parsed Message.
 */
function parseRowMetadata(raw: unknown): {
  metadata: Message['metadata'];
  clientMessageId?: string;
} {
  if (typeof raw !== 'string' || raw.length === 0 || raw === '{}') {
    return { metadata: undefined };
  }
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const clientMessageId =
      typeof parsed.clientMessageId === 'string' && parsed.clientMessageId.length > 0
        ? parsed.clientMessageId
        : undefined;
    // Strip clientMessageId out before letting the metadata schema
    // see it — the schema doesn't declare it, and `.strict()` is
    // not used so unknown keys are dropped silently, but being
    // explicit keeps the contract clear.
    const { clientMessageId: _, ...rest } = parsed;
    void _;
    const result = MessageMetadataSchema.safeParse(rest);
    if (!result.success || result.data === undefined) {
      return { metadata: undefined, clientMessageId };
    }
    const metadata =
      Object.keys(result.data).length > 0 ? result.data : undefined;
    return { metadata, clientMessageId };
  } catch {
    return { metadata: undefined };
  }
}

function rowInteger(row: Row, key: string): number | undefined {
  const value = row[key];
  if (typeof value === 'number' && Number.isInteger(value) && value >= 0) {
    return value;
  }
  if (typeof value === 'string' && value.length > 0) {
    const parsed = Number.parseInt(value, 10);
    return Number.isInteger(parsed) && parsed >= 0 ? parsed : undefined;
  }
  return undefined;
}

function normalizeSearchTerms(queryText: string): string[] {
  const terms = queryText
    .trim()
    .split(/\s+/)
    .map((term) => term.trim())
    .filter(Boolean);
  // The index holds words only: a lone "&" or emoji would match nothing.
  const words = terms.filter((term) => /[\p{L}\p{N}]/u.test(term));
  if (words.length > 0) return words;
  return terms.length > 0 ? terms : [queryText.trim()];
}

function buildSafeFtsQuery(terms: string[], prefix = false): string {
  return terms.map((term) => `"${term.replaceAll('"', '""')}"${prefix ? '*' : ''}`).join(' AND ');
}

function searchChannelMessagesBySubstring(
  db: DbHandle,
  organizationId: string,
  scope: MessageSearchScope,
  terms: string[],
  options: MessageSearchOptions,
): PaginatedMessages {
  const limit = options.limit ?? 50;
  const scopeClause = searchScopeClause(scope);
  const params: (string | number)[] = [organizationId, scopeClause.param];
  let innerQuery = `SELECT * FROM messages WHERE organization_id = ? AND ${scopeClause.sql}`;

  for (const term of terms) {
    innerQuery += " AND lower(content) LIKE ? ESCAPE '\\'";
    params.push(`%${escapeLikePattern(term.toLowerCase())}%`);
  }

  if (options.since) {
    innerQuery += ' AND created_at >= ?';
    params.push(options.since);
  }
  const decoded = decodeCursor(options.cursor);
  if (decoded) {
    const { sql, params: cursorParams } = cursorWhereClause(decoded, 'created_at', 'id');
    innerQuery += ` AND ${sql}`;
    params.push(...cursorParams);
  }

  innerQuery += ' ORDER BY created_at DESC, id DESC LIMIT ?';
  params.push(limit + 1);

  const query = `SELECT * FROM (${innerQuery}) ORDER BY created_at ASC, id ASC`;
  const rows = db.prepare(query).all(...params) as Row[];
  return messagePage(db, rows, limit);
}

function escapeLikePattern(value: string): string {
  return value.replaceAll('\\', '\\\\').replaceAll('%', '\\%').replaceAll('_', '\\_');
}
