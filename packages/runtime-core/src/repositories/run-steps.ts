import type { SqliteDbHandle as DbHandle } from '@ujima/context-store';
import { RunStepSchema, type RunStep } from '@ujima/shared';
import { optionalRowString, rowString } from './common.js';

type Row = Record<string, unknown>;

export function saveRunStep(db: DbHandle, step: RunStep): RunStep {
  const payload = RunStepSchema.parse(step);

  db.prepare(
    `INSERT INTO run_steps (
      id, organization_id, run_id, thread_id, agent_id, tool_call_id, tool_id,
      action, resource_type, resource_path, input, output, status, created_at
    )
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       output = excluded.output,
       status = excluded.status`,
  ).run(
    payload.id,
    payload.organizationId,
    payload.runId,
    payload.threadId ?? null,
    payload.agentId,
    payload.toolCallId,
    payload.toolId,
    payload.action,
    payload.resourceType,
    payload.resourcePath,
    JSON.stringify(payload.input),
    payload.output === undefined ? null : JSON.stringify(payload.output),
    payload.status,
    payload.createdAt,
  );

  return payload;
}

export function listRunSteps(
  db: DbHandle,
  organizationId: string,
  runId: string,
  filter?: { toolCallId: string } | { toolIds: readonly string[] },
): RunStep[] {
  const params = [organizationId, runId];
  let where = 'organization_id = ? AND run_id = ?';
  if (filter) {
    // Select matching ids before sorting, otherwise SQLite walks the whole
    // run in creation order, including unrelated tools with large outputs.
    const byCall = 'toolCallId' in filter;
    const ids = byCall ? [filter.toolCallId] : filter.toolIds;
    if (!ids.length) return [];
    const column = byCall ? 'tool_call_id' : 'tool_id';
    where = `rowid IN (
      SELECT rowid FROM run_steps WHERE ${where} AND ${column} IN (${ids.map(() => '?').join(', ')})
    )`;
    params.push(...ids);
  }
  const rows = db.prepare(`SELECT * FROM run_steps WHERE ${where} ORDER BY created_at, id`)
    .all(...params) as Row[];
  return rows.map(rowToRunStep);
}

/** Replay needs every step, in the caller's run order, including runs longer than the UI page limit. */
export function listHistoryRunSteps(
  db: DbHandle,
  organizationId: string,
  runIds: readonly string[],
): RunStep[] {
  if (!runIds.length) return [];
  const rows = db.prepare(
    `SELECT * FROM run_steps
     WHERE organization_id = ? AND run_id IN (SELECT value FROM json_each(?))
     ORDER BY run_id, created_at, id`,
  ).all(organizationId, JSON.stringify(runIds)) as Row[];
  const byRun = new Map<string, RunStep[]>();
  for (const row of rows) {
    const step = rowToRunStep(row);
    const steps = byRun.get(step.runId);
    if (steps) steps.push(step);
    else byRun.set(step.runId, [step]);
  }
  return runIds.flatMap((id) => byRun.get(id) ?? []);
}

export function listRunStepsByRunIds(
  db: DbHandle,
  organizationId: string,
  runIds: readonly string[],
  limit = 60,
): RunStep[] {
  if (runIds.length === 0) return [];
  const placeholders = runIds.map(() => '?').join(', ');
  const boundedLimit = Math.max(1, Math.min(500, Math.floor(limit)));
  const rows = db
    .prepare(
      `SELECT * FROM (
         SELECT run_steps.*,
           ROW_NUMBER() OVER (PARTITION BY run_id ORDER BY created_at DESC, id DESC) AS row_num
         FROM run_steps
         WHERE organization_id = ? AND run_id IN (${placeholders})
       )
       WHERE row_num <= ?
       ORDER BY run_id, created_at ASC, id ASC`,
    )
    .all(organizationId, ...runIds, boundedLimit) as Row[];
  return rows.map(rowToRunStep);
}

function rowToRunStep(row: Row): RunStep {
  return RunStepSchema.parse({
    id: rowString(row, 'id'),
    organizationId: rowString(row, 'organization_id'),
    runId: rowString(row, 'run_id'),
    threadId: optionalRowString(row, 'thread_id'),
    agentId: rowString(row, 'agent_id'),
    toolCallId: rowString(row, 'tool_call_id'),
    toolId: rowString(row, 'tool_id'),
    action: rowString(row, 'action'),
    resourceType: rowString(row, 'resource_type'),
    resourcePath: rowString(row, 'resource_path'),
    input: parseJsonObject(row.input),
    output: parseJson(row.output),
    status: rowString(row, 'status'),
    createdAt: rowString(row, 'created_at'),
  });
}

function parseJsonObject(value: unknown): Record<string, unknown> {
  const parsed = parseJson(value);
  return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
    ? (parsed as Record<string, unknown>)
    : {};
}

function parseJson(value: unknown): unknown {
  if (typeof value !== 'string' || value.length === 0) return undefined;
  return JSON.parse(value);
}
