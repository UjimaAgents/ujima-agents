import { childProcessEnv, type MCPDef } from '@ujima/shared';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { SSEClientTransport } from '@modelcontextprotocol/sdk/client/sse.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import { signedInFetch, type ConnectorAuth } from './oauth';

export interface BuildTransportOptions {
  /** Working directory for stdio child processes. */
  cwd?: string;
  /** The sign-in of a remote connector. */
  auth?: ConnectorAuth;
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
      return new SSEClientTransport(new URL(def.url), requestOptions(def, options.auth));
    }
    case 'http-streamable': {
      if (!def.url) {
        throw new Error(`MCP "${def.id}": http-streamable transport requires a url`);
      }
      return new StreamableHTTPClientTransport(new URL(def.url), requestOptions(def, options.auth));
    }
    default: {
      const _exhaustive: never = def.transport;
      throw new Error(`Unsupported transport: ${String(_exhaustive)}`);
    }
  }
}

function requestOptions({ url, headers }: MCPDef, auth: ConnectorAuth | undefined) {
  return {
    ...(headers && Object.keys(headers).length > 0 ? { requestInit: { headers } } : {}),
    ...(url && auth ? { fetch: signedInFetch(url, auth) } : {}),
  };
}
