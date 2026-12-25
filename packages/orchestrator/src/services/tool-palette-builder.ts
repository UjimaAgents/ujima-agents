import { type ToolSet } from 'ai';
import type { AgentTeamHandle } from '@ujima/framework';
import { buildToolDefinitions } from '../utils/to-model-messages.js';
import {
  ALWAYS_AVAILABLE_AGENT_TOOLS,
  filterDeprecatedToolIds,
} from '../tools/index.js';
import { isDelegateMessage } from './run-reply-guard.js';
import {
  filterDelegateTurnToolSet,
  getDelegateKind,
} from '../utils/delegate-turn.js';
import { buildMcpToolDefinitionsV2, type ConnectorSpawnV2Ctx } from './connector-spawn-v2.js';
import type { ApiRepository } from './repository-reader.js';
import type { McpServerSummary } from './spirit-mcp-helpers.js';
import type { SpiritMcpPool } from './spirit-types.js';
import type { ToolService } from './tool-service.js';

export interface ToolPaletteBuilderDeps {
  repo: ApiRepository;
  tools: ToolService;
  mcpPool?: SpiritMcpPool | null;
  attachmentApprovalRequester?: unknown;
  attachmentCapture?: unknown;
}

/** Builds the tools of an agent run: built-in tools and connector tools, with fewer in a delegate's turn. */
export class ToolPaletteBuilder {
  constructor(private readonly deps: ToolPaletteBuilderDeps) {}

  async buildWakeToolPalette(params: {
    organizationId: string;
    memberId: string;
    runId: string;
    threadId: string;
    sourceMessage: Parameters<typeof isDelegateMessage>[0] | null;
    roleToolIds: readonly string[];
    team: AgentTeamHandle;
  }): Promise<{
    toolDefs: ToolSet;
    attachedMcpServers: McpServerSummary[];
    availableConnectors: string | undefined;
  }> {
    const isDelegate = isDelegateMessage(params.sourceMessage);
    const builtInToolDefs = buildToolDefinitions(
      filterDeprecatedToolIds([...new Set([...params.roleToolIds, ...ALWAYS_AVAILABLE_AGENT_TOOLS])]),
      params.team,
      this.deps.tools,
      {
        organizationId: params.organizationId,
        runId: params.runId,
        memberId: params.memberId,
        threadId: params.threadId,
        repo: this.deps.repo,
      },
    ) as ToolSet;

    const mcpRes = await this.buildMcpToolDefinitions({
      organizationId: params.organizationId,
      memberId: params.memberId,
      runId: params.runId,
      threadId: params.threadId,
      role: 'worker',
    });

    const toolDefs: ToolSet = isDelegate
      ? filterDelegateTurnToolSet({ ...builtInToolDefs, ...mcpRes.toolSet }, getDelegateKind(params.sourceMessage))
      : { ...builtInToolDefs, ...mcpRes.toolSet };

    return { toolDefs, attachedMcpServers: mcpRes.servers, availableConnectors: mcpRes.catalogText };
  }

  private async buildMcpToolDefinitions(ctx: ConnectorSpawnV2Ctx): Promise<{
    toolSet: ToolSet;
    servers: McpServerSummary[];
    catalogText?: string;
  }> {
    if (!this.deps.mcpPool) return { toolSet: {}, servers: [] };
    const v2 = await buildMcpToolDefinitionsV2(
      {
        mcpPool: this.deps.mcpPool,
        repo: this.deps.repo,
        tools: this.deps.tools,
        approvals: this.deps.attachmentApprovalRequester
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          ? { requestAttachmentApproval: this.deps.attachmentApprovalRequester as any }
          : undefined,
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        attachmentCapture: this.deps.attachmentCapture as any ?? undefined,
      },
      ctx,
    );
    return {
      toolSet: v2.toolSet,
      servers: v2.servers,
      catalogText: v2.catalogText.length > 0 ? v2.catalogText : undefined,
    };
  }
}
