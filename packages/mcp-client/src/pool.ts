import type { MCPDef } from '@ujima/shared';
import { isConnectionClosedError, type ConnectOptions, type MCPConnection } from './connection';
import { connectMCPWithCacheRecovery } from './cache-recovery';
import type { ConnectorAuth } from './oauth';

export interface PoolGetOptions {
  /**
   * Agent requesting this connection. When the MCP def has
   * `isolation: 'per-agent'`, each agent gets its own dedicated process.
   * Ignored for shared MCPs (the default).
   */
  agentId?: string;
  /**
   * Optional caller-local path scopes. Pooling ignores these because they
   * affect wrapper behavior, not which MCP process should be reused.
   */
  scopePaths?: string[];
  /**
   * Working directory for the child process — typically the agent's
   * org workspace_root. Different cwds get separate pool entries.
   */
  cwd?: string;
  /** The sign-in of a remote connector. A new sign-in replaces the connection. */
  auth?: ConnectorAuth;
}

export interface MCPPool {
  get(def: MCPDef, opts?: PoolGetOptions): Promise<MCPConnection>;
  has(mcpId: string, opts?: PoolGetOptions): boolean;
  size(): number;
  /** Stops every server of this connector, each after its last call. */
  closeOne(mcpId: string): void;
  closeAll(): Promise<void>;
}

/** cwd is fixed at spawn time, so different cwds cannot share a process. */
function poolKey(mcpId: string, agentId: string | undefined, cwd: string | undefined): string {
  return `${mcpId}${agentId ? `::agent::${agentId}` : ''}${cwd ? `::cwd::${cwd}` : ''}`;
}

/** The settings that a running server cannot pick up. A new name or description is not one of them. */
function configOf({ transport, command, args, env, url, headers }: MCPDef, opts: PoolGetOptions | undefined): string {
  return JSON.stringify([transport, command, args, env, url, headers, opts?.auth?.id]);
}

interface Slot {
  config: string;
  ready: Promise<MCPConnection>;
  /** Set once `ready` resolves. */
  connection?: MCPConnection;
  calls: number;
  /** Replaced by a server with other settings. Closes after its last call. */
  retired?: boolean;
}

export function createMCPPool(defaults: ConnectOptions = {}): MCPPool {
  const slots = new Map<string, Slot>();
  /** How often each connector was turned off or deleted. Who holds it from before must not start it again. */
  const removals = new Map<string, number>();
  const removalsOf = (mcpId: string) => removals.get(mcpId) ?? 0;

  function start(def: MCPDef, key: string, opts: PoolGetOptions | undefined): Slot {
    const slot: Slot = {
      config: configOf(def, opts),
      calls: 0,
      ready: connectMCPWithCacheRecovery(def, { ...defaults, ...(opts?.cwd ? { cwd: opts.cwd } : {}), auth: opts?.auth }).then(
        ({ connection, recovery }) => {
          if (recovery) {
            // Single-line breadcrumb so operators can see why this MCP
            // is suddenly downloading every cold start. The Test path
            // surfaces this same condition to the UI as a chip.
            console.warn(
              `[mcp-pool] "${def.id}": retried with isolated npm cache (${recovery.cacheDir}) — host npm cache looks corrupted`,
            );
          }
          slot.connection = connection;
          return connection;
        },
      ),
    };
    slot.ready.catch(() => {
      if (slots.get(key) === slot) slots.delete(key);
    });
    slots.set(key, slot);
    return slot;
  }

  /** The running server for these settings, started now when there is none. */
  async function running(def: MCPDef, opts: PoolGetOptions | undefined): Promise<Slot> {
    const key = poolKey(def.id, def.isolation === 'per-agent' ? opts?.agentId : undefined, opts?.cwd);
    let slot = slots.get(key);
    const ended = slot?.connection && !slot.connection.isOpen();
    if (!slot || ended || slot.config !== configOf(def, opts)) {
      if (slot) {
        slot.retired = true;
        closeWhenIdle(slot);
      }
      slot = start(def, key, opts);
    }
    await slot.ready;
    return slot;
  }

  /** Stays usable for as long as the caller keeps it: a server that ended is started again. */
  async function createHandle(def: MCPDef, opts: PoolGetOptions | undefined): Promise<MCPConnection> {
    const removalsBefore = removalsOf(def.id);
    let slot = await running(def, opts);
    async function use<T>(work: (connection: MCPConnection) => Promise<T>): Promise<T> {
      if (removalsOf(def.id) !== removalsBefore) throw new Error(`Connector "${def.name}" was turned off or changed`);
      if (!slot.connection?.isOpen()) slot = await running(def, opts);
      const used = slot;
      used.calls += 1;
      try {
        return await work(await used.ready);
      } finally {
        used.calls -= 1;
        if (used.retired) closeWhenIdle(used);
      }
    }
    return {
      id: def.id,
      def,
      async listTools() {
        try {
          return await use((connection) => connection.listTools());
        } catch (error) {
          if (!isConnectionClosedError(error)) throw error;
          return use((connection) => connection.listTools());
        }
      },
      async callTool(ctx, toolName, args) {
        try {
          return await use((connection) => connection.callTool(ctx, toolName, args));
        } catch (error) {
          if (!isConnectionClosedError(error)) throw error;
          // Not sent again: the server may have done the work before it stopped.
          throw new Error(
            `${(error as Error).message}. The connector stopped during this call, so it may already have run. Check before you call it again.`,
          );
        }
      },
      async close() {
        await slot.connection?.close();
      },
      isOpen: () => !!slot.connection?.isOpen(),
    };
  }

  return {
    get: createHandle,

    has(mcpId, opts) {
      return !!slots.get(poolKey(mcpId, opts?.agentId, opts?.cwd))?.connection?.isOpen();
    },

    size() {
      return [...slots.values()].filter((slot) => slot.connection?.isOpen()).length;
    },

    closeOne(mcpId) {
      removals.set(mcpId, removalsOf(mcpId) + 1);
      for (const [key, slot] of slots) {
        if (key !== mcpId && !key.startsWith(`${mcpId}::`)) continue;
        slots.delete(key);
        slot.retired = true;
        closeWhenIdle(slot);
      }
    },

    async closeAll() {
      const all = [...slots.values()];
      slots.clear();
      await Promise.allSettled(
        all.map((slot) => {
          if (slot.connection) return slot.connection.close();
          // Still starting. Do not wait for it, but do not leave it running either.
          void slot.ready.then((connection) => connection.close()).catch(() => undefined);
          return undefined;
        }),
      );
    },
  };
}

function closeWhenIdle(slot: Slot): void {
  if (slot.calls > 0) return;
  void slot.ready.then((connection) => connection.close()).catch(() => undefined);
}
