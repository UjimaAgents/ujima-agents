import type { ConnectorAuth } from '@ujima/mcp-client';
import type { MCPDef, McpServer, McpToolDescriptor } from '@ujima/shared';

export interface McpRuntimeConnection {
  listTools(): Promise<
    {
      name: string;
      description?: string;
      inputSchema?: unknown;
      // Mirrors the MCP spec's `annotations.destructiveHint`. Passed
      // through so the classifier can honour the server's own intent.
      destructive?: boolean;
    }[]
  >;
  callTool(
    ctx: { agentId: string; taskId?: string; sessionId?: string },
    toolName: string,
    args: unknown,
  ): Promise<{ content: unknown; isError?: boolean }>;
}

export interface McpRuntimePool {
  get(
    def: MCPDef,
    opts?: { agentId?: string; scopePaths?: string[]; cwd?: string; auth?: ConnectorAuth },
  ): Promise<McpRuntimeConnection>;
  /** Stops the server of a connector that was deleted or turned off, after its last call. */
  closeOne?(mcpId: string): void;
}

export function toToolDescriptor(
  tool: Awaited<ReturnType<McpRuntimeConnection['listTools']>>[number],
): McpToolDescriptor {
  return {
    name: tool.name,
    description: tool.description ?? '',
    inputSchema:
      tool.inputSchema && typeof tool.inputSchema === 'object' && !Array.isArray(tool.inputSchema)
        ? (tool.inputSchema as Record<string, unknown>)
        : undefined,
    // Kept so that classifyTool honours the server's own intent before its verb heuristics.
    ...(typeof tool.destructive === 'boolean' ? { destructive: tool.destructive } : {}),
  };
}

export interface McpSecretReader {
  readSecret(keyRef: string): string | null;
}

export function mcpPermissionToolName(serverId: string, toolName: string): string {
  return `mcp:${encodeURIComponent(serverId)}:${encodeURIComponent(toolName)}`;
}

type McpRuntimeServer = Pick<
  McpServer,
  | 'id'
  | 'name'
  | 'description'
  | 'category'
  | 'transport'
  | 'command'
  | 'args'
  | 'envKeyRef'
  | 'url'
  | 'headersKeyRef'
  | 'isolation'
>;

export function materializeMcpDef(repo: McpSecretReader, server: McpRuntimeServer): MCPDef {
  const env = readSecretMap(repo, server.envKeyRef);
  const headers = readSecretMap(repo, server.headersKeyRef);
  return {
    id: server.id,
    name: server.name,
    version: '0.0.0',
    description: server.description,
    category: server.category,
    transport: server.transport,
    command: server.command,
    args: server.args,
    env,
    ...(Object.keys(headers).length > 0 ? { headers } : {}),
    url: server.url,
    isolation: server.isolation,
  };
}

export function readSecretMap(
  repo: McpSecretReader,
  keyRef: string | undefined,
): Record<string, string> {
  if (!keyRef) return {};
  const raw = repo.readSecret(keyRef);
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    return Object.fromEntries(
      Object.entries(parsed).filter(
        (entry): entry is [string, string] =>
          typeof entry[0] === 'string' && typeof entry[1] === 'string',
      ),
    );
  } catch {
    return {};
  }
}
