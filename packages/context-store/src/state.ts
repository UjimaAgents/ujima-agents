import { nowMs, type DbHandle } from './db';

export type AgentStatus = 'idle' | 'active' | 'waiting' | 'blocked' | 'killed' | 'exited';

export interface AgentStateRecord {
  agent_id: string;
  status: AgentStatus;
  last_action?: string;
  last_heartbeat?: number;
  tokens_used: number;
  calls_made: number;
  updated_at: number;
}

export interface AgentStateStore {
  incrementTokens(agent_id: string, n: number): Promise<void>;
  incrementCalls(agent_id: string): Promise<void>;
  get(agent_id: string): Promise<AgentStateRecord | undefined>;
}

export function createAgentStateStore(db: DbHandle): AgentStateStore {
  const select = db.prepare('SELECT * FROM agent_state WHERE agent_id = ?');
  const addTokens = db.prepare(
    `INSERT INTO agent_state (agent_id, status, tokens_used, calls_made, updated_at)
     VALUES (?, 'active', ?, 0, ?)
     ON CONFLICT(agent_id) DO UPDATE SET
       tokens_used = agent_state.tokens_used + excluded.tokens_used,
       updated_at = excluded.updated_at`,
  );
  const addCall = db.prepare(
    `INSERT INTO agent_state (agent_id, status, tokens_used, calls_made, updated_at)
     VALUES (?, 'active', 0, 1, ?)
     ON CONFLICT(agent_id) DO UPDATE SET
       calls_made = agent_state.calls_made + 1,
       updated_at = excluded.updated_at`,
  );

  const parse = (r: RawAgentRow): AgentStateRecord => ({
    agent_id: r.agent_id,
    status: r.status as AgentStatus,
    last_action: r.last_action ?? undefined,
    last_heartbeat: r.last_heartbeat ?? undefined,
    tokens_used: r.tokens_used,
    calls_made: r.calls_made,
    updated_at: r.updated_at,
  });

  return {
    async incrementTokens(agent_id, n) {
      addTokens.run(agent_id, n, nowMs());
    },
    async incrementCalls(agent_id) {
      addCall.run(agent_id, nowMs());
    },
    async get(agent_id) {
      const row = select.get(agent_id) as RawAgentRow | undefined;
      return row ? parse(row) : undefined;
    },
  };
}

interface RawAgentRow {
  agent_id: string;
  status: string;
  last_action: string | null;
  last_heartbeat: number | null;
  tokens_used: number;
  calls_made: number;
  updated_at: number;
}
