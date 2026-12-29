import {mkdirSync} from "node:fs";
import {createRequire} from "node:module";
import {dirname} from "node:path";

interface StatementHandle {
  all(...params: unknown[]): unknown[];
  get(...params: unknown[]): unknown;
  run(...params: unknown[]): {changes: number};
}

export interface DbHandle {
  prepare(sql: string): StatementHandle;
  exec(sql: string): void;
  close(): void;
}

type SqliteDatabaseCtor = new (path: string) => DbHandle;
interface NodeSqliteStatement {
  all(...params: unknown[]): unknown[];
  get(...params: unknown[]): unknown;
  run(...params: unknown[]): {changes?: number} | undefined;
}
interface NodeSqliteDatabase {
  prepare(sql: string): NodeSqliteStatement;
  exec(sql: string): void;
  close(): void;
}
type NodeSqliteDatabaseCtor = new (path: string) => NodeSqliteDatabase;

// Resolve the SQLite driver lazily so the import surface stays clean for
// both runtimes:
//   * bun → `bun:sqlite` (native, fast)
//   * node → `better-sqlite3`
// `createRequire(__filename)` keeps it synchronous (no top-level await) and
// avoids the `require()`/`any` lint hits that the previous shim took.
// `__filename` is used instead of `import.meta.url` because this package
// emits CommonJS (no `"type": "module"` on its package.json).
const requireSqlite = createRequire(__filename);
let cachedConstructor: SqliteDatabaseCtor | undefined;

function resolveDatabaseConstructor(): SqliteDatabaseCtor {
  if (cachedConstructor) return cachedConstructor;
  const isBun =
    typeof process !== "undefined" && Boolean(process.versions?.bun);
  if (isBun) {
    cachedConstructor = (requireSqlite("bun:sqlite") as {Database: SqliteDatabaseCtor}).Database;
    return cachedConstructor;
  }

  try {
    const DatabaseSync = (requireSqlite("node:sqlite") as {
      DatabaseSync: NodeSqliteDatabaseCtor;
    }).DatabaseSync;
    cachedConstructor = class NodeSqliteHandle implements DbHandle {
      private readonly db: NodeSqliteDatabase;

      constructor(path: string) {
        this.db = new DatabaseSync(path);
      }

      prepare(sql: string): StatementHandle {
        const stmt = this.db.prepare(sql);
        return {
          all: (...params: unknown[]) => stmt.all(...params),
          get: (...params: unknown[]) => stmt.get(...params),
          run: (...params: unknown[]) => {
            const result = stmt.run(...params) as {changes?: number} | undefined;
            return {changes: result?.changes ?? 0};
          },
        };
      }

      exec(sql: string): void {
        this.db.exec(sql);
      }

      close(): void {
        this.db.close();
      }
    };
    return cachedConstructor;
  } catch {
    cachedConstructor = requireSqlite("better-sqlite3") as SqliteDatabaseCtor;
    return cachedConstructor;
  }
}

interface Migration {
  id: string;
  up: string | ((db: DbHandle) => void);
}

const MIGRATIONS: Migration[] = [
  {
    id: "001_initial",
    up: `
      CREATE TABLE IF NOT EXISTS context_entries (
        key         TEXT PRIMARY KEY,
        value       TEXT NOT NULL,
        updated_at  INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_context_updated ON context_entries(updated_at);

      CREATE TABLE IF NOT EXISTS audit_events (
        id            TEXT PRIMARY KEY,
        event_id      TEXT NOT NULL,
        event_type    TEXT NOT NULL,
        agent_id      TEXT NOT NULL,
        task_id       TEXT NOT NULL,
        session_id    TEXT NOT NULL,
        tool_name     TEXT,
        tool_input    TEXT,
        tool_output   TEXT,
        allowed       INTEGER NOT NULL,
        block_reason  TEXT,
        tokens_used   INTEGER,
        duration_ms   INTEGER,
        created_at    INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_audit_agent   ON audit_events(agent_id);
      CREATE INDEX IF NOT EXISTS idx_audit_task    ON audit_events(task_id);
      CREATE INDEX IF NOT EXISTS idx_audit_session ON audit_events(session_id);
      CREATE INDEX IF NOT EXISTS idx_audit_created ON audit_events(created_at);

      CREATE TABLE IF NOT EXISTS agent_state (
        agent_id        TEXT PRIMARY KEY,
        status          TEXT NOT NULL,
        last_action     TEXT,
        last_heartbeat  INTEGER,
        tokens_used     INTEGER NOT NULL DEFAULT 0,
        calls_made      INTEGER NOT NULL DEFAULT 0,
        updated_at      INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS task_state (
        task_id     TEXT PRIMARY KEY,
        status      TEXT NOT NULL,
        started_at  INTEGER NOT NULL,
        ended_at    INTEGER,
        metadata    TEXT
      );

      CREATE TABLE IF NOT EXISTS approvals (
        id            TEXT PRIMARY KEY,
        task_id       TEXT NOT NULL,
        artifact_key  TEXT NOT NULL,
        domain        TEXT NOT NULL,
        status        TEXT NOT NULL,
        proposed_by   TEXT,
        approved_by   TEXT,
        decided_at    INTEGER,
        reason        TEXT,
        created_at    INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_approvals_task   ON approvals(task_id);
      CREATE INDEX IF NOT EXISTS idx_approvals_status ON approvals(status);

      CREATE TABLE IF NOT EXISTS pending_events (
        id             TEXT PRIMARY KEY,
        channel        TEXT NOT NULL,
        event_payload  TEXT NOT NULL,
        created_at     INTEGER NOT NULL,
        expires_at     INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_pending_channel ON pending_events(channel);
      CREATE INDEX IF NOT EXISTS idx_pending_expires ON pending_events(expires_at);

      CREATE TABLE IF NOT EXISTS schema_migrations (
        id        TEXT PRIMARY KEY,
        applied_at INTEGER NOT NULL
      );
    `,
  },
  {
    id: "002_workspaces",
    up: `
      CREATE TABLE IF NOT EXISTS workspaces (
        id          TEXT PRIMARY KEY,
        root_path   TEXT,
        label       TEXT,
        created_at  INTEGER NOT NULL,
        updated_at  INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_workspaces_root ON workspaces(root_path);

      CREATE TABLE IF NOT EXISTS runtime_state (
        key         TEXT PRIMARY KEY,
        value       TEXT NOT NULL,
        updated_at  INTEGER NOT NULL
      );
    `,
  },
  {
    id: "003_org_mode_core",
    up: `
      ALTER TABLE audit_events RENAME TO task_audit_events;
      ALTER TABLE approvals    RENAME TO task_approvals;

      CREATE TABLE IF NOT EXISTS organizations (
        id                       TEXT PRIMARY KEY,
        name                     TEXT NOT NULL,
        workspace_root           TEXT NOT NULL,
        workspace_role_scopes    TEXT NOT NULL DEFAULT '{}',
        organization_chart_json  TEXT NOT NULL DEFAULT '{"reportsTo":{}}',
        created_at               TEXT NOT NULL,
        updated_at               TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS workspace_settings (
        organization_id  TEXT NOT NULL,
        key              TEXT NOT NULL,
        value            TEXT NOT NULL,
        updated_at       TEXT NOT NULL,
        PRIMARY KEY (organization_id, key)
      );

      CREATE TABLE IF NOT EXISTS members (
        id               TEXT PRIMARY KEY,
        organization_id  TEXT NOT NULL,
        name             TEXT NOT NULL,
        kind             TEXT NOT NULL,
        role_name        TEXT NOT NULL,
        presence         TEXT NOT NULL DEFAULT 'offline',
        created_at       TEXT NOT NULL,
        updated_at       TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_members_org ON members(organization_id);

      CREATE TABLE IF NOT EXISTS channels (
        id               TEXT PRIMARY KEY,
        organization_id  TEXT NOT NULL,
        name             TEXT NOT NULL,
        kind             TEXT NOT NULL,
        topic            TEXT NOT NULL DEFAULT '',
        created_at       TEXT NOT NULL,
        updated_at       TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_channels_org ON channels(organization_id);

      CREATE TABLE IF NOT EXISTS channel_members (
        channel_id  TEXT NOT NULL,
        member_id   TEXT NOT NULL,
        PRIMARY KEY (channel_id, member_id)
      );

      CREATE TABLE IF NOT EXISTS channel_member_modes (
        channel_id  TEXT NOT NULL,
        member_id   TEXT NOT NULL,
        mode        TEXT NOT NULL DEFAULT 'active',
        updated_at  TEXT NOT NULL,
        PRIMARY KEY (channel_id, member_id)
      );

      CREATE TABLE IF NOT EXISTS threads (
        id               TEXT PRIMARY KEY,
        organization_id  TEXT NOT NULL,
        channel_id       TEXT,
        title            TEXT NOT NULL DEFAULT '',
        created_at       TEXT NOT NULL,
        updated_at       TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_threads_org     ON threads(organization_id);
      CREATE INDEX IF NOT EXISTS idx_threads_channel ON threads(channel_id);

      CREATE TABLE IF NOT EXISTS thread_members (
        thread_id  TEXT NOT NULL,
        member_id  TEXT NOT NULL,
        PRIMARY KEY (thread_id, member_id)
      );

      CREATE TABLE IF NOT EXISTS messages (
        id               TEXT PRIMARY KEY,
        organization_id  TEXT NOT NULL,
        thread_id        TEXT NOT NULL,
        channel_id       TEXT,
        sender_id        TEXT NOT NULL,
        sender_kind      TEXT NOT NULL,
        kind             TEXT NOT NULL,
        content          TEXT NOT NULL,
        mentions         TEXT NOT NULL DEFAULT '[]',
        created_at       TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_messages_thread  ON messages(thread_id, created_at);
      CREATE INDEX IF NOT EXISTS idx_messages_org     ON messages(organization_id);

      CREATE TABLE IF NOT EXISTS runs (
        id               TEXT PRIMARY KEY,
        organization_id  TEXT NOT NULL,
        agent_id         TEXT NOT NULL,
        thread_id        TEXT,
        status           TEXT NOT NULL,
        step             TEXT NOT NULL DEFAULT '',
        summary          TEXT NOT NULL DEFAULT '',
        started_at       TEXT NOT NULL,
        ended_at         TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_runs_org ON runs(organization_id, started_at);

      CREATE TABLE IF NOT EXISTS approvals (
        id               TEXT PRIMARY KEY,
        organization_id  TEXT NOT NULL,
        run_id           TEXT,
        requested_by     TEXT NOT NULL,
        resource_type    TEXT NOT NULL,
        resource_path    TEXT NOT NULL,
        action           TEXT NOT NULL,
        status           TEXT NOT NULL DEFAULT 'pending',
        reason           TEXT NOT NULL DEFAULT '',
        created_at       TEXT NOT NULL,
        resolved_at      TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_approvals_org     ON approvals(organization_id, status);
      CREATE INDEX IF NOT EXISTS idx_approvals_run     ON approvals(run_id);

      CREATE TABLE IF NOT EXISTS audit_events (
        id               TEXT PRIMARY KEY,
        organization_id  TEXT NOT NULL,
        actor_id         TEXT,
        action           TEXT NOT NULL,
        target_type      TEXT NOT NULL,
        target_id        TEXT,
        status           TEXT NOT NULL DEFAULT 'ok',
        metadata         TEXT NOT NULL DEFAULT '{}',
        created_at       TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_audit_events_org ON audit_events(organization_id, created_at);

      CREATE TABLE IF NOT EXISTS memory_entries (
        id               TEXT PRIMARY KEY,
        organization_id  TEXT NOT NULL,
        member_id        TEXT,
        kind             TEXT NOT NULL,
        content          TEXT NOT NULL,
        metadata         TEXT NOT NULL DEFAULT '{}',
        created_at       TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_memory_entries_org ON memory_entries(organization_id);

      CREATE TABLE IF NOT EXISTS provider_credentials (
        organization_id  TEXT NOT NULL,
        provider_name    TEXT NOT NULL,
        key_ref          TEXT NOT NULL,
        updated_at       TEXT NOT NULL,
        PRIMARY KEY (organization_id, provider_name)
      );

      CREATE TABLE IF NOT EXISTS tool_activity (
        id               TEXT PRIMARY KEY,
        organization_id  TEXT NOT NULL,
        run_id           TEXT NOT NULL,
        tool_id          TEXT NOT NULL,
        action           TEXT NOT NULL,
        input            TEXT NOT NULL,
        output           TEXT,
        status           TEXT NOT NULL,
        created_at       TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_tool_activity_run ON tool_activity(run_id, created_at);
    `,
  },
  {
    id: "004_additive_ports",
    up: `
      ALTER TABLE messages ADD COLUMN tool_calls TEXT NOT NULL DEFAULT '[]';

      CREATE TABLE IF NOT EXISTS workspace_members (
        organization_id   TEXT NOT NULL,
        member_id         TEXT NOT NULL,
        role_scope_paths  TEXT NOT NULL DEFAULT '[]',
        created_at        TEXT NOT NULL,
        updated_at        TEXT NOT NULL,
        PRIMARY KEY (organization_id, member_id)
      );
      CREATE INDEX IF NOT EXISTS idx_workspace_members_org ON workspace_members(organization_id);

      CREATE TABLE IF NOT EXISTS todos (
        id               TEXT PRIMARY KEY,
        organization_id  TEXT NOT NULL,
        run_id           TEXT,
        member_id        TEXT NOT NULL,
        title            TEXT NOT NULL,
        status           TEXT NOT NULL DEFAULT 'pending',
        notes            TEXT NOT NULL DEFAULT '',
        created_at       TEXT NOT NULL,
        updated_at       TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_todos_org    ON todos(organization_id, status);
      CREATE INDEX IF NOT EXISTS idx_todos_run    ON todos(run_id);
      CREATE INDEX IF NOT EXISTS idx_todos_member ON todos(member_id);

      CREATE TABLE IF NOT EXISTS provider_bindings (
        id               TEXT PRIMARY KEY,
        organization_id  TEXT NOT NULL,
        provider         TEXT NOT NULL,
        model            TEXT NOT NULL,
        scope            TEXT NOT NULL DEFAULT 'workspace',
        scope_ref        TEXT,
        api_key_ref      TEXT,
        created_at       TEXT NOT NULL,
        updated_at       TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_provider_bindings_org
        ON provider_bindings(organization_id, provider);
    `,
  },
  {
    id: "005_config_reconcile",
    up: `
      ALTER TABLE members ADD COLUMN retired_at TEXT;
      ALTER TABLE channels ADD COLUMN archived_at TEXT;

      CREATE TABLE IF NOT EXISTS config_field_ownership (
        organization_id          TEXT NOT NULL,
        entity_type              TEXT NOT NULL,
        entity_id                TEXT NOT NULL,
        field_name               TEXT NOT NULL,
        owner                    TEXT NOT NULL DEFAULT 'dashboard',
        allow_dashboard_override INTEGER NOT NULL DEFAULT 0,
        updated_at               TEXT NOT NULL,
        PRIMARY KEY (organization_id, entity_type, entity_id, field_name)
      );
      CREATE INDEX IF NOT EXISTS idx_config_field_ownership_org
        ON config_field_ownership(organization_id, entity_type, entity_id);
    `,
  },
  {
    id: "006_channels_v2",
    up: `
      ALTER TABLE channels ADD COLUMN parent_message_id TEXT;
      ALTER TABLE messages ADD COLUMN parent_message_id TEXT;
      ALTER TABLE messages ADD COLUMN edited_at TEXT;
      ALTER TABLE messages ADD COLUMN deleted_at TEXT;

      CREATE TABLE IF NOT EXISTS message_mentions (
        id          TEXT PRIMARY KEY,
        message_id  TEXT NOT NULL,
        member_id   TEXT NOT NULL,
        kind        TEXT NOT NULL DEFAULT 'mention',
        created_at  TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_message_mentions_message
        ON message_mentions(message_id, created_at);
      CREATE INDEX IF NOT EXISTS idx_message_mentions_member
        ON message_mentions(member_id, created_at);

      -- Preserve mention metadata for rows written before message_mentions
      -- existed by backfilling from the legacy JSON messages.mentions array.
      INSERT INTO message_mentions (id, message_id, member_id, kind, created_at)
      SELECT
        m.id || ':' || CAST(j.key AS TEXT),
        m.id,
        CAST(j.value AS TEXT),
        'mention',
        m.created_at
      FROM messages m
      JOIN json_each(CASE WHEN json_valid(m.mentions) THEN m.mentions ELSE '[]' END) j
      WHERE j.type = 'text'
        AND NOT EXISTS (
          SELECT 1
          FROM message_mentions mm
          WHERE mm.message_id = m.id
        );

      CREATE VIRTUAL TABLE IF NOT EXISTS messages_fts USING fts5(
        body,
        content='messages',
        content_rowid='rowid'
      );

      INSERT INTO messages_fts(rowid, body)
      SELECT rowid, content FROM messages;

      CREATE TRIGGER IF NOT EXISTS messages_fts_ai AFTER INSERT ON messages BEGIN
        INSERT INTO messages_fts(rowid, body) VALUES (new.rowid, new.content);
      END;

      CREATE TRIGGER IF NOT EXISTS messages_fts_ad AFTER DELETE ON messages BEGIN
        INSERT INTO messages_fts(messages_fts, rowid, body) VALUES('delete', old.rowid, old.content);
      END;

      CREATE TRIGGER IF NOT EXISTS messages_fts_au AFTER UPDATE ON messages BEGIN
        INSERT INTO messages_fts(messages_fts, rowid, body) VALUES('delete', old.rowid, old.content);
        INSERT INTO messages_fts(rowid, body) VALUES (new.rowid, new.content);
      END;
    `,
  },
  {
    id: "007_member_llm_model",
    up: `
      ALTER TABLE members ADD COLUMN llm TEXT;
      ALTER TABLE members ADD COLUMN model TEXT;
    `,
  },
  {
    id: "007_auth",
    up: `
      CREATE TABLE IF NOT EXISTS auth_users (
        id                TEXT PRIMARY KEY,
        organization_id   TEXT NOT NULL,
        member_id         TEXT NOT NULL,
        email             TEXT NOT NULL,
        email_normalized  TEXT NOT NULL,
        password_hash     TEXT NOT NULL,
        created_at        TEXT NOT NULL,
        updated_at        TEXT NOT NULL,
        UNIQUE (organization_id, member_id),
        UNIQUE (organization_id, email_normalized)
      );
      CREATE INDEX IF NOT EXISTS idx_auth_users_email
        ON auth_users(email_normalized);
      CREATE INDEX IF NOT EXISTS idx_auth_users_member
        ON auth_users(organization_id, member_id);

      CREATE TABLE IF NOT EXISTS auth_sessions (
        id                  TEXT PRIMARY KEY,
        user_id             TEXT NOT NULL,
        organization_id     TEXT NOT NULL,
        member_id           TEXT NOT NULL,
        session_token_hash  TEXT NOT NULL UNIQUE,
        created_at          TEXT NOT NULL,
        expires_at          TEXT NOT NULL,
        last_seen_at        TEXT NOT NULL,
        revoked_at          TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_auth_sessions_user
        ON auth_sessions(user_id, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_auth_sessions_member
        ON auth_sessions(organization_id, member_id, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_auth_sessions_expires
        ON auth_sessions(expires_at);
    `,
  },
  {
    id: "008_task_sessions",
    up: `
      -- Phase 1 of the unified task shell. A task_session is the parent
      -- aggregate above per-agent RunState rows: one session per piece of
      -- work, one task-run channel pinned to it, multiple worker runs
      -- linked back via runs.task_session_id (added in a follow-up
      -- migration when the worker loop lands).
      CREATE TABLE IF NOT EXISTS task_sessions (
        id              TEXT PRIMARY KEY,
        organization_id TEXT NOT NULL,
        slug            TEXT NOT NULL,
        channel_id      TEXT NOT NULL,
        requested_by    TEXT NOT NULL,
        execution_mode  TEXT NOT NULL DEFAULT 'concurrent',
        status          TEXT NOT NULL DEFAULT 'queued',
        prompt          TEXT NOT NULL DEFAULT '',
        summary         TEXT NOT NULL DEFAULT '',
        team_member_ids TEXT NOT NULL DEFAULT '[]',
        origin_channel_id TEXT,
        origin_message_id TEXT,
        promotion_metadata TEXT NOT NULL DEFAULT '{}',
        supervisor_turn_count INTEGER NOT NULL DEFAULT 0,
        created_at      TEXT NOT NULL,
        updated_at      TEXT NOT NULL,
        completed_at    TEXT,
        UNIQUE (organization_id, slug),
        UNIQUE (channel_id)
      );
      CREATE INDEX IF NOT EXISTS idx_task_sessions_org_status
        ON task_sessions(organization_id, status, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_task_sessions_org_created
        ON task_sessions(organization_id, created_at DESC, id DESC);
    `,
  },
  {
    id: "009_spirits",
    up: `
      -- Phase 2.A — spirits table.
      --
      -- A "spirit" is the per-{task_session_id, member_id, role} runtime
      -- instance that drives an agent through a task session. The two
      -- roles split distinct concerns:
      --   role='worker'      — multi-turn loop that owns the work
      --   role='supervisor'  — lazy DM/@mention answerer on a cheaper
      --                        tier with a strict tool allowlist
      --
      -- Spirits are sticky to the (session, member, role) triple — re-
      -- spawning the same combination resumes the existing row instead
      -- of creating a duplicate. UNIQUE enforces the invariant at the
      -- DB layer so two parallel start() calls can't race past each
      -- other.
      CREATE TABLE IF NOT EXISTS spirits (
        id              TEXT PRIMARY KEY,
        organization_id TEXT NOT NULL,
        task_session_id TEXT NOT NULL,
        member_id       TEXT NOT NULL,
        role            TEXT NOT NULL DEFAULT 'worker',
        run_id          TEXT,
        status          TEXT NOT NULL DEFAULT 'queued',
        iteration       INTEGER NOT NULL DEFAULT 0,
        tokens_used     INTEGER NOT NULL DEFAULT 0,
        last_message_id TEXT,
        last_error      TEXT,
        created_at      TEXT NOT NULL,
        updated_at      TEXT NOT NULL,
        ended_at        TEXT,
        UNIQUE (task_session_id, member_id, role)
      );
      CREATE INDEX IF NOT EXISTS idx_spirits_org_status
        ON spirits(organization_id, status, updated_at DESC);
      CREATE INDEX IF NOT EXISTS idx_spirits_session
        ON spirits(task_session_id, role);
      CREATE INDEX IF NOT EXISTS idx_spirits_member
        ON spirits(member_id, status);
    `,
  },
  {
    id: "010_supervisor_todos",
    up: `
      -- Phase 2.B — extend the existing todos table (introduced in
      -- migration 004_additive_ports) with a task_session_id pointer
      -- so legacy scoped task rows do not leak across sessions.
      --
      -- Pre-existing todos rows continue to work with NULL — the
      -- legacy callers of the table aren't affected.
      ALTER TABLE todos ADD COLUMN task_session_id TEXT;
      CREATE INDEX IF NOT EXISTS idx_todos_task_session ON todos(task_session_id);
    `,
  },
  {
    id: "011_approval_tool_call_id",
    up: `
      ALTER TABLE approvals ADD COLUMN tool_call_id TEXT;
    `,
  },
  {
    id: "012_attachments",
    up: `
      CREATE TABLE IF NOT EXISTS attachments (
        id              TEXT PRIMARY KEY,
        organization_id TEXT NOT NULL,
        filename        TEXT NOT NULL,
        mime_type       TEXT NOT NULL,
        category        TEXT NOT NULL,
        size_bytes      INTEGER NOT NULL,
        storage_path    TEXT NOT NULL,
        uploaded_by     TEXT NOT NULL,
        created_at      TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_attachments_org
        ON attachments(organization_id, created_at DESC);

      CREATE TABLE IF NOT EXISTS message_attachments (
        message_id    TEXT NOT NULL,
        attachment_id TEXT NOT NULL,
        sort_order    INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (message_id, attachment_id),
        FOREIGN KEY (message_id) REFERENCES messages(id) ON DELETE CASCADE,
        FOREIGN KEY (attachment_id) REFERENCES attachments(id) ON DELETE CASCADE
      );
      CREATE INDEX IF NOT EXISTS idx_message_attachments_message
        ON message_attachments(message_id);
      CREATE INDEX IF NOT EXISTS idx_message_attachments_attachment
        ON message_attachments(attachment_id);
    `,
  },
  {
    id: "013_conversation_reads",
    up: `
      CREATE TABLE IF NOT EXISTS conversation_reads (
        organization_id  TEXT NOT NULL,
        member_id        TEXT NOT NULL,
        thread_id        TEXT NOT NULL,
        last_read_at     TEXT NOT NULL,
        PRIMARY KEY (organization_id, member_id, thread_id)
      );
      CREATE INDEX IF NOT EXISTS idx_conversation_reads_member
        ON conversation_reads(organization_id, member_id, thread_id);
    `,
  },
  {
    id: "014_run_steps",
    up: `
      CREATE TABLE IF NOT EXISTS run_steps (
        id               TEXT PRIMARY KEY,
        organization_id  TEXT NOT NULL,
        run_id           TEXT NOT NULL,
        thread_id        TEXT,
        agent_id         TEXT NOT NULL,
        tool_call_id     TEXT NOT NULL,
        tool_id          TEXT NOT NULL,
        action           TEXT NOT NULL,
        resource_type    TEXT NOT NULL,
        resource_path    TEXT NOT NULL DEFAULT '',
        input            TEXT NOT NULL DEFAULT '{}',
        output           TEXT,
        status           TEXT NOT NULL DEFAULT 'ok',
        created_at       TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_run_steps_run
        ON run_steps(organization_id, run_id, created_at);
    `,
  },
  {
    id: "016_approval_thread_id",
    up: `
      ALTER TABLE approvals ADD COLUMN thread_id TEXT;
      CREATE INDEX IF NOT EXISTS idx_approvals_thread
        ON approvals(organization_id, thread_id, status);
    `,
  },
  {
    id: "017_drop_thread_dispositions",
    up: `
      DROP TABLE IF EXISTS thread_dispositions;
    `,
  },
  {
    id: "018_message_metadata",
    up: `
      ALTER TABLE messages ADD COLUMN metadata TEXT NOT NULL DEFAULT '{}';
    `,
  },
  {
    id: "019_message_reasoning_content",
    up: `
      ALTER TABLE messages ADD COLUMN reasoning_content TEXT;
    `,
  },
  {
    id: "020_mcp_registry",
    up: `
      -- Phase 3 (MCP) — registry of MCP servers known to an organisation.
      -- A "server" is a stdio command, SSE endpoint, or HTTP-streamable
      -- URL the org has registered for its agents to use. Connection
      -- material that is sensitive (env vars on stdio, auth headers on
      -- remote) is stored as a key_ref pointer into the file-backed
      -- secret store — never inline. The redaction layer over the REST
      -- API ensures these never leak in responses.
      CREATE TABLE IF NOT EXISTS mcp_servers (
        id              TEXT PRIMARY KEY,
        organization_id TEXT NOT NULL,
        name            TEXT NOT NULL,
        description     TEXT NOT NULL DEFAULT '',
        category        TEXT NOT NULL DEFAULT 'general',
        transport       TEXT NOT NULL,
        command         TEXT,
        args            TEXT NOT NULL DEFAULT '[]',
        env_key_ref     TEXT,
        url             TEXT,
        headers_key_ref TEXT,
        isolation       TEXT NOT NULL DEFAULT 'shared',
        status          TEXT NOT NULL DEFAULT 'active',
        last_tested_at  TEXT,
        last_test_error TEXT,
        created_by      TEXT NOT NULL,
        created_at      TEXT NOT NULL,
        updated_at      TEXT NOT NULL,
        UNIQUE (organization_id, name)
      );
      CREATE INDEX IF NOT EXISTS idx_mcp_servers_org_status
        ON mcp_servers(organization_id, status, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_mcp_servers_org_category
        ON mcp_servers(organization_id, category);

      -- agent_mcp_attachments — many-to-many between members (agents) and
      -- mcp_servers. The scope column records which spirit role(s) may
      -- use the attachment:
      --   * 'worker'      (default) — worker spirits inherit this MCP
      --   * 'supervisor'  — only supervisor spirits may use it
      --   * 'both'        — both roles may use it
      -- This is the supervisor-boundary the architecture demanded:
      -- supervisors never automatically inherit arbitrary MCPs.
      CREATE TABLE IF NOT EXISTS agent_mcp_attachments (
        id              TEXT PRIMARY KEY,
        organization_id TEXT NOT NULL,
        member_id       TEXT NOT NULL,
        mcp_server_id   TEXT NOT NULL,
        scope           TEXT NOT NULL DEFAULT 'worker',
        created_at      TEXT NOT NULL,
        updated_at      TEXT NOT NULL,
        UNIQUE (organization_id, member_id, mcp_server_id)
      );
      CREATE INDEX IF NOT EXISTS idx_agent_mcp_attachments_member
        ON agent_mcp_attachments(organization_id, member_id);
      CREATE INDEX IF NOT EXISTS idx_agent_mcp_attachments_server
        ON agent_mcp_attachments(organization_id, mcp_server_id);

      -- mcp_tool_cache — last-known tool inventory per server. Populated
      -- by POST /settings/mcps/:id/test and consumed by:
      --   1. settings UI (so the page renders without re-connecting)
      --   2. governance UI (so policy rows can target real tool ids)
      --   3. runtime (as an optimistic fallback when listTools fails)
      -- The tools_json blob is an array of { name, description, inputSchema }
      -- objects mirroring the MCP listTools result.
      CREATE TABLE IF NOT EXISTS mcp_tool_cache (
        mcp_server_id   TEXT PRIMARY KEY,
        organization_id TEXT NOT NULL,
        tools_json      TEXT NOT NULL DEFAULT '[]',
        fetched_at      TEXT NOT NULL,
        error           TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_mcp_tool_cache_org
        ON mcp_tool_cache(organization_id);
    `,
  },
  {
    id: "020_run_wake_metadata",
    up: `
      ALTER TABLE runs ADD COLUMN terminating_tool TEXT;
      ALTER TABLE runs ADD COLUMN wake_reason TEXT;
      ALTER TABLE runs ADD COLUMN source_message_id TEXT;
      ALTER TABLE runs ADD COLUMN by_member_id TEXT;
      CREATE INDEX IF NOT EXISTS idx_runs_org_termination_wake_created
        ON runs(organization_id, terminating_tool, wake_reason, started_at);
    `,
  },
  {
    // L10 fix follow-up: enforce per-org+sender+clientMessageId
    // uniqueness AT THE DATABASE LAYER so concurrent retries with the
    // same clientMessageId can't both pass the application-level
    // lookup and both insert. The unique key lives inside the
    // metadata JSON blob (clientMessageId is not a column — by
    // design, to avoid a larger schema migration), and we use a
    // partial expression index so messages WITHOUT a
    // clientMessageId (the common case for agent posts) are not
    // constrained.
    //
    // On collision the application catches the SQLITE_CONSTRAINT
    // and returns the existing row, matching the lookup-hit
    // behaviour in conversations.ts. Read-then-insert is now
    // race-safe.
    id: "021_messages_client_message_id_unique",
    up: `
      CREATE UNIQUE INDEX IF NOT EXISTS idx_messages_client_dedupe
        ON messages(
          organization_id,
          sender_id,
          thread_id,
          json_extract(metadata, '$.clientMessageId')
        )
        WHERE json_extract(metadata, '$.clientMessageId') IS NOT NULL;
    `,
  },
  {
    // Bet 4 — durable commitment fields on todos. Promise extractor
    // populates these on agent self-commitments ("I'll draft X"); the
    // scheduler reads `last_progress_at` to re-wake idle owners and
    // `due_at` to surface deadline-letter system messages. All
    // nullable so legacy todo rows keep working.
    id: "022_todos_commitment_fields",
    up: `
      ALTER TABLE todos ADD COLUMN channel_id TEXT;
      ALTER TABLE todos ADD COLUMN source_message_id TEXT;
      ALTER TABLE todos ADD COLUMN deliverable_summary TEXT;
      ALTER TABLE todos ADD COLUMN due_at TEXT;
      ALTER TABLE todos ADD COLUMN last_progress_at TEXT;
      CREATE INDEX IF NOT EXISTS idx_todos_channel
        ON todos(organization_id, channel_id, status);
      CREATE INDEX IF NOT EXISTS idx_todos_due_at
        ON todos(organization_id, status, due_at);
    `,
  },
  {
    // Bet 4 follow-up — `listIdleCommitments` filters
    // `status IN (...) AND deliverable_summary IS NOT NULL`
    // and orders by `last_progress_at`. The migration-022 indexes
    // (channel-scoped and due-scoped) don't cover that access pattern;
    // the sweeper was doing a full-table scan + tempfile sort. This
    // index covers the hot path directly. The
    // `WHERE deliverable_summary IS NOT NULL` clause makes it a
    // partial index so the size stays small.
    id: "023_todos_idle_progress_index",
    up: `
      CREATE INDEX IF NOT EXISTS idx_todos_idle_progress
        ON todos(status, last_progress_at)
        WHERE deliverable_summary IS NOT NULL;
    `,
  },
  {
    // Empty-wake counter for the self-followup loop. The commitment
    // sweeper used to re-wake the owner every `idleThresholdMs`
    // until `due_at` elapsed (24h). When the model produced no
    // publishing terminator on each wake (only `self.note`, `ls`,
    // etc.), the conversation silently cycled for the full 24h
    // window. This counter is incremented on every empty self-
    // followup completion and reset when the owner actually
    // publishes. The service short-circuits `due_at` after K
    // consecutive empties so the deadline-letter fires early
    // (typical K=3, ~30min instead of 24h).
    id: "024_todos_empty_wake_count",
    up: `
      ALTER TABLE todos ADD COLUMN empty_wake_count INTEGER NOT NULL DEFAULT 0;
    `,
  },
  {
    // Renumbered from `022_scheduled_jobs` on merge with the
    // commitment-sweeper branch — both sides claimed migration 022.
    // `CREATE TABLE IF NOT EXISTS` is idempotent so DBs that already
    // applied the original 022_scheduled_jobs simply re-record this
    // migration id (harmless dual-record); fresh DBs see one create.
    id: "025_scheduled_jobs",
    up: `
      CREATE TABLE IF NOT EXISTS scheduled_jobs (
        id               TEXT PRIMARY KEY,
        organization_id  TEXT NOT NULL,
        name             TEXT NOT NULL,
        cron_expression  TEXT NOT NULL,
        prompt           TEXT NOT NULL,
        channel_id       TEXT,
        member_id        TEXT NOT NULL,
        status           TEXT NOT NULL DEFAULT 'active',
        last_run_at      TEXT,
        next_run_at      TEXT,
        run_count        INTEGER NOT NULL DEFAULT 0,
        last_error       TEXT,
        created_at       TEXT NOT NULL,
        updated_at       TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_scheduled_jobs_org
        ON scheduled_jobs(organization_id, status, next_run_at);
    `,
  },
  {
    // Bet 4 — workspace artifact search. `messages_fts` covers
    // chat history; this is its peer for the markdown/text files
    // agents `write` into the workspace. Without it, an agent that
    // produced `ai/memory-bank/tasks/foo.md` in channel A cannot
    // recall it by content from channel B without grepping disk on
    // every query. The backing table is required because FTS5 can't
    // index a filesystem directly — `write`/`edit`/`multiedit` hooks
    // UPSERT here, the FTS triggers mirror the messages_fts pattern.
    id: "026_workspace_files_fts",
    up: `
      CREATE TABLE IF NOT EXISTS workspace_files (
        organization_id  TEXT NOT NULL,
        path             TEXT NOT NULL,
        body             TEXT NOT NULL,
        written_by       TEXT NOT NULL,
        channel_id       TEXT,
        size_bytes       INTEGER NOT NULL DEFAULT 0,
        updated_at       TEXT NOT NULL,
        PRIMARY KEY (organization_id, path)
      );
      CREATE INDEX IF NOT EXISTS idx_workspace_files_org
        ON workspace_files(organization_id, updated_at DESC);
      CREATE INDEX IF NOT EXISTS idx_workspace_files_member
        ON workspace_files(organization_id, written_by, updated_at DESC);

      CREATE VIRTUAL TABLE IF NOT EXISTS workspace_files_fts USING fts5(
        path,
        body,
        content='workspace_files',
        content_rowid='rowid'
      );

      CREATE TRIGGER IF NOT EXISTS workspace_files_fts_ai
        AFTER INSERT ON workspace_files BEGIN
          INSERT INTO workspace_files_fts(rowid, path, body)
            VALUES (new.rowid, new.path, new.body);
        END;
      CREATE TRIGGER IF NOT EXISTS workspace_files_fts_ad
        AFTER DELETE ON workspace_files BEGIN
          INSERT INTO workspace_files_fts(workspace_files_fts, rowid, path, body)
            VALUES ('delete', old.rowid, old.path, old.body);
        END;
      CREATE TRIGGER IF NOT EXISTS workspace_files_fts_au
        AFTER UPDATE ON workspace_files BEGIN
          INSERT INTO workspace_files_fts(workspace_files_fts, rowid, path, body)
            VALUES ('delete', old.rowid, old.path, old.body);
          INSERT INTO workspace_files_fts(rowid, path, body)
            VALUES (new.rowid, new.path, new.body);
        END;
    `,
  },
  {
    // Bet 5 — memory_entries flat KV activation. The table has been
    // dormant since migration 001 with only `kind, content, metadata`
    // columns. Three additive columns turn it into a usable
    // per-(member, key) KV store: `key` for the lookup, `expires_at`
    // for TTL, `source_message_id` for provenance. The pre-existing
    // `content` column reuses as the value — no `value` column is
    // added so we avoid a redundant migration. The UNIQUE index on
    // (org, member, key) enforces "one value per key" at insert.
    id: "027_memory_entries_kv",
    up: `
      ALTER TABLE memory_entries ADD COLUMN key TEXT;
      ALTER TABLE memory_entries ADD COLUMN expires_at TEXT;
      ALTER TABLE memory_entries ADD COLUMN source_message_id TEXT;
      ALTER TABLE memory_entries ADD COLUMN last_recalled_at TEXT;
      CREATE UNIQUE INDEX IF NOT EXISTS idx_memory_entries_member_key
        ON memory_entries(organization_id, member_id, key)
        WHERE key IS NOT NULL;
      CREATE INDEX IF NOT EXISTS idx_memory_entries_expires
        ON memory_entries(organization_id, expires_at)
        WHERE expires_at IS NOT NULL;
    `,
  },
  {
    // Bet 6 — append-only decision log. The single-blob compaction
    // summary at conversation-summary.ts produces lossy bullet lists
    // that get re-summarised on every cycle (Letta-documented drift).
    // The decision log captures the load-bearing artifacts of a
    // channel — "we decided X" — in a structured form that the L1
    // diff summariser cannot overwrite. Append-only by convention:
    // there's no UPDATE column on the row, and `supersedes_id` lets
    // a newer decision shadow an older one without delete.
    id: "028_decision_log",
    up: `
      CREATE TABLE IF NOT EXISTS decision_log (
        id                TEXT PRIMARY KEY,
        organization_id   TEXT NOT NULL,
        channel_id        TEXT NOT NULL,
        decided_at        TEXT NOT NULL,
        decided_by        TEXT NOT NULL,
        decision_text     TEXT NOT NULL,
        source_message_id TEXT NOT NULL,
        supersedes_id     TEXT,
        created_at        TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_decision_log_channel
        ON decision_log(organization_id, channel_id, decided_at DESC);
      CREATE INDEX IF NOT EXISTS idx_decision_log_source
        ON decision_log(source_message_id);
    `,
  },
  {
    // Renumbered from main's `026_plugin_registry` on merge — our
    // 026/027/028 had already shipped to dogfood DBs. `CREATE TABLE
    // IF NOT EXISTS` is idempotent so DBs that already applied the
    // original 026_plugin_registry simply record this id (harmless
    // dual-record); fresh DBs see one create.
    id: "029_plugin_registry",
    up: `
      CREATE TABLE IF NOT EXISTS plugin_installs (
        id              TEXT PRIMARY KEY,
        organization_id TEXT NOT NULL,
        plugin_id       TEXT NOT NULL,
        plugin_name     TEXT NOT NULL,
        version         TEXT NOT NULL,
        source_url      TEXT NOT NULL,
        local_path      TEXT NOT NULL,
        status          TEXT NOT NULL DEFAULT 'installed',
        created_by      TEXT NOT NULL,
        created_at      TEXT NOT NULL,
        updated_at      TEXT NOT NULL,
        UNIQUE (organization_id, source_url)
      );
      CREATE INDEX IF NOT EXISTS idx_plugin_installs_org
        ON plugin_installs(organization_id, plugin_name);

      CREATE TABLE IF NOT EXISTS organization_skill_installs (
        id                  TEXT PRIMARY KEY,
        organization_id     TEXT NOT NULL,
        plugin_install_id   TEXT NOT NULL,
        plugin_id           TEXT NOT NULL,
        plugin_name         TEXT NOT NULL,
        skill_name          TEXT NOT NULL,
        command_name        TEXT NOT NULL,
        description         TEXT NOT NULL DEFAULT '',
        user_invocable      INTEGER NOT NULL DEFAULT 0,
        disable_model_invocation INTEGER NOT NULL DEFAULT 0,
        skill_path          TEXT NOT NULL,
        created_at         TEXT NOT NULL,
        updated_at         TEXT NOT NULL,
        UNIQUE (organization_id, plugin_install_id, skill_name)
      );
      CREATE INDEX IF NOT EXISTS idx_org_skill_installs_org
        ON organization_skill_installs(organization_id, plugin_name);
    `,
  },
  {
    // Post-review fix — Bet 5 follow-up. Migration 027's unique
    // index was `(organization_id, member_id, key)` with member_id
    // NULL-able for org-scoped writes. SQLite treats NULL as
    // distinct in unique indexes, so two org-scoped writes to the
    // same key inserted DIFFERENT rows instead of upserting the
    // existing one — breaking the documented "one key, one value"
    // contract. Fix: replace the index with one that uses a
    // non-null sentinel ('__org__') in place of NULL, and migrate
    // any existing NULL member_id rows to that sentinel.
    id: "030_memory_entries_org_scope_sentinel",
    up: `
      UPDATE memory_entries SET member_id = '__org__'
        WHERE member_id IS NULL;
      DROP INDEX IF EXISTS idx_memory_entries_member_key;
      CREATE UNIQUE INDEX IF NOT EXISTS idx_memory_entries_member_key
        ON memory_entries(organization_id, member_id, key)
        WHERE key IS NOT NULL;
    `,
  },
  {
    // Post-review fix — Bet 6 follow-up. Migration 028 created
    // `idx_decision_log_source` as a non-unique index, and
    // appendDecisionLogEntry used `INSERT OR IGNORE` on the UUID
    // primary key — so a replayed publish or concurrent extractor
    // hook could insert the same decision twice before the
    // `findDecisionBySourceMessage` pre-check raced to catch it.
    // Fix: dedup any existing duplicates keeping the earliest row
    // per (org, source_message_id), then replace the non-unique
    // index with a UNIQUE one. The upsert in the repository now
    // targets `ON CONFLICT(organization_id, source_message_id)`.
    id: "031_decision_log_source_unique",
    up: `
      DELETE FROM decision_log
        WHERE rowid NOT IN (
          SELECT MIN(rowid) FROM decision_log
            GROUP BY organization_id, source_message_id
        );
      DROP INDEX IF EXISTS idx_decision_log_source;
      CREATE UNIQUE INDEX IF NOT EXISTS idx_decision_log_source
        ON decision_log(organization_id, source_message_id);
    `,
  },
  {
    // Procedures-as-Culture (docs/procedures-as-culture.md).
    //
    // Two small tables: `procedure_revisions` is the append-only
    // version history surfaced in the UI; `run_procedures_applied`
    // captures which (scope, name, version) tuples were surfaced into
    // a given wake's system prompt so the trajectory log can render
    // them. Procedure BODIES still live on disk under
    // `ai/memory-bank/{org,channels,agents}/**/procedures/<slug>.md`
    // — neither table stores the body except as a per-revision
    // snapshot for history.
    id: "032_procedure_culture",
    up: `
      CREATE TABLE IF NOT EXISTS procedure_revisions (
        id              TEXT PRIMARY KEY,
        organization_id TEXT NOT NULL,
        scope           TEXT NOT NULL,
        scope_id        TEXT NOT NULL,
        name            TEXT NOT NULL,
        version         INTEGER NOT NULL,
        body_snapshot   TEXT NOT NULL,
        description     TEXT NOT NULL,
        enforced        INTEGER NOT NULL DEFAULT 0,
        updated_by      TEXT NOT NULL,
        updated_at      TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_procedure_revisions_lookup
        ON procedure_revisions(organization_id, scope, scope_id, name, version DESC);

      CREATE TABLE IF NOT EXISTS run_procedures_applied (
        organization_id TEXT NOT NULL,
        run_id          TEXT NOT NULL,
        scope           TEXT NOT NULL,
        scope_id        TEXT NOT NULL,
        name            TEXT NOT NULL,
        version         INTEGER NOT NULL,
        enforced        INTEGER NOT NULL DEFAULT 0,
        created_at      TEXT NOT NULL,
        PRIMARY KEY (organization_id, run_id, scope, scope_id, name)
      );
      CREATE INDEX IF NOT EXISTS idx_run_procedures_applied_run
        ON run_procedures_applied(organization_id, run_id);
    `,
  },
  {
    id: "033_migrate_self_notes_to_memories",
    up: `
      INSERT OR IGNORE INTO memory_entries (
        id, organization_id, member_id, kind, key, content, metadata, created_at, source_message_id
      )
      SELECT
        m.id,
        m.organization_id,
        m.sender_id,
        'fact',
        'self-note.' || m.id,
        m.content,
        '{"migratedFromSelfNote":true}',
        m.created_at,
        m.id
      FROM messages m
      INNER JOIN channels c
        ON c.id = m.channel_id
       AND c.organization_id = m.organization_id
      WHERE c.kind = 'self'
        AND m.sender_kind = 'agent';
    `,
  },
  {
    id: "034_member_shell_approval_mode",
    up: `
      ALTER TABLE members ADD COLUMN shell_approval_mode TEXT;
    `,
  },
  {
    id: "035_governance_rules",
    up: `
      CREATE TABLE IF NOT EXISTS governance_rules (
        id              TEXT PRIMARY KEY,
        organization_id TEXT NOT NULL,
        agent_id        TEXT NOT NULL,
        mcp_id          TEXT NOT NULL,
        tool_name       TEXT NOT NULL,
        state           TEXT NOT NULL DEFAULT 'allow',
        reason          TEXT,
        updated_at      TEXT NOT NULL,
        updated_by      TEXT,
        UNIQUE (organization_id, agent_id, mcp_id, tool_name)
      );
      CREATE INDEX IF NOT EXISTS idx_governance_rules_org
        ON governance_rules(organization_id, agent_id);
      CREATE INDEX IF NOT EXISTS idx_governance_rules_state
        ON governance_rules(organization_id, state);
    `,
  },
  {
    // Backfill UNIQUE constraints on plugin_installs and
    // organization_skill_installs.
    id: "036_plugin_registry_unique_indexes",
    up: `
      DELETE FROM organization_skill_installs
       WHERE plugin_install_id NOT IN (SELECT id FROM plugin_installs);

      DELETE FROM plugin_installs WHERE rowid NOT IN (
        SELECT MIN(rowid) FROM plugin_installs
         GROUP BY organization_id, source_url
      );

      DELETE FROM organization_skill_installs
       WHERE plugin_install_id NOT IN (SELECT id FROM plugin_installs);

      DELETE FROM organization_skill_installs WHERE rowid NOT IN (
        SELECT MIN(rowid) FROM organization_skill_installs
         GROUP BY organization_id, plugin_install_id, skill_name
      );

      CREATE UNIQUE INDEX IF NOT EXISTS idx_plugin_installs_unique_source
        ON plugin_installs(organization_id, source_url);

      CREATE UNIQUE INDEX IF NOT EXISTS idx_org_skill_installs_unique
        ON organization_skill_installs(organization_id, plugin_install_id, skill_name);
    `,
  },
  {
    id: "037_goal_task_questions",
    up: `
      CREATE TABLE IF NOT EXISTS goals (
        id            TEXT PRIMARY KEY,
        organization_id TEXT NOT NULL,
        channel_id    TEXT NOT NULL,
        title         TEXT NOT NULL,
        status        TEXT NOT NULL CHECK (status IN ('planning', 'running', 'completed', 'suspended', 'cancelled')),
        supervisor_id TEXT NOT NULL,
        plan_markdown TEXT NOT NULL DEFAULT '',
        plan_version  INTEGER NOT NULL DEFAULT 1,
        created_at    TEXT NOT NULL,
        updated_at    TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_goals_org ON goals(organization_id, status);
      CREATE INDEX IF NOT EXISTS idx_goals_org_channel ON goals(organization_id, channel_id, updated_at);

      CREATE TABLE IF NOT EXISTS goal_tasks (
        id                 TEXT PRIMARY KEY,
        organization_id    TEXT NOT NULL,
        goal_id            TEXT NOT NULL,
        title              TEXT NOT NULL,
        description        TEXT NOT NULL DEFAULT '',
        status             TEXT NOT NULL CHECK (status IN ('pending', 'in_progress', 'completed', 'blocked', 'cancelled', 'failed', 'blocked_by_failure')),
        assignee_id        TEXT NOT NULL,
        created_by         TEXT NOT NULL,
        depends_on_task_id TEXT,
        handover_summary   TEXT,
        created_at         TEXT NOT NULL,
        updated_at         TEXT NOT NULL,
        FOREIGN KEY (goal_id) REFERENCES goals(id) ON DELETE CASCADE,
        FOREIGN KEY (depends_on_task_id) REFERENCES goal_tasks(id) ON DELETE SET NULL
      );
      CREATE INDEX IF NOT EXISTS idx_goal_tasks_goal ON goal_tasks(goal_id, status);
      CREATE INDEX IF NOT EXISTS idx_goal_tasks_dep ON goal_tasks(depends_on_task_id);

      CREATE TABLE IF NOT EXISTS interactive_questions (
        id              TEXT PRIMARY KEY,
        organization_id TEXT NOT NULL,
        channel_id      TEXT NOT NULL,
        goal_id         TEXT,
        run_id          TEXT,
        tool_call_id    TEXT,
        question_text   TEXT NOT NULL,
        options_json    TEXT NOT NULL,
        status          TEXT NOT NULL CHECK (status IN ('pending', 'answered', 'superseded')),
        selected_option TEXT,
        created_at      TEXT NOT NULL,
        updated_at      TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_interactive_questions_channel
        ON interactive_questions(organization_id, channel_id, status);
      CREATE INDEX IF NOT EXISTS idx_interactive_questions_tool_call
        ON interactive_questions(organization_id, run_id, tool_call_id);
    `,
  },
  {
    id: "038_interactive_questions_run_id",
    up: `ALTER TABLE interactive_questions ADD COLUMN run_id TEXT;`,
  },
  {
    id: "039_interactive_questions_tool_call_id",
    up: `
      ALTER TABLE interactive_questions ADD COLUMN tool_call_id TEXT;
      CREATE INDEX IF NOT EXISTS idx_interactive_questions_tool_call
        ON interactive_questions(organization_id, run_id, tool_call_id);
    `,
  },
  {
    id: "040_channel_member_modes_backfill",
    up: `
      CREATE TABLE IF NOT EXISTS channel_member_modes (
        channel_id  TEXT NOT NULL,
        member_id   TEXT NOT NULL,
        mode        TEXT NOT NULL DEFAULT 'active',
        updated_at  TEXT NOT NULL,
        PRIMARY KEY (channel_id, member_id)
      );
    `,
  },
  {
    id: "041_goals_allow_multiple_per_channel",
    up: `
      DROP INDEX IF EXISTS idx_goals_org_channel;
      CREATE INDEX IF NOT EXISTS idx_goals_org_channel
        ON goals(organization_id, channel_id, updated_at);
    `,
  },
  {
    id: "042_member_channel_composite_pkeys",
    up: `
      ALTER TABLE members RENAME TO members_old;
      CREATE TABLE members (
        id               TEXT NOT NULL,
        organization_id  TEXT NOT NULL,
        name             TEXT NOT NULL,
        kind             TEXT NOT NULL,
        role_name        TEXT NOT NULL,
        presence         TEXT NOT NULL DEFAULT 'offline',
        created_at       TEXT NOT NULL,
        updated_at       TEXT NOT NULL,
        retired_at       TEXT,
        llm              TEXT,
        model            TEXT,
        shell_approval_mode TEXT,
        PRIMARY KEY (organization_id, id)
      );
      INSERT INTO members (id, organization_id, name, kind, role_name, presence, created_at, updated_at, retired_at, llm, model, shell_approval_mode)
      SELECT id, organization_id, name, kind, role_name, presence, created_at, updated_at, retired_at, llm, model, shell_approval_mode
      FROM members_old;
      DROP TABLE members_old;
      CREATE INDEX IF NOT EXISTS idx_members_org ON members(organization_id);

      ALTER TABLE channels RENAME TO channels_old;
      CREATE TABLE channels (
        id               TEXT NOT NULL,
        organization_id  TEXT NOT NULL,
        name             TEXT NOT NULL,
        kind             TEXT NOT NULL,
        topic            TEXT NOT NULL DEFAULT '',
        created_at       TEXT NOT NULL,
        updated_at       TEXT NOT NULL,
        parent_message_id TEXT,
        archived_at      TEXT,
        PRIMARY KEY (organization_id, id)
      );
      INSERT INTO channels (id, organization_id, name, kind, topic, created_at, updated_at, parent_message_id, archived_at)
      SELECT id, organization_id, name, kind, topic, created_at, updated_at, parent_message_id, archived_at
      FROM channels_old;
      DROP TABLE channels_old;
      CREATE INDEX IF NOT EXISTS idx_channels_org ON channels(organization_id);
    `,
  },
  {
    id: "043_channel_join_tables_org_scope",
    up: `
      ALTER TABLE channel_members RENAME TO channel_members_old;
      CREATE TABLE channel_members (
        organization_id TEXT NOT NULL,
        channel_id      TEXT NOT NULL,
        member_id       TEXT NOT NULL,
        PRIMARY KEY (organization_id, channel_id, member_id)
      );
      INSERT OR IGNORE INTO channel_members (organization_id, channel_id, member_id)
      SELECT c.organization_id, cm.channel_id, cm.member_id
      FROM channel_members_old cm
      JOIN channels c ON c.id = cm.channel_id;
      DROP TABLE channel_members_old;
      CREATE INDEX IF NOT EXISTS idx_channel_members_member
        ON channel_members(organization_id, member_id);

      ALTER TABLE channel_member_modes RENAME TO channel_member_modes_old;
      CREATE TABLE channel_member_modes (
        organization_id TEXT NOT NULL,
        channel_id      TEXT NOT NULL,
        member_id       TEXT NOT NULL,
        mode            TEXT NOT NULL DEFAULT 'active',
        updated_at      TEXT NOT NULL,
        PRIMARY KEY (organization_id, channel_id, member_id)
      );
      INSERT OR IGNORE INTO channel_member_modes (organization_id, channel_id, member_id, mode, updated_at)
      SELECT c.organization_id, cmm.channel_id, cmm.member_id, cmm.mode, cmm.updated_at
      FROM channel_member_modes_old cmm
      JOIN channels c ON c.id = cmm.channel_id;
      DROP TABLE channel_member_modes_old;
      CREATE INDEX IF NOT EXISTS idx_channel_member_modes_member
        ON channel_member_modes(organization_id, member_id);
    `,
  },
  {
    id: '044_mcp_tool_classifications',
    up: `
      CREATE TABLE IF NOT EXISTS mcp_tool_classifications (
        organization_id TEXT NOT NULL,
        mcp_server_id   TEXT NOT NULL,
        tool_name       TEXT NOT NULL,
        risk            TEXT NOT NULL CHECK (risk IN ('read','write','destructive')),
        source          TEXT NOT NULL CHECK (source IN ('inferred','manual','registry')),
        needs_review    INTEGER NOT NULL DEFAULT 0,
        reason          TEXT,
        updated_at      TEXT NOT NULL,
        updated_by      TEXT,
        PRIMARY KEY (organization_id, mcp_server_id, tool_name)
      );
      CREATE INDEX IF NOT EXISTS idx_mcp_tool_classifications_org
        ON mcp_tool_classifications(organization_id);
      CREATE INDEX IF NOT EXISTS idx_mcp_tool_classifications_org_mcp
        ON mcp_tool_classifications(organization_id, mcp_server_id);
    `,
  },
  {
    id: '045_agent_tool_attachments',
    up: `
      CREATE TABLE IF NOT EXISTS agent_tool_attachments (
        organization_id TEXT NOT NULL,
        member_id       TEXT NOT NULL,
        mcp_server_id   TEXT NOT NULL,
        tool_name       TEXT NOT NULL,
        scope           TEXT NOT NULL DEFAULT 'worker',
        created_at      TEXT NOT NULL,
        updated_at      TEXT NOT NULL,
        PRIMARY KEY (organization_id, member_id, mcp_server_id, tool_name)
      );
      CREATE INDEX IF NOT EXISTS idx_agent_tool_attachments_member
        ON agent_tool_attachments(organization_id, member_id);
      CREATE INDEX IF NOT EXISTS idx_agent_tool_attachments_member_server
        ON agent_tool_attachments(organization_id, member_id, mcp_server_id);
      CREATE INDEX IF NOT EXISTS idx_agent_tool_attachments_tool
        ON agent_tool_attachments(organization_id, mcp_server_id, tool_name);
    `,
  },
  {
    id: '046_goal_tasks_last_nudged_at',
    up: `ALTER TABLE goal_tasks ADD COLUMN last_nudged_at TEXT;`,
  },
  {
    id: '047_notification_channels',
    up: `
      CREATE TABLE IF NOT EXISTS notification_channels (
        id              TEXT PRIMARY KEY,
        organization_id TEXT NOT NULL,
        provider        TEXT NOT NULL CHECK(provider IN ('telegram', 'whatsapp', 'webhook')),
        config_json     TEXT NOT NULL DEFAULT '{}',
        enabled         INTEGER NOT NULL DEFAULT 1,
        notify_messages INTEGER NOT NULL DEFAULT 1,
        notify_approvals INTEGER NOT NULL DEFAULT 1,
        created_at      TEXT NOT NULL,
        updated_at      TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_notification_channels_org
        ON notification_channels(organization_id);
    `,
  },
  {
    id: '048_message_token_counts',
    up: `
      ALTER TABLE messages ADD COLUMN input_tokens INTEGER;
      ALTER TABLE messages ADD COLUMN output_tokens INTEGER;
    `,
  },
  {
    // Substrate for the connector dispatch design
    // (mcp_connector_dispatch_plan.md §7.1). Default 'native' so existing
    // rows preserve current spawn behavior exactly — the V2 spawn path is
    // tier-aware, the legacy spawn path is tier-blind. No backfill needed:
    // every existing attachment is treated as native, which matches what
    // the legacy buildMcpToolDefinitions does today.
    //
    // CHECK constraint is enforced at the Zod layer via
    // McpAttachmentTierSchema; SQLite ALTER TABLE doesn't support CHECK
    // additions cleanly and the existing 'scope' column follows the same
    // schema-only enforcement pattern.
    id: '048_agent_mcp_attachments_tier',
    up: `ALTER TABLE agent_mcp_attachments ADD COLUMN tier TEXT NOT NULL DEFAULT 'native';`,
  },
  {
    // Audit-write unwrap substrate (mcp_connector_dispatch_plan.md §12).
    // The current audit_events table carries action/target_type/target_id
    // + a metadata JSON blob, but no first-class columns for the unwrapped
    // tool tuple. The dispatch plan demands "every slack.post_message in
    // 24h across all agents" run against an indexed column rather than a
    // full-table scan with JSON parsing, so we promote the three pieces
    // of the tuple — server_id, tool_name, args_json — out of metadata
    // into their own columns and add the matching indexes.
    //
    // Existing rows have NULL on all three. No backfill: the §12 audit-
    // write layer that populates them is added in PR 7. Until then both
    // the V2 and legacy paths leave them NULL and queries gracefully
    // return empty sets.
    id: '049_audit_events_tool_unwrap_columns',
    up: `
      ALTER TABLE audit_events ADD COLUMN server_id TEXT;
      ALTER TABLE audit_events ADD COLUMN tool_name TEXT;
      ALTER TABLE audit_events ADD COLUMN args_json TEXT;
      CREATE INDEX IF NOT EXISTS idx_audit_tool
        ON audit_events(tool_name);
      CREATE INDEX IF NOT EXISTS idx_audit_server_tool
        ON audit_events(server_id, tool_name);
    `,
  },
  {
    // Bidirectional tier-curation suggestions store
    // (mcp_connector_dispatch_plan.md §9.4 / PR 9).
    //
    // PR 8 scaffolds the table + writer surface but does no analysis;
    // the table stays empty in production until PR 9 ships the audit-
    // driven demote/promote candidate logic. Having the schema land
    // ahead of the analysis means the settings panel ("Show usage")
    // can render a zero-state without a placeholder migration, and
    // PR 9 doesn't bundle a schema change with the analytics rollout.
    //
    // No CHECK constraint on `direction` — SQLite ALTER TABLE doesn't
    // support adding one cleanly and the Zod layer
    // (TierCurationSuggestionSchema) enforces the enum on every write.
    id: '050_tier_curation_suggestions',
    up: `
      CREATE TABLE IF NOT EXISTS tier_curation_suggestions (
        id                TEXT PRIMARY KEY,
        organization_id   TEXT NOT NULL,
        member_id         TEXT NOT NULL,
        mcp_server_id     TEXT NOT NULL,
        direction         TEXT NOT NULL,
        rationale         TEXT NOT NULL DEFAULT '',
        signal_metadata   TEXT NOT NULL DEFAULT '{}',
        status            TEXT NOT NULL DEFAULT 'pending',
        created_at        TEXT NOT NULL,
        resolved_at       TEXT,
        UNIQUE (organization_id, member_id, mcp_server_id, direction, status)
      );
      CREATE INDEX IF NOT EXISTS idx_tier_curation_org
        ON tier_curation_suggestions(organization_id, status, created_at);
    `,
  },
  {
    // Channel-attached MCPs (mcp_connector_dispatch_plan.md §17.5.2 / PR 10).
    //
    // The bulk-attachment fix. Per-agent attachments (agent_mcp_attachments)
    // stay byte-for-byte unchanged — channel attachment is purely additive,
    // and the V2 spawn's §17.5.3 union/dedup step is what actually folds
    // these rows into the agent's effective set. With the dispatch flag
    // off, this table exists but contributes nothing because the legacy
    // buildMcpToolDefinitions is tier-blind and per-agent-only.
    //
    // The `tier` column defaults to 'dispatch' on this table (NOT
    // 'native' like agent_mcp_attachments). Rationale: channels often
    // attach to many MCPs at once (10+ on a busy team channel) and
    // native ballooning is the exact problem §17.5.3 is designed to
    // prevent. Channel-vs-channel conflicts already resolve to dispatch
    // in code; making it the default closes the door on accidental
    // native promotion via the UI too. Promoting to native is a
    // deliberate operator action via the existing PR 6 tier toggle
    // (the new channel toggle lands in this PR).
    //
    // No CHECK constraint on `tier` or `scope`: SQLite ALTER TABLE
    // doesn't add them cleanly and the Zod layer
    // (ChannelMcpAttachmentSchema) enforces both enums on every write.
    id: '051_channel_mcp_attachments',
    up: `
      CREATE TABLE IF NOT EXISTS channel_mcp_attachments (
        id              TEXT PRIMARY KEY,
        organization_id TEXT NOT NULL,
        channel_id      TEXT NOT NULL,
        mcp_server_id   TEXT NOT NULL,
        scope           TEXT NOT NULL DEFAULT 'worker',
        tier            TEXT NOT NULL DEFAULT 'dispatch',
        created_at      TEXT NOT NULL,
        updated_at      TEXT NOT NULL,
        UNIQUE (organization_id, channel_id, mcp_server_id)
      );
      CREATE INDEX IF NOT EXISTS idx_channel_mcp_attachments_channel
        ON channel_mcp_attachments(organization_id, channel_id);
      CREATE INDEX IF NOT EXISTS idx_channel_mcp_attachments_server
        ON channel_mcp_attachments(organization_id, mcp_server_id);
    `,
  },
  {
    // Agent-generated attachments. Staging area for tool-result
    // captures and workspace-file refs the channel.* tools attach
    // to a message. Unpinned rows age out via the LRU sweeper;
    // pinning to a message id makes the row permanent.
    id: '052_agent_attachments',
    up: `
      CREATE TABLE IF NOT EXISTS agent_attachments (
        id                      TEXT PRIMARY KEY,
        organization_id         TEXT NOT NULL,
        run_id                  TEXT NOT NULL,
        member_id               TEXT NOT NULL,
        source_tool_call_id     TEXT,
        source_server_id        TEXT,
        source_tool_name        TEXT,
        category                TEXT NOT NULL,
        mime_type               TEXT NOT NULL,
        filename                TEXT NOT NULL,
        storage_path            TEXT NOT NULL,
        byte_size               INTEGER NOT NULL,
        created_at              TEXT NOT NULL,
        pinned_to_message_id    TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_agent_attachments_run
        ON agent_attachments(organization_id, run_id);
      CREATE INDEX IF NOT EXISTS idx_agent_attachments_unpinned
        ON agent_attachments(organization_id, created_at)
        WHERE pinned_to_message_id IS NULL;
      CREATE INDEX IF NOT EXISTS idx_agent_attachments_tool_call
        ON agent_attachments(source_tool_call_id);
    `,
  },
  {
    // Heartbeat + self-improvement type discriminator on scheduled_jobs.
    // Existing schedule rows get type='schedule' via the DEFAULT.
    id: '053_heartbeat_type',
    up: `ALTER TABLE scheduled_jobs ADD COLUMN type TEXT NOT NULL DEFAULT 'schedule' CHECK(type IN ('schedule','heartbeat','self_improvement'));`,
  },
  {
    // Self-improvement review results. Each row records one post-run
    // review: what the agent reviewed, what it decided to write/change,
    // and which memory or procedure entries were affected.
    id: '054_self_improvement_reviews',
    up: `
      CREATE TABLE IF NOT EXISTS self_improvement_reviews (
        id                TEXT PRIMARY KEY,
        organization_id   TEXT NOT NULL,
        run_id            TEXT NOT NULL,
        member_id         TEXT NOT NULL,
        trigger_type      TEXT NOT NULL CHECK(trigger_type IN ('heartbeat','post_turn','manual')),
        summary           TEXT NOT NULL DEFAULT '',
        memory_writes     INTEGER NOT NULL DEFAULT 0,
        procedure_writes  INTEGER NOT NULL DEFAULT 0,
        created_at        TEXT NOT NULL,
        updated_at        TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_self_improvement_reviews_org
        ON self_improvement_reviews(organization_id);
      CREATE INDEX IF NOT EXISTS idx_self_improvement_reviews_run
        ON self_improvement_reviews(organization_id, run_id);
    `,
  },
  {
    id: '055_message_tool_simplification',
    up: migrateStoredTeamConfigTools,
  },
  {
    id: "056_role_tool_storage_simplification",
    up: migrateStoredTeamConfigTools,
  },
  {
    id: "057_strip_baseline_role_tools",
    up: migrateStoredTeamConfigTools,
  },
  {
    id: "058_strip_all_baseline_role_tools",
    up: migrateStoredTeamConfigTools,
  },
  {
    id: "059_wake_intents",
    up: `
      CREATE TABLE IF NOT EXISTS wake_intents (
        id                 TEXT PRIMARY KEY,
        organization_id    TEXT NOT NULL,
        thread_id          TEXT NOT NULL,
        channel_id         TEXT,
        member_id          TEXT NOT NULL,
        message_id         TEXT NOT NULL,
        message_created_at TEXT NOT NULL,
        by_member_id       TEXT NOT NULL,
        reason             TEXT NOT NULL,
        wake_reason        TEXT NOT NULL,
        status             TEXT NOT NULL DEFAULT 'pending',
        created_at         TEXT NOT NULL,
        dispatched_at      TEXT,
        dropped_at         TEXT,
        UNIQUE (organization_id, member_id, message_id)
      );
      CREATE INDEX IF NOT EXISTS idx_wake_intents_thread
        ON wake_intents(organization_id, thread_id, status, message_created_at, message_id, created_at);
      CREATE INDEX IF NOT EXISTS idx_wake_intents_member
        ON wake_intents(organization_id, member_id, status);
    `,
  },
  {
    id: "060_workflows",
    up: `
      CREATE TABLE IF NOT EXISTS workflow_definitions (
        id               TEXT PRIMARY KEY,
        organization_id  TEXT NOT NULL,
        name             TEXT NOT NULL,
        description      TEXT,
        graph_json       TEXT NOT NULL,
        version          INTEGER NOT NULL DEFAULT 1,
        created_by       TEXT,
        created_at       TEXT NOT NULL,
        updated_at       TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_workflow_definitions_org
        ON workflow_definitions(organization_id, name);

      CREATE TABLE IF NOT EXISTS workflow_runs (
        id                     TEXT PRIMARY KEY,
        organization_id        TEXT NOT NULL,
        workflow_definition_id TEXT,
        name                   TEXT NOT NULL,
        graph_snapshot         TEXT NOT NULL,
        graph_sha256           TEXT NOT NULL,
        input_text             TEXT,
        status                 TEXT NOT NULL,
        initiated_by           TEXT NOT NULL,
        channel_id             TEXT NOT NULL,
        thread_id              TEXT NOT NULL,
        last_transition_token  TEXT,
        created_at             TEXT NOT NULL,
        updated_at             TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_workflow_runs_org_status
        ON workflow_runs(organization_id, status, updated_at);

      CREATE TABLE IF NOT EXISTS workflow_node_runs (
        id                  TEXT PRIMARY KEY,
        workflow_run_id     TEXT NOT NULL REFERENCES workflow_runs(id),
        node_id             TEXT NOT NULL,
        attempt             INTEGER NOT NULL,
        kind                TEXT NOT NULL,
        agent_id            TEXT,
        child_run_id        TEXT,
        output_path         TEXT,
        output_sha256       TEXT,
        output_size_bytes   INTEGER,
        output_json         TEXT,
        summary             TEXT,
        approval_request_id TEXT,
        status              TEXT NOT NULL,
        failure_reason      TEXT,
        started_at          TEXT,
        completed_at        TEXT,
        UNIQUE (workflow_run_id, node_id, attempt)
      );
      CREATE INDEX IF NOT EXISTS idx_workflow_node_runs_run
        ON workflow_node_runs(workflow_run_id, status);

      ALTER TABLE runs ADD COLUMN workflow_run_id TEXT;
      ALTER TABLE runs ADD COLUMN workflow_node_id TEXT;
      CREATE INDEX IF NOT EXISTS idx_runs_workflow
        ON runs(workflow_run_id);
    `,
  },
  {
    id: "061_workflow_channel_scope",
    up: `
      ALTER TABLE workflow_definitions ADD COLUMN channel_id TEXT;
      CREATE INDEX IF NOT EXISTS idx_workflow_definitions_channel
        ON workflow_definitions(organization_id, channel_id);
    `,
  },
  {
    id: "062_workflow_run_origin_thread",
    up: `
      ALTER TABLE workflow_runs ADD COLUMN origin_thread_id TEXT;
    `,
  },
  {
    // Machine-readable failure code (`auth`, `rate_limited`, ...) for
    // failed runs, so clients fetching a run later can branch on it the
    // same way they do on the live run.completed event.
    id: "063_run_error_code",
    up: `
      ALTER TABLE runs ADD COLUMN error_code TEXT;
    `,
  },
  {
    // Opening a delegate or workflow thread used to replace its channel's
    // members. Reads hid that by adding the members of the channel's threads.
    // Reads now use channel_members alone, so put back whoever is missing from
    // it. Workspaces shared one thread row per id, so its members may come from
    // another workspace: ids unknown here are skipped, and a workspace that did
    // not own the row gets back its people. The second insert returns the agents
    // of such a workspace from its other threads in the channel. The third returns
    // people to the channels where they always belong and none is left: the
    // general channel, and channels that syncing ujima.config.ts emptied.
    id: "064_restore_channel_members",
    up: `
      INSERT OR IGNORE INTO channel_members (organization_id, channel_id, member_id)
      SELECT c.organization_id, c.id, m.id
      FROM threads t
      JOIN thread_members tm ON tm.thread_id = t.id
      JOIN channels c ON c.id = t.id
      JOIN members m ON m.organization_id = c.organization_id AND m.id = tm.member_id
      WHERE t.channel_id = t.id
        AND (c.organization_id = t.organization_id OR m.kind = 'human');

      INSERT OR IGNORE INTO channel_members (organization_id, channel_id, member_id)
      SELECT c.organization_id, c.id, m.id
      FROM channels c
      JOIN threads t ON t.organization_id = c.organization_id AND t.channel_id = c.id
      JOIN thread_members tm ON tm.thread_id = t.id
      JOIN members m ON m.organization_id = c.organization_id AND m.id = tm.member_id
      WHERE NOT EXISTS (
        SELECT 1 FROM threads own WHERE own.organization_id = c.organization_id AND own.id = c.id
      );

      INSERT OR IGNORE INTO channel_members (organization_id, channel_id, member_id)
      SELECT c.organization_id, c.id, m.id
      FROM channels c
      JOIN members m ON m.organization_id = c.organization_id
        AND m.kind = 'human' AND m.retired_at IS NULL
      WHERE (c.kind = 'general' OR EXISTS (
        SELECT 1 FROM config_field_ownership o
        WHERE o.organization_id = c.organization_id AND o.entity_type = 'channel'
          AND o.entity_id = c.id AND o.field_name = 'name' AND o.owner = 'config'
      )) AND NOT EXISTS (
        SELECT 1 FROM channel_members cm
        JOIN members person ON person.organization_id = cm.organization_id
          AND person.id = cm.member_id AND person.kind = 'human'
        WHERE cm.organization_id = c.organization_id AND cm.channel_id = c.id
      );
    `,
  },
  {
    // Every workspace has a "general" channel, so a global thread id let only
    // one of them own the thread. The others kept their messages without a
    // thread row and could not open them; give them their rows back.
    id: "065_threads_org_scope",
    up: `
      ALTER TABLE threads RENAME TO threads_old;
      CREATE TABLE threads (
        organization_id  TEXT NOT NULL,
        id               TEXT NOT NULL,
        channel_id       TEXT,
        title            TEXT NOT NULL DEFAULT '',
        created_at       TEXT NOT NULL,
        updated_at       TEXT NOT NULL,
        PRIMARY KEY (organization_id, id)
      );
      INSERT INTO threads (organization_id, id, channel_id, title, created_at, updated_at)
      SELECT organization_id, id, channel_id, title, created_at, updated_at
      FROM threads_old;
      INSERT INTO threads (organization_id, id, channel_id, title, created_at, updated_at)
      SELECT m.organization_id, m.thread_id, MAX(m.channel_id), COALESCE(MAX(c.name), ''),
             MIN(m.created_at), MAX(m.created_at)
      FROM messages m
      LEFT JOIN channels c ON c.organization_id = m.organization_id AND c.id = m.channel_id
      WHERE NOT EXISTS (
        SELECT 1 FROM threads_old t
        WHERE t.organization_id = m.organization_id AND t.id = m.thread_id
      )
      GROUP BY m.organization_id, m.thread_id;

      ALTER TABLE thread_members RENAME TO thread_members_old;
      CREATE TABLE thread_members (
        organization_id  TEXT NOT NULL,
        thread_id        TEXT NOT NULL,
        member_id        TEXT NOT NULL,
        PRIMARY KEY (organization_id, thread_id, member_id)
      );
      INSERT INTO thread_members (organization_id, thread_id, member_id)
      SELECT t.organization_id, tm.thread_id, tm.member_id
      FROM thread_members_old tm
      JOIN threads_old t ON t.id = tm.thread_id;
      INSERT OR IGNORE INTO thread_members (organization_id, thread_id, member_id)
      SELECT cm.organization_id, cm.channel_id, cm.member_id
      FROM channel_members cm
      JOIN threads t ON t.organization_id = cm.organization_id AND t.id = cm.channel_id
      WHERE t.channel_id = t.id;

      DROP TABLE thread_members_old;
      DROP TABLE threads_old;
    `,
  },
  {
    // Channel history had no index and sorted every message of the workspace.
    // The new indexes start with organization_id, so they also cover the
    // queries of the two they replace. Most message updates change only
    // metadata; those no longer rewrite the search entry.
    id: "066_message_history_indexes",
    up: `
      CREATE INDEX IF NOT EXISTS idx_messages_thread_history
        ON messages(organization_id, thread_id, created_at, id);
      CREATE INDEX IF NOT EXISTS idx_messages_channel_history
        ON messages(organization_id, channel_id, created_at, id);
      DROP INDEX IF EXISTS idx_messages_thread;
      DROP INDEX IF EXISTS idx_messages_org;

      DROP TRIGGER IF EXISTS messages_fts_au;
      CREATE TRIGGER messages_fts_au AFTER UPDATE OF content ON messages
      WHEN old.content IS NOT new.content BEGIN
        INSERT INTO messages_fts(messages_fts, rowid, body) VALUES('delete', old.rowid, old.content);
        INSERT INTO messages_fts(rowid, body) VALUES (new.rowid, new.content);
      END;
    `,
  },
  {
    id: "067_goal_task_nudge_count",
    up: `
      ALTER TABLE goal_tasks ADD COLUMN nudge_count INTEGER NOT NULL DEFAULT 0;
    `,
  },
  {
    // Finds the latest human message of an organization without a full scan.
    id: "068_messages_org_kind_index",
    up: `
      CREATE INDEX IF NOT EXISTS idx_messages_org_kind
        ON messages(organization_id, kind, created_at);
    `,
  },
  {
    // Which provider and model took over a run while the member's own was down.
    id: "069_run_fallback_model",
    up: (db) => {
      if (hasTable(db, "runs")) db.exec("ALTER TABLE runs ADD COLUMN fallback_model TEXT");
    },
  },
  {
    id: "070_message_react_tool",
    up: migrateStoredTeamConfigTools,
  },
  {
    id: "071_run_lookup_indexes",
    up: (db) => {
      if (!hasTable(db, "runs")) return;
      db.exec(`
        CREATE INDEX IF NOT EXISTS idx_runs_thread_history
          ON runs(organization_id, thread_id, started_at, id);
        CREATE INDEX IF NOT EXISTS idx_runs_active
          ON runs(organization_id, started_at, id)
          WHERE status IN ('queued', 'running', 'waiting_for_approval', 'waiting_for_input');
        CREATE INDEX IF NOT EXISTS idx_runs_active_thread
          ON runs(organization_id, thread_id, agent_id, started_at)
          WHERE status IN ('queued', 'running', 'waiting_for_approval', 'waiting_for_input');
      `);
      if (!hasTable(db, "run_steps")) return;
      db.exec(`
        CREATE INDEX IF NOT EXISTS idx_run_steps_call
          ON run_steps(organization_id, run_id, tool_call_id);
        CREATE INDEX IF NOT EXISTS idx_run_steps_tool
          ON run_steps(organization_id, run_id, tool_id);
      `);
    },
  },
  {
    // A run that ends with a tool, such as a reaction, has no message that could hold its tokens.
    id: "072_run_token_counts",
    up: (db) => {
      if (!hasTable(db, "runs")) return;
      db.exec("ALTER TABLE runs ADD COLUMN input_tokens INTEGER");
      db.exec("ALTER TABLE runs ADD COLUMN output_tokens INTEGER");
    },
  },
  {
    id: "073_channel_volunteers",
    up: (db) => {
      if (!hasTable(db, "channels")) return;
      db.exec("ALTER TABLE channels ADD COLUMN volunteers INTEGER NOT NULL DEFAULT 0");
    },
  },
];

export interface DbOptions {
  dbPath: string;
}

export function openDatabase(options: DbOptions): DbHandle {
  if (options.dbPath !== ":memory:") {
    mkdirSync(dirname(options.dbPath), {recursive: true});
  }

  const Database = resolveDatabaseConstructor();
  const db = new Database(options.dbPath);

  db.exec("PRAGMA journal_mode = WAL");
  db.exec("PRAGMA synchronous = NORMAL");
  db.exec("PRAGMA foreign_keys = ON");
  runMigrations(db);
  return db;
}

function runMigrations(db: DbHandle): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      id         TEXT PRIMARY KEY,
      applied_at INTEGER NOT NULL
    );
  `);

  const select = db.prepare("SELECT id FROM schema_migrations");
  const applied = new Set(
    (select.all() as {id: string}[]).map((row) => row.id)
  );
  const insert = db.prepare(
    "INSERT INTO schema_migrations (id, applied_at) VALUES (?, ?)"
  );

  for (const m of MIGRATIONS) {
    if (applied.has(m.id)) continue;
    if (
      m.id === "011_approval_tool_call_id" &&
      hasColumn(db, "approvals", "tool_call_id")
    ) {
      insert.run(m.id, Date.now());
      continue;
    }
    if (
      m.id === "018_message_metadata" &&
      hasColumn(db, "messages", "metadata")
    ) {
      insert.run(m.id, Date.now());
      continue;
    }
    if (m.id === "020_run_wake_metadata" && !hasTable(db, "runs")) {
      insert.run(m.id, Date.now());
      continue;
    }
    if (
      m.id === "038_interactive_questions_run_id" &&
      (!hasTable(db, "interactive_questions") || hasColumn(db, "interactive_questions", "run_id"))
    ) {
      insert.run(m.id, Date.now());
      continue;
    }
    if (
      m.id === "039_interactive_questions_tool_call_id" &&
      (!hasTable(db, "interactive_questions") || hasColumn(db, "interactive_questions", "tool_call_id"))
    ) {
      insert.run(m.id, Date.now());
      continue;
    }
    if (
      m.id === "019_message_reasoning_content" &&
      hasColumn(db, "messages", "reasoning_content")
    ) {
      insert.run(m.id, Date.now());
      continue;
    }
    if (
      m.id === "048_message_token_counts" &&
      hasColumn(db, "messages", "input_tokens") &&
      hasColumn(db, "messages", "output_tokens")
    ) {
      insert.run(m.id, Date.now());
      continue;
    }
    if (
      m.id === "048_agent_mcp_attachments_tier" &&
      hasColumn(db, "agent_mcp_attachments", "tier")
    ) {
      insert.run(m.id, Date.now());
      continue;
    }
    if (
      m.id === "049_audit_events_tool_unwrap_columns" &&
      (!hasTable(db, "audit_events") ||
        hasColumn(db, "audit_events", "server_id"))
    ) {
      // Two skip conditions: (a) audit_events absent — synthetic legacy
      // test fixtures simulate a pre-003 state that never materialised
      // the table; record applied and move on (no production DB hits
      // this branch). (b) column already present — idempotent re-run.
      insert.run(m.id, Date.now());
      continue;
    }
    if (
      m.id === "063_run_error_code" &&
      (!hasTable(db, "runs") || hasColumn(db, "runs", "error_code"))
    ) {
      insert.run(m.id, Date.now());
      continue;
    }
    // Renumbered through merges (was 044 before main claimed 044/045).
    // Dev DBs that ran the earlier id already have the column.
    if (
      m.id === "046_goal_tasks_last_nudged_at" &&
      hasColumn(db, "goal_tasks", "last_nudged_at")
    ) {
      insert.run(m.id, Date.now());
      continue;
    }
    db.exec("BEGIN");
    try {
      if (typeof m.up === "string") {
        db.exec(m.up);
      } else {
        m.up(db);
      }
      insert.run(m.id, Date.now());
      db.exec("COMMIT");
    } catch (err) {
      db.exec("ROLLBACK");
      throw err;
    }
  }
}

export function nowMs(): number {
  return Date.now();
}

function hasColumn(db: DbHandle, table: string, column: string): boolean {
  const rows = db.prepare(`PRAGMA table_info(${table})`).all() as {
    name?: unknown;
  }[];
  return rows.some((row) => row.name === column);
}

function hasTable(db: DbHandle, table: string): boolean {
  const row = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?")
    .get(table) as {name?: unknown} | undefined;
  return row?.name === table;
}

const TOOL_ID_REWRITES: Record<string, string | null> = {
  // Replaced by message.react, which every agent has, so nothing is stored for them.
  "channel.close": null,
  "channel.pass": null,
  "channel.ack": null,
  "channel.post": null,
  "channel.dm": null,
  "channel.handoff": null,
  message: null,
};

const BASELINE_AGENT_TOOL_IDS = new Set([
  "procedure",
  "message.react",
  "channel.reply",
  "channel.recall",
  "channel.read",
  "channel.list",
  "channel.set_member_mode",
  "view",
  "ls",
  "glob",
  "grep",
  "write",
  "edit",
  "multiedit",
  "shell",
  "download",
  "fetch",
  "web_search",
  "goal.start",
  "goal.task.update",
  "question.ask",
  "memory.write",
  "memory.recall",
  "memory.forget",
  "schedule",
  "agent.delegate",
  "skill.read",
  "mcp",
]);

function rewriteToolList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const tools = value
    .filter((tool): tool is string => typeof tool === "string")
    .map((tool) => (tool in TOOL_ID_REWRITES ? TOOL_ID_REWRITES[tool] : tool))
    .filter((tool): tool is string => typeof tool === "string" && tool.length > 0)
    .filter((tool) => !BASELINE_AGENT_TOOL_IDS.has(tool));
  return [...new Set(tools)];
}

function migrateStoredTeamConfigTools(db: DbHandle): void {
  if (!hasTable(db, "workspace_settings")) return;
  const rows = db
    .prepare("SELECT organization_id, value FROM workspace_settings WHERE key = ?")
    .all("team.config") as {organization_id: string; value: string}[];
  const update = db.prepare(
    "UPDATE workspace_settings SET value = ?, updated_at = ? WHERE organization_id = ? AND key = ?",
  );
  const updatedAt = new Date().toISOString();

  for (const row of rows) {
    let config: unknown;
    try {
      config = JSON.parse(row.value);
    } catch {
      continue;
    }
    if (!config || typeof config !== "object") continue;
    const record = config as Record<string, unknown>;
    const roles = Array.isArray(record.roles)
      ? record.roles.map((role) => {
          if (!role || typeof role !== "object") return role;
          return {
            ...(role as Record<string, unknown>),
            tools: rewriteToolList((role as Record<string, unknown>).tools),
          };
        })
      : record.roles;
    const tools =
      record.tools && typeof record.tools === "object" && !Array.isArray(record.tools)
        ? Object.fromEntries(
            Object.entries(record.tools as Record<string, unknown>)
              .map(([tool, value]) => [tool in TOOL_ID_REWRITES ? TOOL_ID_REWRITES[tool] : tool, value] as const)
              .filter((entry): entry is readonly [string, unknown] => typeof entry[0] === "string"),
          )
        : record.tools;
    update.run(JSON.stringify({ ...record, roles, tools }), updatedAt, row.organization_id, "team.config");
  }
}
