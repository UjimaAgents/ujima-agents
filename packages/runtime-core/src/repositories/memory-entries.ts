import type { SqliteDbHandle as DbHandle } from '@ujima/context-store';
import { MemoryEntrySchema, type MemoryEntry, type MemoryEntryKind } from '@ujima/shared';
import { optionalRowString, rowString } from './common.js';
import Fuse from 'fuse.js';

type Row = Record<string, unknown>;

/** Most recent entries that a query or a key prefix is matched against. */
const RECALL_SCAN_LIMIT = 500;

/** Words that carry no topic, so a full question matches on the words that do. */
const QUERY_STOP_WORDS = new Set(
  ('a about after all also am an and any are as at be been before but by can could did do does for from get had has '
    + 'have he her him his how i if in into is it its just like me my no not of on or our out she should so some than '
    + 'that the their them then there they this to up us use was we were what when where which who why will with would '
    + 'you your').split(' '),
);

/** Topic words without common endings, so "deployment" finds "deploys". */
function recallTerms(text: string): string[] {
  return (text.match(/[\p{L}\p{M}\p{N}_]+/gu) ?? [])
    .filter((word) => word.length > 1 && !QUERY_STOP_WORDS.has(word))
    .map((word) => word.replace(/(?<=.{4})(ments?|ing|ed|s)$/, ''));
}

/**
 * Sentinel value stored for `memory_entries.member_id` when a write is
 * org-scoped (`memberId === undefined` in the public API). SQLite
 * treats NULL as distinct in unique indexes, so without a sentinel
 * two org-scoped writes to the same key would create duplicate rows
 * instead of upserting the existing one. The sentinel restores the
 * documented "one key, one value" contract. Internal-only — readers
 * coalesce it back to `undefined` before returning to callers.
 */
const ORG_SCOPE_MEMBER_SENTINEL = '__org__';

function toStoredMemberId(memberId: string | null | undefined): string {
  return memberId === undefined || memberId === null || memberId === ORG_SCOPE_MEMBER_SENTINEL
    ? ORG_SCOPE_MEMBER_SENTINEL
    : memberId;
}

function fromStoredMemberId(stored: string | null | undefined): string | undefined {
  if (!stored) return undefined;
  return stored === ORG_SCOPE_MEMBER_SENTINEL ? undefined : stored;
}

function rowToMemoryEntry(row: Row): MemoryEntry {
  const metadataRaw = optionalRowString(row, 'metadata');
  let metadata: Record<string, unknown> = {};
  if (metadataRaw) {
    try {
      const parsed = JSON.parse(metadataRaw);
      if (parsed && typeof parsed === 'object') metadata = parsed as Record<string, unknown>;
    } catch {
      // best-effort — malformed JSON in metadata stays {}
    }
  }
  return MemoryEntrySchema.parse({
    id: rowString(row, 'id'),
    organizationId: rowString(row, 'organization_id'),
    memberId: fromStoredMemberId(optionalRowString(row, 'member_id')),
    kind: rowString(row, 'kind') as MemoryEntryKind,
    key: rowString(row, 'key'),
    content: rowString(row, 'content'),
    metadata,
    expiresAt: optionalRowString(row, 'expires_at'),
    sourceMessageId: optionalRowString(row, 'source_message_id'),
    lastRecalledAt: optionalRowString(row, 'last_recalled_at'),
    createdAt: rowString(row, 'created_at'),
  });
}

/**
 * Upsert a memory entry by (organization_id, member_id, key). Replaces
 * the existing row's content + metadata + expires_at when the key
 * already exists; otherwise inserts. The unique index from migration
 * 027 enforces one row per (org, member, key) tuple, so this is a
 * safe write path for the `memory.write` tool.
 */
export async function upsertMemoryEntry(db: DbHandle, entry: MemoryEntry): Promise<MemoryEntry> {
  const payload = MemoryEntrySchema.parse(entry);
  db.prepare(
    `INSERT INTO memory_entries (
       id, organization_id, member_id, kind, key, content, metadata,
       expires_at, source_message_id, last_recalled_at, created_at
     )
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(organization_id, member_id, key)
     WHERE key IS NOT NULL
     DO UPDATE SET
       id = excluded.id,
       kind = excluded.kind,
       content = excluded.content,
       metadata = excluded.metadata,
       expires_at = excluded.expires_at,
       source_message_id = excluded.source_message_id,
       last_recalled_at = excluded.last_recalled_at`,
  ).run(
    payload.id,
    payload.organizationId,
    toStoredMemberId(payload.memberId),
    payload.kind,
    payload.key,
    payload.content,
    JSON.stringify(payload.metadata ?? {}),
    payload.expiresAt ?? null,
    payload.sourceMessageId ?? null,
    payload.lastRecalledAt ?? null,
    payload.createdAt,
  );
  return payload;
}

/**
 * Recall memory entries for an agent from SQLite. Excludes expired entries.
 * Touches `last_recalled_at` on read so the surface order in the next
 * wake reflects what the agent uses.
 */
export async function recallMemoryEntries(
  db: DbHandle,
  input: {
    organizationId: string;
    memberId?: string;
    kind?: MemoryEntryKind;
    keyPrefix?: string;
    query?: string;
    limit?: number;
    touch?: boolean;
  },
): Promise<MemoryEntry[]> {
  const now = new Date().toISOString();
  const limit = input.limit ?? 20;
  // A query or prefix is matched here, not in SQL: LIKE '%amber otter%'
  // would miss "amber-otter-812".
  const fetchLimit = input.query || input.keyPrefix ? RECALL_SCAN_LIMIT : limit;
  const rows = db.prepare(buildRecallSql()).all(
    ...buildRecallParams(input, now, fetchLimit),
  ) as Row[];
  let entries = rows
    .map(rowToMemoryEntry)
    .filter((entry) => !input.keyPrefix || entry.key.startsWith(input.keyPrefix));

  if (input.query) {
    const fuse = new Fuse(entries, {
      keys: [
        { name: 'key', weight: 2 },
        { name: 'content', weight: 1 },
      ],
      threshold: 0.3,
      ignoreLocation: true,
      includeScore: true,
      minMatchCharLength: 2,
      useTokenSearch: true,
      tokenize: recallTerms,
    });
    entries = fuse
      .search(input.query)
      // Above 0.9 only one weak word of a longer question matched.
      .filter((result) => (result.score ?? 0) < 0.9)
      .slice(0, limit)
      .map((result) => result.item);
  } else {
    entries = entries
      .sort(
        (a, b) =>
          Date.parse(b.lastRecalledAt ?? b.createdAt) - Date.parse(a.lastRecalledAt ?? a.createdAt),
      )
      .slice(0, limit);
  }

  if (input.touch && entries.length > 0) {
    const stmt = db.prepare('UPDATE memory_entries SET last_recalled_at = ? WHERE id = ?');
    for (const e of entries) stmt.run(now, e.id);
  }
  return entries;
}

/**
 * Drop expired memory entries. Best-effort, no return value beyond the count.
 */
export function deleteExpiredMemoryEntries(db: DbHandle, nowIso: string): number {
  const result = db
    .prepare(
      `DELETE FROM memory_entries
        WHERE expires_at IS NOT NULL
          AND expires_at <= ?`,
    )
    .run(nowIso);
  return result.changes ?? 0;
}

export async function deleteMemoryEntry(
  db: DbHandle,
  organizationId: string,
  memberId: string | null,
  key: string,
): Promise<boolean> {
  const stored = toStoredMemberId(memberId);
  const result = db
    .prepare(
      `DELETE FROM memory_entries
        WHERE organization_id = ?
          AND member_id = ?
          AND key = ?`,
    )
    .run(organizationId, stored, key);
  return (result.changes ?? 0) > 0;
}

function buildRecallSql(): string {
  return `
    SELECT *
      FROM memory_entries
     WHERE organization_id = ?
       AND (? IS NULL OR kind = ?)
       AND (? IS NULL OR member_id IN (?, '${ORG_SCOPE_MEMBER_SENTINEL}'))
       AND (expires_at IS NULL OR expires_at > ?)
     ORDER BY COALESCE(last_recalled_at, created_at) DESC
     LIMIT ?
  `;
}

function buildRecallParams(
  input: {
    organizationId: string;
    memberId?: string;
    kind?: MemoryEntryKind;
  },
  now: string,
  limit: number,
): (string | number | null)[] {
  const memberId = input.memberId ?? null;
  return [
    input.organizationId,
    input.kind ?? null,
    input.kind ?? null,
    memberId,
    memberId,
    now,
    limit,
  ];
}
