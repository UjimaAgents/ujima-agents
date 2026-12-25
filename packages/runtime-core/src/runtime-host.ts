import type { GovernancePolicy, ToolRiskClass } from '@ujima/shared';
import type { UjimaDb } from '@ujima/context-store';
import { openDb } from '@ujima/context-store';
import type { PermissionMiddleware } from '@ujima/permissions';
import { createPermissionMiddleware } from '@ujima/permissions';
import type { MCPPool } from '@ujima/mcp-client';
import { createMCPPool } from '@ujima/mcp-client';
import { join } from 'node:path';
import type { Logger } from './logger';
import { noopLogger } from './logger';
import type { WorkspaceStore } from './workspaces';
import { createWorkspaceStore } from './workspaces';

export interface RuntimeHostDeps {
  /**
   * Absolute path to the runtime home dir (usually `$UJIMA_HOME`). The host
   * creates it if missing; the sqlite db lives at `{homeDir}/data/ujima.db`.
   */
  homeDir: string;
  logger?: Logger;
  /**
   * Returns the currently-active governance policy (hot-reload friendly) or
   * `undefined` if the workspace has none. Called on every tool check.
   */
  policyResolver?: () => GovernancePolicy | undefined;
  classificationLookup?: (
    mcpId: string,
    toolName: string,
  ) => ToolRiskClass | 'unknown' | undefined;
}

/** The long-lived resources of one daemon process, closed together on shutdown. */
export interface RuntimeHost {
  readonly db: UjimaDb;
  readonly permissions: PermissionMiddleware;
  readonly pool: MCPPool;
  readonly workspaces: WorkspaceStore;
  readonly dbPath: string;
  shutdown(): Promise<void>;
}

export async function createRuntimeHost(deps: RuntimeHostDeps): Promise<RuntimeHost> {
  const logger = deps.logger ?? noopLogger;
  const dbPath = join(deps.homeDir, 'data', 'ujima.db');
  const db = openDb({ dbPath });
  const permissions = createPermissionMiddleware({
    audit: db.audit,
    agentState: db.agentState,
    governancePolicy: deps.policyResolver,
    classificationLookup: deps.classificationLookup,
  });
  const pool = createMCPPool({});
  const workspaces = createWorkspaceStore(db.raw);
  logger.info('runtime-host: initialised', { dbPath, homeDir: deps.homeDir });

  let shuttingDown = false;

  async function shutdown(): Promise<void> {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info('runtime-host: shutdown requested');

    try {
      db.raw.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    } catch (err) {
      logger.warn('runtime-host: wal_checkpoint failed', { error: errMessage(err) });
    }

    try {
      await pool.closeAll();
    } catch (err) {
      logger.warn('runtime-host: pool.closeAll failed', { error: errMessage(err) });
    }

    try {
      await db.close();
    } catch (err) {
      logger.warn('runtime-host: db.close failed', { error: errMessage(err) });
    }

    logger.info('runtime-host: shutdown complete');
  }

  return { db, permissions, pool, workspaces, dbPath, shutdown };
}

function errMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
