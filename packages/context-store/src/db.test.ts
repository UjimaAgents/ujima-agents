import { mkdtemp, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { openDatabase } from './db';

interface LegacySqliteDatabase {
  exec(sql: string): void;
  prepare(sql: string): { run(...params: unknown[]): unknown };
  close(): void;
}

type LegacySqliteCtor = new (path: string) => LegacySqliteDatabase;

const requireSqlite = createRequire(__filename);

function resolveLegacyTestDatabase(): LegacySqliteCtor {
  const isBun = typeof process !== 'undefined' && Boolean(process.versions?.bun);
  if (isBun) {
    return (requireSqlite('bun:sqlite') as { Database: LegacySqliteCtor }).Database;
  }
  try {
    return (requireSqlite('node:sqlite') as { DatabaseSync: LegacySqliteCtor }).DatabaseSync;
  } catch {
    return requireSqlite('better-sqlite3') as LegacySqliteCtor;
  }
}

const LegacyDatabase = resolveLegacyTestDatabase();

describe('database migrations', () => {
  const tempDirs: string[] = [];

  afterEach(async () => {
    await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
  });

  it('backfills message_mentions from legacy messages.mentions during 006 upgrade', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'ujima-db-migration-'));
    tempDirs.push(dir);
    const dbPath = join(dir, 'legacy.sqlite');

    const legacy = new LegacyDatabase(dbPath);
    legacy.exec(`
      CREATE TABLE schema_migrations (
        id TEXT PRIMARY KEY,
        applied_at INTEGER NOT NULL
      );

      CREATE TABLE channels (
        id TEXT PRIMARY KEY,
        organization_id TEXT NOT NULL,
        name TEXT NOT NULL,
        kind TEXT NOT NULL,
        topic TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        archived_at TEXT
      );

      CREATE TABLE members (
        id TEXT PRIMARY KEY,
        organization_id TEXT NOT NULL,
        name TEXT NOT NULL,
        kind TEXT NOT NULL,
        role_name TEXT NOT NULL,
        presence TEXT NOT NULL DEFAULT 'offline',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        retired_at TEXT
      );

      -- Link tables introduced by 003_org_mode_core. Migration 043 ALTERs
      -- both into composite-keyed shapes, so they must exist on legacy
      -- fixtures that claim 003 was applied or the rename fails.
      CREATE TABLE channel_members (
        channel_id TEXT NOT NULL,
        member_id  TEXT NOT NULL,
        PRIMARY KEY (channel_id, member_id)
      );

      CREATE TABLE channel_member_modes (
        channel_id TEXT NOT NULL,
        member_id  TEXT NOT NULL,
        mode       TEXT NOT NULL DEFAULT 'active',
        updated_at TEXT NOT NULL,
        PRIMARY KEY (channel_id, member_id)
      );

      CREATE TABLE threads (
        id              TEXT PRIMARY KEY,
        organization_id TEXT NOT NULL,
        channel_id      TEXT,
        title           TEXT NOT NULL DEFAULT '',
        created_at      TEXT NOT NULL,
        updated_at      TEXT NOT NULL
      );

      CREATE TABLE thread_members (
        thread_id TEXT NOT NULL,
        member_id TEXT NOT NULL,
        PRIMARY KEY (thread_id, member_id)
      );

      CREATE TABLE config_field_ownership (
        organization_id          TEXT NOT NULL,
        entity_type              TEXT NOT NULL,
        entity_id                TEXT NOT NULL,
        field_name               TEXT NOT NULL,
        owner                    TEXT NOT NULL DEFAULT 'dashboard',
        allow_dashboard_override INTEGER NOT NULL DEFAULT 0,
        updated_at               TEXT NOT NULL,
        PRIMARY KEY (organization_id, entity_type, entity_id, field_name)
      );

      CREATE TABLE messages (
        id TEXT PRIMARY KEY,
        organization_id TEXT NOT NULL,
        thread_id TEXT NOT NULL,
        channel_id TEXT,
        sender_id TEXT NOT NULL,
        sender_kind TEXT NOT NULL,
        kind TEXT NOT NULL,
        content TEXT NOT NULL,
        mentions TEXT NOT NULL DEFAULT '[]',
        created_at TEXT NOT NULL,
        tool_calls TEXT NOT NULL DEFAULT '[]'
      );

      CREATE TABLE runs (
        id TEXT PRIMARY KEY,
        organization_id TEXT NOT NULL,
        agent_id TEXT NOT NULL,
        thread_id TEXT,
        status TEXT NOT NULL,
        step TEXT NOT NULL DEFAULT '',
        summary TEXT NOT NULL DEFAULT '',
        started_at TEXT NOT NULL,
        ended_at TEXT
      );

      -- Tables introduced by 004_additive_ports. The fixture is hand-
      -- rolled so each migration we mark "applied" must have its
      -- artefacts present, otherwise later migrations that ALTER one
      -- of them (e.g. 009 ADDS task_session_id to todos, 027 ALTERs
      -- memory_entries) blow up.
      CREATE TABLE todos (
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

      CREATE TABLE memory_entries (
        id               TEXT PRIMARY KEY,
        organization_id  TEXT NOT NULL,
        member_id        TEXT,
        kind             TEXT NOT NULL,
        content          TEXT NOT NULL,
        metadata         TEXT NOT NULL DEFAULT '{}',
        created_at       TEXT NOT NULL
      );

      CREATE TABLE approvals (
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
        resolved_at      TEXT,
        tool_call_id     TEXT
      );
    `);

    const appliedAt = Date.now();
    const insertMigration = legacy.prepare(
      'INSERT INTO schema_migrations (id, applied_at) VALUES (?, ?)',
    );
    for (const id of [
      '001_initial',
      '002_workspaces',
      '003_org_mode_core',
      '004_additive_ports',
      '005_config_reconcile',
    ]) {
      insertMigration.run(id, appliedAt);
    }

    legacy
      .prepare(
        `INSERT INTO channels (
          id, organization_id, name, kind, topic, created_at, updated_at, archived_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        'general',
        'org-1',
        'general',
        'general',
        '',
        '2026-04-27T08:00:00.000Z',
        '2026-04-27T08:00:00.000Z',
        null,
      );

    legacy
      .prepare(
        `INSERT INTO messages (
          id,
          organization_id,
          thread_id,
          channel_id,
          sender_id,
          sender_kind,
          kind,
          content,
          mentions,
          created_at,
          tool_calls
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        'msg-1',
        'org-1',
        'general',
        'general',
        'owner',
        'human',
        'human',
        'hello team',
        '["frontend-alice","frontend-bob"]',
        '2026-04-27T08:00:00.000Z',
        '[]',
      );
    legacy.close();

    const upgraded = openDatabase({ dbPath });
    const mentions = upgraded
      .prepare(
        'SELECT message_id, member_id, kind, created_at FROM message_mentions WHERE message_id = ? ORDER BY member_id ASC',
      )
      .all('msg-1') as {
      message_id: string;
      member_id: string;
      kind: string;
      created_at: string;
    }[];

    expect(mentions).toEqual([
      {
        message_id: 'msg-1',
        member_id: 'frontend-alice',
        kind: 'mention',
        created_at: '2026-04-27T08:00:00.000Z',
      },
      {
        message_id: 'msg-1',
        member_id: 'frontend-bob',
        kind: 'mention',
        created_at: '2026-04-27T08:00:00.000Z',
      },
    ]);

    upgraded.close();
  });

  it('migration 049 lands server_id/tool_name/args_json on the live audit_events (not the pre-003 renamed table)', () => {
    // Locks in that 049 targets the post-003 audit_events table, the one
    // the dispatch plan's §12 audit-write layer (PR 7) will populate.
    // Migration 003 both RENAMEs the original audit_events to
    // task_audit_events and CREATEs a fresh audit_events with the
    // action/target_type shape — both happen in the same 003 body, so
    // by the time 049 runs the live table exists and the ALTERs apply
    // to the right rows. A previous review iteration mistook the rename
    // for a destruction; this test refutes that class of concern.
    const db = openDatabase({ dbPath: ':memory:' });
    const cols = (
      db.prepare('PRAGMA table_info(audit_events)').all() as { name: string }[]
    ).map((c) => c.name);
    expect(cols).toEqual(expect.arrayContaining(['server_id', 'tool_name', 'args_json']));

    const taskCols = (
      db.prepare('PRAGMA table_info(task_audit_events)').all() as { name: string }[]
    ).map((c) => c.name);
    // The pre-003 renamed table is untouched by 049 — proof that we
    // ALTERed the right table.
    expect(taskCols).not.toContain('server_id');
    expect(taskCols).not.toContain('args_json');

    db.close();
  });

  it('064 and 065 repair channels and threads shared by several workspaces', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'ujima-db-migration-'));
    tempDirs.push(dir);
    const dbPath = join(dir, 'before-064.sqlite');
    const old = openDatabase({ dbPath });
    // The state that the old code left behind: org-1 owns the only "general"
    // thread row, org-2 wrote its members into it, and a delegate thread
    // replaced the members of org-1's channel. The workspace that owned
    // "triage" was deleted together with the thread row org-2 needed. A config
    // sync removed the owner from "synced".
    old.exec(`
      DELETE FROM schema_migrations WHERE id BETWEEN '064' AND '067';
      DROP TABLE threads;
      DROP TABLE thread_members;
      CREATE TABLE threads (
        id TEXT PRIMARY KEY, organization_id TEXT NOT NULL, channel_id TEXT,
        title TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL, updated_at TEXT NOT NULL
      );
      CREATE INDEX idx_threads_org ON threads(organization_id);
      CREATE INDEX idx_threads_channel ON threads(channel_id);
      CREATE TABLE thread_members (
        thread_id TEXT NOT NULL, member_id TEXT NOT NULL, PRIMARY KEY (thread_id, member_id)
      );
      INSERT INTO members (id, organization_id, name, kind, role_name, created_at, updated_at) VALUES
        ('owner', 'org-1', 'Owner', 'human', 'owner', 't', 't'),
        ('ava', 'org-1', 'Ava', 'agent', 'pm', 't', 't'),
        ('bo', 'org-1', 'Bo', 'agent', 'pm', 't', 't'),
        ('owner', 'org-2', 'Owner', 'human', 'owner', 't', 't'),
        ('ava', 'org-2', 'Ava', 'agent', 'pm', 't', 't'),
        ('bo', 'org-2', 'Bo', 'agent', 'pm', 't', 't'),
        ('yan', 'org-3', 'Yan', 'human', 'member', 't', 't'),
        ('zoe', 'org-3', 'Zoe', 'human', 'owner', 't', 't'),
        ('ava', 'org-3', 'Ava', 'agent', 'pm', 't', 't');
      INSERT INTO channels (id, organization_id, name, kind, created_at, updated_at) VALUES
        ('general', 'org-1', 'general', 'general', 't', 't'),
        ('general', 'org-2', 'general', 'general', 't', 't'),
        ('general', 'org-3', 'general', 'general', 't', 't'),
        ('triage', 'org-2', 'triage', 'group', 't', 't'),
        ('synced', 'org-2', 'synced', 'group', 't', 't'),
        ('agents-only', 'org-2', 'agents-only', 'group', 't', 't');
      INSERT INTO config_field_ownership
        (organization_id, entity_type, entity_id, field_name, owner, updated_at) VALUES
        ('org-2', 'channel', 'synced', 'name', 'config', 't');
      INSERT INTO channel_members (organization_id, channel_id, member_id) VALUES
        ('org-1', 'general', 'ava'), ('org-2', 'general', 'ava'), ('org-2', 'triage', 'owner'),
        ('org-2', 'synced', 'ava'), ('org-2', 'agents-only', 'ava'), ('org-3', 'general', 'ava');
      INSERT INTO threads (id, organization_id, channel_id, title, created_at, updated_at) VALUES
        ('general', 'org-1', 'general', 'general', 't0', 't0'),
        ('delegate:1', 'org-1', 'general', 'delegate', 't0', 't0'),
        ('delegate:2', 'org-2', 'general', 'delegate', 't0', 't0');
      INSERT INTO thread_members (thread_id, member_id) VALUES
        ('general', 'owner'), ('general', 'ava'), ('general', 'bo'), ('general', 'not-in-org-1'),
        ('delegate:1', 'ava'), ('delegate:1', 'temp-agent'),
        ('delegate:2', 'owner'), ('delegate:2', 'bo');
      INSERT INTO messages
        (id, organization_id, thread_id, channel_id, sender_id, sender_kind, kind, content, created_at) VALUES
        ('m1', 'org-1', 'general', 'general', 'owner', 'human', 'text', 'apple', 't1'),
        ('m2', 'org-2', 'general', 'general', 'owner', 'human', 'text', 'banana', 't2'),
        ('m3', 'org-2', 'general', 'general', 'owner', 'human', 'text', 'cherry', 't3'),
        ('m4', 'org-2', 'triage', 'triage', 'owner', 'human', 'text', 'damson', 't4');
      INSERT INTO attachments
        (id, organization_id, filename, mime_type, category, size_bytes, storage_path, uploaded_by, created_at)
        VALUES ('a1', 'org-2', 'a.txt', 'text/plain', 'document', 1, '/a', 'owner', 't');
      INSERT INTO message_attachments (message_id, attachment_id) VALUES ('m2', 'a1');
    `);
    old.close();

    const read = () => {
      const db = openDatabase({ dbPath });
      const list = (sql: string) =>
        (db.prepare(sql).all() as { line: string }[]).map((row) => row.line);
      const state = {
        threads: list(
          `SELECT organization_id || ' ' || id || ' ' || channel_id || ' ' || title || ' ' || created_at AS line
             FROM threads ORDER BY line`,
        ),
        threadMembers: list(
          "SELECT organization_id || ' ' || thread_id || ' ' || member_id AS line FROM thread_members ORDER BY line",
        ),
        channelMembers: list(
          "SELECT organization_id || ' ' || channel_id || ' ' || member_id AS line FROM channel_members ORDER BY line",
        ),
        messages: list("SELECT organization_id || ' ' || id AS line FROM messages ORDER BY line"),
        attachments: list("SELECT message_id || ' ' || attachment_id AS line FROM message_attachments"),
        search: list(
          `SELECT m.id AS line FROM messages_fts JOIN messages m ON m.rowid = messages_fts.rowid
            WHERE messages_fts MATCH 'banana'`,
        ),
        brokenForeignKeys: db.prepare('PRAGMA foreign_key_check').all(),
      };
      db.close();
      return state;
    };

    const upgraded = read();
    expect(upgraded).toEqual({
      threads: [
        'org-1 delegate:1 general delegate t0',
        'org-1 general general general t0',
        'org-2 delegate:2 general delegate t0',
        'org-2 general general general t2',
        'org-2 triage triage triage t4',
      ],
      threadMembers: [
        'org-1 delegate:1 ava',
        'org-1 delegate:1 temp-agent',
        'org-1 general ava',
        'org-1 general bo',
        'org-1 general not-in-org-1',
        'org-1 general owner',
        'org-2 delegate:2 bo',
        'org-2 delegate:2 owner',
        'org-2 general ava',
        'org-2 general bo',
        'org-2 general owner',
        'org-2 triage owner',
      ],
      channelMembers: [
        'org-1 general ava',
        'org-1 general bo',
        'org-1 general owner',
        'org-2 agents-only ava',
        'org-2 general ava',
        'org-2 general bo',
        'org-2 general owner',
        'org-2 synced ava',
        'org-2 synced owner',
        'org-2 triage owner',
        'org-3 general ava',
        'org-3 general yan',
        'org-3 general zoe',
      ],
      messages: ['org-1 m1', 'org-2 m2', 'org-2 m3', 'org-2 m4'],
      attachments: ['m2 a1'],
      search: ['m2'],
      brokenForeignKeys: [],
    });
    expect(read()).toEqual(upgraded);
  });

  it('adds the reminder count to goal tasks saved before it existed', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'ujima-db-migration-'));
    tempDirs.push(dir);
    const dbPath = join(dir, 'before-067.sqlite');
    const before = openDatabase({ dbPath });
    before.exec(`
      ALTER TABLE goal_tasks DROP COLUMN nudge_count;
      DELETE FROM schema_migrations WHERE id = '067_goal_task_nudge_count';
      INSERT INTO goals (id, organization_id, channel_id, title, status, supervisor_id, created_at, updated_at)
        VALUES ('goal', 'org', 'general', 'Ship', 'running', 'ava', 'then', 'then');
      INSERT INTO goal_tasks (id, organization_id, goal_id, title, status, assignee_id, created_by, created_at, updated_at, last_nudged_at)
        VALUES ('task', 'org', 'goal', 'Build', 'pending', 'ben', 'ava', 'then', 'then', 'then');
    `);
    before.close();

    const after = openDatabase({ dbPath });
    expect(after.prepare('SELECT title, last_nudged_at, nudge_count FROM goal_tasks').all()).toEqual([
      { title: 'Build', last_nudged_at: 'then', nudge_count: 0 },
    ]);
    after.close();
  });

  it('migration 070 removes the old turn-ending tools from a stored team config', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'ujima-db-migration-'));
    tempDirs.push(dir);
    const dbPath = join(dir, 'before-070.sqlite');
    const before = openDatabase({ dbPath });
    const config = JSON.stringify({
      tools: { 'channel.close': { id: 'channel.close' } },
      roles: [{ name: 'engineer', tools: ['channel.close', 'channel.pass', 'channel.ack', 'custom'] }],
    });
    before.exec(`
      DELETE FROM schema_migrations WHERE id = '070_message_react_tool';
      INSERT INTO workspace_settings (organization_id, key, value, updated_at)
        VALUES ('org', 'team.config', '${config}', 'then');
    `);
    before.close();

    const after = openDatabase({ dbPath });
    const row = after.prepare("SELECT value FROM workspace_settings WHERE organization_id = 'org'").all()[0] as { value: string };
    expect(JSON.parse(row.value)).toEqual({
      tools: {},
      roles: [{ name: 'engineer', tools: ['custom'] }],
    });
    after.close();
  });
});
