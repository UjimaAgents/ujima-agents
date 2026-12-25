import { openDatabase, type DbHandle } from './db';

export type SqliteDbHandle = DbHandle;
import { createAuditLog, type AuditLog } from './audit';
import { createAgentStateStore, type AgentStateStore } from './state';

export type { AuditLog, AuditWriteInput, AuditEventType } from './audit';
export type { AgentStateStore, AgentStateRecord, AgentStatus } from './state';
export { nowMs, openDatabase } from './db';

export interface UjimaDb {
  audit: AuditLog;
  agentState: AgentStateStore;
  raw: DbHandle;
  close(): Promise<void>;
}

export interface OpenDbOptions {
  dbPath: string;
}

export function openDb(options: OpenDbOptions): UjimaDb {
  const db = openDatabase({ dbPath: options.dbPath });
  return {
    audit: createAuditLog(db),
    agentState: createAgentStateStore(db),
    raw: db,
    async close() {
      db.close();
    },
  };
}
