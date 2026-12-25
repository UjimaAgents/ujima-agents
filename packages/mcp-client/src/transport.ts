import { childProcessEnv, type MCPDef } from '@ujima/shared';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { SSEClientTransport } from '@modelcontextprotocol/sdk/client/sse.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';

export interface BuildTransportOptions {
  /** Working directory for stdio child processes. */
  cwd?: string;
}

export function buildTransport(
  def: MCPDef,
  options: BuildTransportOptions = {},
): Transport {
  switch (def.transport) {
    case 'stdio': {
      if (!def.command) {
        throw new Error(`MCP "${def.id}": stdio transport requires a command`);
      }
      return new StdioClientTransport({
        command: def.command,
        args: def.args,
        env: { ...childProcessEnv(), ...def.env },
        stderr: 'pipe',
        ...(options.cwd ? { cwd: options.cwd } : {}),
      });
    }
    case 'sse': {
      if (!def.url) {
        throw new Error(`MCP "${def.id}": sse transport requires a url`);
      }
      return new SSEClientTransport(new URL(def.url), requestOptions(def.headers));
    }
    case 'http-streamable': {
      if (!def.url) {
        throw new Error(`MCP "${def.id}": http-streamable transport requires a url`);
      }
      return new StreamableHTTPClientTransport(new URL(def.url), requestOptions(def.headers));
    }
    default: {
      const _exhaustive: never = def.transport;
      throw new Error(`Unsupported transport: ${String(_exhaustive)}`);
    }
  }
}

function requestOptions(headers: Record<string, string> | undefined):
  | { requestInit: RequestInit }
  | undefined {
  if (!headers || Object.keys(headers).length === 0) return undefined;
  return { requestInit: { headers } };
}
