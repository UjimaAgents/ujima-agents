import type { MCPDef } from '@ujima/shared';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import { SIGN_IN_NEEDED, type ConnectorAuth } from './oauth';
import { buildTransport } from './transport';

export interface ToolInfo {
  name: string;
  description?: string;
  inputSchema?: unknown;
  // Mirrors the MCP spec's `annotations.destructiveHint`. We carry it
  // through verbatim so the classifier and admin UI can read the
  // server's own intent before falling back to verb heuristics.
  destructive?: boolean;
}

export interface ToolCallResult {
  content: unknown;
  isError?: boolean;
}

export interface ToolCallContext {
  agentId: string;
  taskId?: string;
  sessionId?: string;
  abortSignal?: AbortSignal;
}

export interface MCPConnection {
  readonly id: string;
  readonly def: MCPDef;
  listTools(): Promise<ToolInfo[]>;
  callTool(ctx: ToolCallContext, toolName: string, args: unknown): Promise<ToolCallResult>;
  close(): Promise<void>;
  isOpen(): boolean;
}

export interface ConnectOptions {
  clientName?: string;
  clientVersion?: string;
  transport?: Transport;
  /** Working directory for stdio MCPs. Ignored for non-stdio. */
  cwd?: string;
  /** The sign-in of a remote connector. */
  auth?: ConnectorAuth;
  onToolCall?: (
    ctx: ToolCallContext,
    mcpId: string,
    toolName: string,
    args: unknown,
    result: ToolCallResult,
    durationMs: number,
  ) => void | Promise<void>;
}

type QueueItem = () => Promise<void>;
const MCP_TOOL_CALL_TIMEOUT_MS = 60_000;

export async function connectMCP(
  def: MCPDef,
  options: ConnectOptions = {},
): Promise<MCPConnection> {
  const transport = options.transport ?? buildTransport(def, { cwd: options.cwd, auth: options.auth });
  const client = new Client(
    { name: options.clientName ?? 'ujima', version: options.clientVersion ?? '0.1.0' },
    { capabilities: {} },
  );

  const stderrChunks: string[] = [];
  if (transport instanceof StdioClientTransport) {
    const s = transport.stderr;
    if (s) {
      s.on('data', (chunk: Buffer | string) => {
        const text = typeof chunk === 'string' ? chunk : chunk.toString('utf8');
        stderrChunks.push(text);
        while (stderrChunks.join('').length > 4000) stderrChunks.shift();
      });
    }
  }

  try {
    await client.connect(transport);
  } catch (err) {
    if (options.auth && isUnauthorizedError(err)) throw new Error(SIGN_IN_NEEDED);
    const stderr = stderrChunks.join('').trim();
    const base = err instanceof Error ? err.message : String(err);
    throw new Error(stderr ? `${base} — child stderr: ${stderr}` : base);
  }

  let open = true;
  // The server can end while nobody uses it.
  client.onclose = () => {
    open = false;
  };
  const explain = (error: unknown) =>
    options.auth && isUnauthorizedError(error) ? new Error(SIGN_IN_NEEDED) : error;
  const closeIfLost = (error: unknown) => {
    if (!isConnectionClosedError(error) && !isLostSessionError(error) && !isMcpCallAbortError(error)) return;
    open = false;
    void client.close().catch(() => {
      /* already closed */
    });
  };
  const queue: QueueItem[] = [];
  let draining = false;

  async function drain(): Promise<void> {
    if (draining) return;
    draining = true;
    try {
      while (queue.length > 0) {
        const next = queue.shift();
        if (next) await next();
      }
    } finally {
      draining = false;
    }
  }

  function enqueue<T>(work: () => Promise<T>): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      queue.push(async () => {
        try {
          resolve(await work());
        } catch (err) {
          reject(err as Error);
        }
      });
      void drain();
    });
  }

  return {
    id: def.id,
    def,

    async listTools() {
      return enqueue(async () => {
        const res = await client.listTools().catch((error: unknown) => {
          closeIfLost(error);
          throw explain(error);
        });
        return res.tools.map((t) => {
          const annotations = (t as { annotations?: { destructiveHint?: boolean } })
            .annotations;
          const destructive =
            typeof annotations?.destructiveHint === 'boolean'
              ? annotations.destructiveHint
              : undefined;
          return {
            name: t.name,
            description: t.description,
            inputSchema: t.inputSchema,
            ...(destructive !== undefined ? { destructive } : {}),
          };
        });
      });
    },

    async callTool(ctx, toolName, args) {
      const start = Date.now();
      let result: ToolCallResult;
      try {
        result = await enqueue<ToolCallResult>(async () => {
          const res = await withAbortTimeout(
            client.callTool({
              name: toolName,
              arguments: (args ?? {}) as Record<string, unknown>,
            }),
            ctx.abortSignal,
            MCP_TOOL_CALL_TIMEOUT_MS,
            toolName,
          );
          return {
            content: res.content,
            isError: typeof res.isError === 'boolean' ? res.isError : undefined,
          };
        });
      } catch (err) {
        closeIfLost(err);
        throw explain(err);
      }
      // MCP returned a content error (not a throw) indicating the browser/
      // backend process has been torn down. Drop the connection so the pool
      // starts a new one for the next call.
      closeIfLost(resultErrorText(result));
      const duration = Date.now() - start;
      if (options.onToolCall) {
        await options.onToolCall(ctx, def.id, toolName, args, result, duration);
      }
      return result;
    },

    async close() {
      if (!open) return;
      open = false;
      await client.close();
    },

    isOpen() {
      return open;
    },
  };
}

/**
 * Signals from long-running backend MCPs (Playwright, Puppeteer-MCP, headless
 * browsers, etc.) that the underlying process/page/context has been torn down
 * out from under us. When we see one of these the connection is no longer
 * usable — a retry against the same handle will just error again.
 *
 * Matches the user-facing messages Playwright MCP emits:
 *   "Target page, context or browser has been closed"
 *   "Target closed"
 *   "Protocol error ...: Target closed"
 *   "Browser has been closed"
 * Plus transport-level signals.
 */
export function isConnectionClosedError(input: unknown): boolean {
  const text = extractErrorText(input);
  if (!text) return false;
  const lowered = text.toLowerCase();
  return (
    lowered.includes('target page, context or browser has been closed') ||
    lowered.includes('target closed') ||
    lowered.includes('browser has been closed') ||
    lowered.includes('browser context has been closed') ||
    lowered.includes('session closed') ||
    lowered.includes('transport is closed') ||
    lowered.includes('connection closed')
  );
}

/** An HTTP server that restarted no longer knows our session. Only a new connection helps. */
function isLostSessionError(input: unknown): boolean {
  return input instanceof Error && /session not found|no valid session/i.test(input.message);
}

/** The SDK puts the status in `code`, except for a message sent over the older SSE transport. */
function isUnauthorizedError(input: unknown): boolean {
  return input instanceof Error && ((input as { code?: unknown }).code === 401 || input.message.includes('(HTTP 401)'));
}

function extractErrorText(input: unknown): string | undefined {
  if (!input) return undefined;
  if (typeof input === 'string') return input;
  if (input instanceof Error) return input.message;
  if (typeof input === 'object') {
    const maybe = input as { message?: unknown };
    if (typeof maybe.message === 'string') return maybe.message;
  }
  return undefined;
}

function resultErrorText(result: ToolCallResult): string | undefined {
  if (!result.isError) return undefined;
  const content = result.content;
  if (!Array.isArray(content)) return undefined;
  const parts: string[] = [];
  for (const piece of content as unknown[]) {
    if (piece && typeof piece === 'object') {
      const maybe = piece as { type?: unknown; text?: unknown };
      if (maybe.type === 'text' && typeof maybe.text === 'string') parts.push(maybe.text);
    }
  }
  return parts.join('\n') || undefined;
}

function isMcpCallAbortError(input: unknown): boolean {
  return input instanceof Error && input.message.startsWith('MCP tool call ');
}

function withAbortTimeout<T>(
  work: Promise<T>,
  signal: AbortSignal | undefined,
  timeoutMs: number,
  toolName: string,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => finish(new Error(`MCP tool call timed out after ${timeoutMs}ms: ${toolName}`)), timeoutMs);
    const onAbort = () => finish(new Error(`MCP tool call aborted: ${toolName}`));
    const cleanup = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    };
    const finish = (error?: Error, value?: T) => {
      if (settled) return;
      settled = true;
      cleanup();
      if (error) reject(error);
      else resolve(value as T);
    };
    if (signal?.aborted) {
      finish(new Error(`MCP tool call aborted: ${toolName}`));
      return;
    }
    signal?.addEventListener('abort', onAbort, { once: true });
    work.then((value) => finish(undefined, value), (error: unknown) => {
      finish(error instanceof Error ? error : new Error(String(error)));
    });
  });
}
