import type { SqliteDbHandle as DbHandle } from '@ujima/context-store';
import { RunStateSchema, type RunState } from '@ujima/shared';
import { optionalRowString, rowString } from './common.js';
import { cursorWhereClause, decodeCursor, encodeCursor } from '@ujima/shared';

type Row = Record<string, unknown>;

export interface PaginatedRuns {
  data: RunState[];
  nextCursor?: string;
  hasMore: boolean;
}

function rowToRun(row: Row): RunState {
  return RunStateSchema.parse({
    id: rowString(row, 'id'),
    organizationId: rowString(row, 'organization_id'),
    agentId: rowString(row, 'agent_id'),
    threadId: optionalRowString(row, 'thread_id'),
    status: rowString(row, 'status'),
    step: rowString(row, 'step'),
    summary: rowString(row, 'summary'),
    startedAt: rowString(row, 'started_at'),
    endedAt: optionalRowString(row, 'ended_at'),
    wakeReason: optionalRowString(row, 'wake_reason') ?? null,
    terminatingTool: optionalRowString(row, 'terminating_tool') ?? null,
    sourceMessageId: optionalRowString(row, 'source_message_id') ?? null,
    byMemberId: optionalRowString(row, 'by_member_id') ?? null,
    errorCode: optionalRowString(row, 'error_code'),
    fallbackModel: optionalRowString(row, 'fallback_model'),
  });
}

export function saveRun(db: DbHandle, run: RunState): RunState {
  const payload = RunStateSchema.parse(run);

  db.prepare(
    `INSERT INTO runs (
       id,
       organization_id,
       agent_id,
       thread_id,
       status,
       step,
       summary,
       started_at,
       ended_at,
       terminating_tool,
       wake_reason,
       source_message_id,
       by_member_id,
       error_code,
       fallback_model
     )
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       status = excluded.status,
       step = excluded.step,
       summary = excluded.summary,
       ended_at = excluded.ended_at,
       terminating_tool = excluded.terminating_tool,
       wake_reason = excluded.wake_reason,
       source_message_id = excluded.source_message_id,
       by_member_id = excluded.by_member_id,
       error_code = excluded.error_code,
       fallback_model = excluded.fallback_model`,
  ).run(
    payload.id,
    payload.organizationId,
    payload.agentId,
    payload.threadId ?? null,
    payload.status,
    payload.step,
    payload.summary,
    payload.startedAt,
    payload.endedAt ?? null,
    payload.terminatingTool ?? null,
    payload.wakeReason ?? null,
    payload.sourceMessageId ?? null,
    payload.byMemberId ?? null,
    payload.errorCode ?? null,
    payload.fallbackModel ?? null,
  );

  return payload;
}

/** Adds one model call to a run. Input is the size of the last call, output the sum of all calls. */
export function addRunTokens(
  db: DbHandle,
  organizationId: string,
  runId: string,
  usage: { inputTokens: number; outputTokens: number },
): void {
  db.prepare(
    `UPDATE runs
        SET input_tokens = COALESCE(NULLIF(?, 0), input_tokens, 0),
            output_tokens = COALESCE(output_tokens, 0) + ?
      WHERE organization_id = ? AND id = ?`,
  ).run(usage.inputTokens, usage.outputTokens, organizationId, runId);
}

export function getRun(
  db: DbHandle,
  organizationId: string,
  runId: string,
): RunState | null {
  const row = db
    .prepare('SELECT * FROM runs WHERE organization_id = ? AND id = ?')
    .get(organizationId, runId) as Row | null;

  return row ? rowToRun(row) : null;
}

/** The loop checks between steps. Read only the first pending id, with approvals taking priority. */
export function getPendingRunPause(
  db: DbHandle,
  organizationId: string,
  runId: string,
): { kind: 'approval' | 'input'; id: string } | null {
  const row = db.prepare(
    `SELECT
       (SELECT id FROM approvals
        WHERE organization_id = ? AND run_id = ? AND status = 'pending'
        ORDER BY created_at LIMIT 1) AS approval_id,
       (SELECT id FROM interactive_questions
        WHERE organization_id = ? AND run_id = ? AND status = 'pending'
        ORDER BY created_at LIMIT 1) AS question_id`,
  ).get(organizationId, runId, organizationId, runId) as Row;
  const approvalId = optionalRowString(row, 'approval_id');
  if (approvalId) return { kind: 'approval', id: approvalId };
  const questionId = optionalRowString(row, 'question_id');
  return questionId ? { kind: 'input', id: questionId } : null;
}

// SQLite needs the literal predicate from the idx_runs_active partial index.
const ACTIVE_RUN_FILTER = "status IN ('queued', 'running', 'waiting_for_approval', 'waiting_for_input')";

/**
 * Returns a non-terminal run for the same agent + conversation thread, if any.
 * Used to suppress duplicate conversational wakes while a run is still active.
 */
export function findActiveRunForMemberThread(
  db: DbHandle,
  organizationId: string,
  agentId: string,
  threadId: string,
): RunState | null {
  const row = db
    .prepare(
      `SELECT * FROM runs
       WHERE organization_id = ?
         AND agent_id = ?
         AND thread_id = ?
         AND ${ACTIVE_RUN_FILTER}
       ORDER BY started_at DESC
       LIMIT 1`,
    )
    .get(organizationId, agentId, threadId) as Row | null;

  return row ? rowToRun(row) : null;
}

/**
 * Turns in a thread that other agents started since a person last wrote there.
 * Nobody writes in a DM between agents or in a delegate's thread, so there a
 * human message anywhere in the organization counts. Turns older than a day do
 * not count, so that agents with a schedule can work for weeks on their own.
 */
export function agentTurnsSinceHumanMessage(
  db: DbHandle,
  organizationId: string,
  threadId: string,
): { turns: number; since: string } {
  const { since } = db
    .prepare(
      `SELECT COALESCE(
         (SELECT MAX(created_at) FROM messages WHERE organization_id = ? AND thread_id = ? AND kind = 'human'),
         (SELECT MAX(created_at) FROM messages WHERE organization_id = ? AND kind = 'human'),
         ''
       ) AS since`,
    )
    .get(organizationId, threadId, organizationId) as { since: string };
  const dayAgo = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
  // Workflow steps have no wake reason: their graph limits them.
  const { turns } = db
    .prepare(
      `SELECT COUNT(*) AS turns FROM runs
       JOIN members ON members.organization_id = runs.organization_id
         AND members.id = runs.by_member_id AND members.kind = 'agent'
       WHERE runs.organization_id = ? AND runs.thread_id = ? AND runs.started_at > ?
         AND runs.wake_reason IS NOT NULL`,
    )
    .get(organizationId, threadId, since > dayAgo ? since : dayAgo) as { turns: number };
  return { turns: Number(turns), since };
}

export function listActiveRuns(db: DbHandle, organizationId: string): RunState[] {
  const rows = db
    .prepare(
      `SELECT * FROM runs
       WHERE organization_id = ?
         AND ${ACTIVE_RUN_FILTER}
       ORDER BY started_at DESC, id DESC`,
    )
    .all(organizationId) as Row[];

  return rows.map(rowToRun);
}

export function listRuns(
  db: DbHandle,
  organizationId: string,
  cursor?: string,
  limit = 50,
): PaginatedRuns {
  const params: (string | number)[] = [organizationId];
  let query = 'SELECT * FROM runs WHERE organization_id = ?';

  const decoded = decodeCursor(cursor);
  if (decoded) {
    const { sql, params: cursorParams } = cursorWhereClause(decoded, 'started_at', 'id');
    query += ` AND ${sql}`;
    params.push(...cursorParams);
  }

  query += ' ORDER BY started_at DESC, id DESC LIMIT ?';
  params.push(limit + 1);

  const rows = db.prepare(query).all(...params) as Row[];

  const hasMore = rows.length > limit;
  if (hasMore) {
    rows.pop();
  }

  const data = rows.map(rowToRun);
  const tail = hasMore ? data[data.length - 1] : undefined;
  const nextCursor = tail ? encodeCursor(tail.startedAt, tail.id) : undefined;

  return { data, hasMore, nextCursor };
}

export function listRunsByIds(
  db: DbHandle,
  organizationId: string,
  runIds: readonly string[],
): RunState[] {
  if (runIds.length === 0) return [];
  const placeholders = runIds.map(() => '?').join(', ');
  const rows = db
    .prepare(`SELECT * FROM runs WHERE organization_id = ? AND id IN (${placeholders})`)
    .all(organizationId, ...runIds) as Row[];
  return rows.map(rowToRun);
}

export function listThreadRuns(
  db: DbHandle,
  organizationId: string,
  threadId: string,
  cursor?: string,
  limit = 50,
): PaginatedRuns {
  const params: (string | number)[] = [organizationId, threadId];
  let query = 'SELECT * FROM runs WHERE organization_id = ? AND thread_id = ?';

  const decoded = decodeCursor(cursor);
  if (decoded) {
    const { sql, params: cursorParams } = cursorWhereClause(decoded, 'started_at', 'id');
    query += ` AND ${sql}`;
    params.push(...cursorParams);
  }

  query += ' ORDER BY started_at DESC, id DESC LIMIT ?';
  params.push(limit + 1);

  const rows = db.prepare(query).all(...params) as Row[];
  const hasMore = rows.length > limit;
  if (hasMore) {
    rows.pop();
  }

  const data = rows.map(rowToRun);
  const tail = hasMore ? data[data.length - 1] : undefined;
  const nextCursor = tail ? encodeCursor(tail.startedAt, tail.id) : undefined;

  return { data, hasMore, nextCursor };
}
