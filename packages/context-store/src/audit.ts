import type { AuditRecord } from '@ujima/shared';
import { nowMs, type DbHandle } from './db';

export type AuditEventType = AuditRecord['event_type'];

export interface AuditWriteInput {
  event_id: string;
  event_type: AuditEventType;
  agent_id: string;
  task_id: string;
  session_id: string;
  tool_name?: string;
  tool_input?: unknown;
  tool_output?: unknown;
  allowed: boolean;
  block_reason?: string;
  tokens_used?: number;
  duration_ms?: number;
}

export interface AuditLog {
  write(input: AuditWriteInput): Promise<void>;
}

export function createAuditLog(db: DbHandle): AuditLog {
  const insert = db.prepare(
    `INSERT INTO task_audit_events (
       id, event_id, event_type, agent_id, task_id, session_id,
       tool_name, tool_input, tool_output, allowed, block_reason,
       tokens_used, duration_ms, created_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );

  return {
    async write(input) {
      const id = `aud_${Math.random().toString(36).slice(2, 10)}_${nowMs()}`;
      insert.run(
        id,
        input.event_id,
        input.event_type,
        input.agent_id,
        input.task_id,
        input.session_id,
        input.tool_name ?? null,
        input.tool_input !== undefined ? JSON.stringify(input.tool_input) : null,
        input.tool_output !== undefined ? JSON.stringify(input.tool_output) : null,
        input.allowed ? 1 : 0,
        input.block_reason ?? null,
        input.tokens_used ?? null,
        input.duration_ms ?? null,
        nowMs(),
      );
    },
  };
}
