import type { LanguageModel } from 'ai';
import type {
  ApprovalRequest,
  MCPDef,
  ReasoningEffort,
  SpiritRole,
  WakeReason,
} from '@ujima/shared';
import type { AttachmentCaptureClosure } from './agent-attachment-closure.js';
import type { ConversationService } from './conversation.js';
import type { McpRuntimePool } from './mcp-runtime.js';
import type { AttachmentApprovalRequest } from '../tools/discovery-tools.js';

export interface ModelResolverInput {
  organizationId: string;
  memberId: string;
  role: SpiritRole;
  reasoningEffort?: ReasoningEffort;
  /** Summaries and reviews: prefer a cheap model from the same provider. */
  background?: boolean;
}

export type ModelResolver = (input: ModelResolverInput) => LanguageModel | Promise<LanguageModel>;

export interface SpiritServiceOptions {
  maxIterationsPerRun?: number;
  maxOutputTokens?: number;
  temperature?: number;
  modelResolver?: ModelResolver;
  conversations?: ConversationService;
  mcpPool?: SpiritMcpPool;
  mcpResolver?: SpiritMcpResolver;
  /**
   * PR 11 — direct approval-request callback used by the V2 spawn's
   * discovery tools (`request_attachment`). Wired from the active
   * ApprovalService. Optional so tests + legacy callers don't need
   * to provide one; the discovery tools detect its absence and
   * disable `request_attachment` rather than throwing.
   */
  attachmentApprovalRequester?: (
    input: AttachmentApprovalRequest,
  ) => ApprovalRequest;
  /**
   * Agent-attachments capture hook. Runs after each successful
   * native MCP invoke; returns refs the V2 spawn injects into the
   * tool result. Absent → results pass through unchanged.
   */
  attachmentCapture?: AttachmentCaptureClosure;
}

export type SpiritMcpPool = McpRuntimePool;

export type SpiritMcpResolver = (input: {
  organizationId: string;
  memberId: string;
  role: SpiritRole;
}) => Promise<SpiritMcpResolution[]>;

export interface SpiritMcpResolution {
  def: MCPDef;
  serverId: string;
  serverName: string;
}

export interface CreateRunInput {
  organizationId: string;
  agentId: string;
  threadId: string;
  summary?: string;
  wakeReason?: WakeReason;
  sourceMessageId?: string;
  byMemberId?: string;
  /**
   * Pre-assigned run id. The workflow engine sets this so it can stamp the
   * node run's `child_run_id` before the (async) run starts. Defaults to a
   * fresh uuid.
   */
  runId?: string;
}
