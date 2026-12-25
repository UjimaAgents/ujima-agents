import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import {
  ChannelPassReasonSchema,
  getDirectMessageThreadId,
  normalizeDmChannelRef,
  resolveDmPeerMemberId,
} from '@ujima/shared';
import type { AgentTeamHandle } from '@ujima/framework';
import type { ApiRepository } from '../services/repository-reader.js';
import { verifyChannelPass } from '../utils/decision-verifier.js';
import type { OrchestratorTool, ToolExecutionContext } from './types.js';
import {
  resolveAttachmentRefs,
  type AttachmentRefInput,
  type ResolvedAttachmentMaterialization,
} from '../services/agent-attachment-resolver.js';
import { createConnectorAuditWriter } from '../services/connector-audit.js';

/**
 * Two-level fallback for the absolute on-disk path of an
 * agent_attachment. storage_path is canonical
 * `agent-generated/<org>/<run>/<id>.<ext>`:
 *   - `attachmentStoreRoot` joins against the full storage_path.
 *   - `agentAttachmentRoot` already includes `agent-generated/`,
 *     so we strip that prefix before joining.
 * Returns null only when neither root is wired (best-effort —
 * the DB row delete still runs in that case).
 */
function resolveAgentAttachmentAbsolutePath(
  ctx: ToolExecutionContext,
  storagePath: string | undefined,
): string | null {
  if (!storagePath) return null;
  if (ctx.attachmentStoreRoot) {
    return join(ctx.attachmentStoreRoot, storagePath);
  }
  if (ctx.agentAttachmentRoot) {
    const stripped = storagePath.startsWith('agent-generated/')
      ? storagePath.slice('agent-generated/'.length)
      : storagePath;
    return join(ctx.agentAttachmentRoot, stripped);
  }
  return null;
}

const AttachmentRefSchema = z.object({
  refType: z
    .enum(['tool_call', 'base64', 'workspace_path', 'workspace_glob'])
    .describe(
      'Where the attachment bytes come from. Use "tool_call" with the ' +
        '`ref` returned by a previous MCP tool result — this is the right ' +
        'choice for Playwright screenshots and most generated images. ' +
        'Use "workspace_path" for a single file already in the workspace, ' +
        '"workspace_glob" for a pattern (max 10 files), and "base64" only ' +
        'for tiny programmatic blobs (1MB cap).',
    ),
  value: z
    .string()
    .min(1)
    .describe(
      'For refType=tool_call: the `ref` string from a tool result ' +
        '`attachment_refs` array, e.g. `tc_<toolCallId>:0`. ' +
        'For workspace_path: a path relative to the workspace root ' +
        '(`screenshots/login.png`, NO `..` segments, NO absolute paths). ' +
        'For workspace_glob: a glob pattern (`screenshots/*.png`). ' +
        'For base64: the raw bytes as a base64 string.',
    ),
  filename: z.string().min(1).optional(),
  mimeType: z.string().min(1).optional(),
});
const ChannelAttachmentsSchema = z
  .array(AttachmentRefSchema)
  .max(10)
  .optional()
  .describe(
    'Optional files to attach to this message. When an MCP tool result ' +
      'contained `attachment_refs`, PREFER refType="tool_call" referencing ' +
      'those refs — that path avoids round-tripping bytes through your ' +
      'context. Max 10 attachments per message.',
  );

const ChannelReplySchema = z.object({
  message_id: z.string().min(1),
  body: z.string().min(1),
  mentions: z.array(z.string().min(1)).default([]),
  attachments: ChannelAttachmentsSchema,
});

const ChannelListSchema = z.object({
  scope: z.enum(['mine', 'all']).default('mine'),
});

const ChannelReadSchema = z.object({
  channel_id: z.string().min(1),
  since: z.string().optional(),
  query: z.string().optional(),
  cursor: z.string().optional(),
  limit: z.number().int().min(1).max(100).default(50),
});

const ChannelCloseReasonSchema = z.union([z.literal('ack'), ChannelPassReasonSchema]);
const ChannelCloseSchema = z
  .object({
    reason: ChannelCloseReasonSchema.describe(
      'ack = you were addressed but have no useful reply. Other reasons stand down silently and terminate the current session.',
    ),
    note: z.string().max(280).optional(),
    cited_message_ids: z
      .array(z.string().min(1))
      .max(5)
      .optional()
      .describe('Message ids from <thread-state> that justify already_handled or duplicate_reply.'),
    quoted_text: z.string().max(200).optional(),
  })
  .refine(
    (value) =>
      !(value.reason === 'already_handled' || value.reason === 'duplicate_reply') ||
      (typeof value.note === 'string' && value.note.trim().length > 0),
    {
      message:
        'channel.close reason "already_handled" or "duplicate_reply" requires a non-empty note',
      path: ['note'],
    },
  )
  .refine(
    (value) =>
      !(value.reason === 'already_handled' || value.reason === 'duplicate_reply') ||
      (Array.isArray(value.cited_message_ids) && value.cited_message_ids.length > 0),
    {
      message:
        'channel.close reason "already_handled" or "duplicate_reply" requires cited_message_ids referencing the message(s) that already covered this',
      path: ['cited_message_ids'],
    },
  );

type ChannelCloseReason = z.infer<typeof ChannelCloseReasonSchema>;

type CloseThreadContext = Pick<ToolExecutionContext, 'invocation' | 'repo' | 'conversations'>;

function closeThread(ctx: CloseThreadContext, input: {
  reason: ChannelCloseReason;
  note?: string;
  citedMessageIds?: string[];
  quotedText?: string;
}) {
  const { invocation, repo, conversations } = ctx;
  const run = repo.getRun(invocation.organizationId, invocation.runId);
  const threadId = invocation.threadId ?? run?.threadId;
  const channelId = threadId
    ? repo.getThread(invocation.organizationId, threadId)?.channelId
    : undefined;

  if (run?.sourceMessageId) {
    const source = repo.getMessage(invocation.organizationId, run.sourceMessageId);
    const addressed = (source?.mentions ?? []).includes(invocation.memberId);
    if (addressed && input.reason !== 'ack') {
      return {
        status: 'rejected' as const,
        error:
          'channel.close with a stand-down reason is not allowed when you were explicitly addressed. Use channel.reply for visible content, or channel.close reason "ack" when no visible reply helps.',
      };
    }
  }

  if (run) {
    repo.saveRun({
      ...run,
      terminatingTool: 'channel.close',
    });
  }

  if (input.reason === 'ack') {
    void conversations.emitAgentAck({
      organizationId: invocation.organizationId,
      memberId: invocation.memberId,
      runId: invocation.runId,
      channelId,
      threadId,
      note: input.note,
    });
    return { status: 'closed', reason: input.reason, note: input.note };
  }

  void conversations.emitAgentPassed({
    organizationId: invocation.organizationId,
    memberId: invocation.memberId,
    runId: invocation.runId,
    channelId,
    threadId,
    reason: input.reason,
    note: input.note,
  });

  if (threadId) {
    const agentMember = repo.getMember(invocation.organizationId, invocation.memberId);
    const verificationResult = verifyChannelPass(
      {
        organizationId: invocation.organizationId,
        agentId: invocation.memberId,
        agentName: agentMember?.name,
        threadId,
        reason: input.reason,
        citedMessageIds: input.citedMessageIds,
        quotedText: input.quotedText,
        sourceMessageId: run?.sourceMessageId ?? undefined,
      },
      repo,
    );
    void conversations.emitDecisionVerification({
      organizationId: invocation.organizationId,
      memberId: invocation.memberId,
      runId: invocation.runId,
      channelId,
      threadId,
      decision: 'channel.pass',
      claimedReason: input.reason,
      verified: verificationResult.verified,
      failureKinds: verificationResult.failureKinds,
    });
  }

  return { status: 'closed', reason: input.reason, note: input.note };
}

function resolveChannelId(
  team: AgentTeamHandle,
  repo: ApiRepository,
  organizationId: string,
  currentMemberId: string,
  channelRef: string,
): string {
  const normalized = channelRef.trim();
  const teamChannel = team.getChannel(normalized);
  if (teamChannel) return teamChannel.id;

  const direct = repo.getChannel(organizationId, normalized);
  if (direct) return direct.id;

  const byName = repo.listAllChannels(organizationId).find((channel) => channel.name === normalized);
  if (byName) return byName.id;

  const peerMemberId = lookupMemberId(repo, organizationId, normalized);
  if (peerMemberId) {
    return getDirectMessageThreadId(currentMemberId, peerMemberId);
  }

  return normalizeDmChannelRef(normalized, currentMemberId);
}

function lookupMemberId(
  repo: ApiRepository,
  organizationId: string,
  memberRef: string,
): string | undefined {
  const normalized = memberRef.trim();
  const direct = repo.getMember(organizationId, normalized);
  if (direct) return direct.id;
  return repo
    .listMembers(organizationId)
    .find((member) => member.name.toLowerCase() === normalized.toLowerCase())?.id;
}

/**
 * Resolve the agent-attachments param into materialised rows for
 * sendMessage. The failure shape is deliberately loud so the model
 * can tell the message wasn't posted and stop retrying the same
 * arguments.
 */
async function resolveAndPinAttachments(
  ctx: ToolExecutionContext,
  attachments: AttachmentRefInput[] | undefined,
  body: string,
): Promise<
  | { ok: true; attachmentIds: string[]; materializations: ResolvedAttachmentMaterialization[] }
  | {
      ok: false;
      status: string;
      message_sent: false;
      error: string;
      recovery: { instruction: string; body_you_tried_to_send: string };
    }
> {
  if (!attachments || attachments.length === 0) {
    return { ok: true, attachmentIds: [], materializations: [] };
  }
  if (!ctx.agentAttachmentRoot) {
    return {
      ok: false,
      status: 'attachments_unavailable',
      message_sent: false,
      error: 'agent-attachments subsystem is not wired in this runtime',
      recovery: {
        instruction:
          'MESSAGE NOT SENT. The agent-attachments subsystem is unavailable in this runtime. ' +
          'Retry channel.reply WITHOUT the `attachments` param ' +
          '— just the body — and tell the user the runtime cannot deliver file attachments.',
        body_you_tried_to_send: body,
      },
    };
  }
  const organization = ctx.repo.getOrganization(ctx.invocation.organizationId);
  const workspaceRoot =
    organization?.workspace?.root && typeof organization.workspace.root === 'string'
      ? organization.workspace.root
      : null;
  const audit = createConnectorAuditWriter({ repo: ctx.repo });
  const result = await resolveAttachmentRefs(
    {
      repo: ctx.repo,
      agentAttachmentRoot: ctx.agentAttachmentRoot,
      workspaceRoot,
      organizationId: ctx.invocation.organizationId,
      runId: ctx.invocation.runId,
      memberId: ctx.invocation.memberId,
      audit,
    },
    attachments,
  );
  if (!result.ok) {
    // Surface to the dev log so operators see the cap fire even if
    // they're not staring at the chat. Best-effort — log failures
    // never block the tool result.
    console.warn(
      `[channel-tool] attachments rejected for member=${ctx.invocation.memberId} run=${ctx.invocation.runId}: ${result.error}`,
    );
    return {
      ok: false,
      status: 'attachments_rejected',
      message_sent: false,
      error: result.error,
      recovery: {
        instruction:
          'MESSAGE NOT SENT. Your channel.reply call did NOT post to the channel because the attachments param failed validation. ' +
          'Do NOT retry with the same arguments — that will fail the same way. ' +
          'Recovery options: ' +
          '(1) narrow a workspace_glob to match fewer files (max 10), ' +
          '(2) replace the glob with several specific workspace_path refs, one per file, ' +
          '(3) drop the `attachments` param entirely and send the body as a text-only message, then mention the file delivery failure to the user. ' +
          'After choosing one of (1)-(3), issue a NEW channel.reply call.',
        body_you_tried_to_send: body,
      },
    };
  }
  return {
    ok: true,
    attachmentIds: result.materializations.map((m) => m.attachmentId),
    materializations: result.materializations,
  };
}

/**
 * After sendMessage / postToChannel / sendDirectMessage has returned
 * a message id, pin the agent_attachments rows to that id so the
 * LRU cleanup job leaves them alone. Best-effort: a pin failure
 * doesn't undo the message — the row just becomes eligible for
 * cleanup if unpinned, which costs a re-attach the next time. Logs
 * a warning.
 */
function pinResolvedAttachments(
  ctx: ToolExecutionContext,
  materializations: ResolvedAttachmentMaterialization[],
  messageId: string,
): void {
  for (const m of materializations) {
    try {
      ctx.repo.pinAgentAttachmentToMessage(
        ctx.invocation.organizationId,
        m.agentAttachmentId,
        messageId,
      );
    } catch (err) {
      console.warn(
        '[channel-tool] failed to pin agent_attachment',
        m.agentAttachmentId,
        err,
      );
    }
  }
}

/**
 * Roll back resolved attachments when the message publish step
 * throws. Only deletes the captured agent_attachments row + file
 * for materializations the resolver OWNS (base64 / workspace_path
 * / workspace_glob). For borrowed tool_call refs, the source row
 * + file belong to the capture pass that produced them — deleting
 * those would destroy the original artifact and break any retry
 * path. The user-attachment row is always our own to delete.
 */
function rollbackResolvedAttachments(
  ctx: ToolExecutionContext,
  materializations: ResolvedAttachmentMaterialization[],
): void {
  const orgId = ctx.invocation.organizationId;
  for (const m of materializations) {
    if (m.ownsAgentAttachmentRow) {
      // Look up the row first so we can resolve the on-disk path
      // before the row is gone. The row delete must always run
      // (DB rows count against quota even when the file is already
      // unlinked); the file unlink is best-effort with two path
      // fallbacks for the case where the store root isn't wired.
      const row = ctx.repo.getAgentAttachment(orgId, m.agentAttachmentId);
      const absolutePath = resolveAgentAttachmentAbsolutePath(ctx, row?.storagePath);
      if (absolutePath) {
        try {
          rmSync(absolutePath, { force: true });
        } catch (err) {
          console.warn(
            '[channel-tool] rollback agent_attachment file unlink failed',
            absolutePath,
            err,
          );
        }
      } else if (row?.storagePath) {
        // Neither attachmentStoreRoot nor agentAttachmentRoot is
        // wired — we can't safely unlink. Log so the file leak is
        // visible; the DB row delete below still runs.
        console.warn(
          '[channel-tool] rollback skipping file unlink (no attachment root wired)',
          row.storagePath,
        );
      }
      try {
        ctx.repo.deleteAgentAttachment(orgId, m.agentAttachmentId);
      } catch (err) {
        console.warn(
          '[channel-tool] rollback agent_attachment row delete failed',
          m.agentAttachmentId,
          err,
        );
      }
    }
    try {
      ctx.repo.deleteAttachment(orgId, m.attachmentId);
    } catch (err) {
      console.warn(
        '[channel-tool] rollback attachments row delete failed',
        m.attachmentId,
        err,
      );
    }
  }
}

export const channelReplyTool: OrchestratorTool<typeof ChannelReplySchema> = {
  id: 'channel.reply',
  schema: ChannelReplySchema,
  toInvocation: (args) => ({
    action: 'message',
    resourceType: 'message',
    // Message ids are not filesystem paths — never pass them as
    // `resourcePath`, or `assertWorkspaceBoundary` will reject them.
    // Channel-scoped policy lives on the IAM matrix instead.
    //
    // `permissionMcpId: 'channels'` groups all channel.* tools under one
    // pseudo-MCP for the IAM matrix. `permissionToolName` is intentionally
    // NOT overridden: the permissions middleware checks `toolName` against
    // `allowed_tools`, which contains the full ids (`channel.reply`, …) — a
    // short name like `'reply'` would always be rejected before
    // checkToolPolicy runs.
    permissionMcpId: 'channels',
    input: args,
  }),
  execute: async (ctx) => {
    const { invocation, repo, conversations } = ctx;
    const body = String(invocation.input.body);
    const parent = repo.getMessage(
      invocation.organizationId,
      String(invocation.input.message_id),
    );
    const threadId = parent?.threadId ?? invocation.threadId;
    if (threadId) {
      const suppressed = conversations.tryMirrorSuppress?.({
        organizationId: invocation.organizationId,
        runId: invocation.runId,
        senderId: invocation.memberId,
        threadId,
        channelId: parent?.channelId ?? undefined,
        body,
      });
      if (suppressed) {
        return { status: 'mirror_suppressed', terminator: 'channel.ack' };
      }
    }
    const resolveResult = await resolveAndPinAttachments(
      ctx,
      invocation.input.attachments as AttachmentRefInput[] | undefined,
      body,
    );
    if (!resolveResult.ok) {
      return resolveResult;
    }
    let message;
    try {
      message = conversations.replyToMessage({
        organizationId: invocation.organizationId,
        senderId: invocation.memberId,
        messageId: String(invocation.input.message_id),
        body,
        mentions: Array.isArray(invocation.input.mentions)
          ? invocation.input.mentions.filter((value): value is string => typeof value === 'string')
          : [],
        attachmentIds: resolveResult.attachmentIds,
        metadata: { runId: invocation.runId },
      });
    } catch (err) {
      rollbackResolvedAttachments(ctx, resolveResult.materializations);
      throw err;
    }
    const messageId =
      message && typeof message === 'object' && 'id' in message
        ? String((message as { id: unknown }).id)
        : null;
    if (messageId) {
      pinResolvedAttachments(ctx, resolveResult.materializations, messageId);
    }
    return {
      status: 'sent',
      message_sent: true,
      message_id: messageId ?? null,
      thread_id: message.threadId,
    };
  },
};

export const channelListTool: OrchestratorTool<typeof ChannelListSchema> = {
  id: 'channel.list',
  schema: ChannelListSchema,
  toInvocation: (args) => ({
    // List is a read; tag the audit row accordingly.
    action: 'read',
    resourceType: 'message',
    // See channelReplyTool — keep permissionToolName as the full tool id.
    permissionMcpId: 'channels',
    input: args,
  }),
  execute: ({ invocation, conversations }) => {
    const channels = conversations.listVisibleChannels({
      organizationId: invocation.organizationId,
      memberId: invocation.memberId,
      scope: invocation.input.scope === 'all' ? 'all' : 'mine',
    });
    return channels.map((channel) => {
      if (channel.kind !== 'dm') {
        return channel;
      }
      return {
        ...channel,
        dm_thread_id: channel.id,
        dm_peer_member_id: resolveDmPeerMemberId(channel.id, invocation.memberId),
      };
    });
  },
};

export const channelReadTool: OrchestratorTool<typeof ChannelReadSchema> = {
  id: 'channel.read',
  schema: ChannelReadSchema,
  toInvocation: (args) => ({
    // Read is a read; tag the audit row accordingly. Channel ids are not
    // filesystem paths — see channelReplyTool. Same rationale for not
    // overriding permissionToolName.
    action: 'read',
    resourceType: 'message',
    permissionMcpId: 'channels',
    input: args,
  }),
  execute: ({ invocation, team, repo, conversations }) =>
    conversations.readChannel({
      organizationId: invocation.organizationId,
      memberId: invocation.memberId,
      channelId: resolveChannelId(
        team,
        repo,
        invocation.organizationId,
        invocation.memberId,
        String(invocation.input.channel_id),
      ),
      since: typeof invocation.input.since === 'string' ? invocation.input.since : undefined,
      query: typeof invocation.input.query === 'string' ? invocation.input.query : undefined,
      cursor: typeof invocation.input.cursor === 'string' ? invocation.input.cursor : undefined,
      limit:
        typeof invocation.input.limit === 'number' ? invocation.input.limit : undefined,
    }),
};

export const channelCloseTool: OrchestratorTool<typeof ChannelCloseSchema> = {
  id: 'channel.close',
  schema: ChannelCloseSchema,
  toInvocation: (args) => ({
    action: 'message',
    resourceType: 'message',
    permissionMcpId: 'channels',
    input: args,
  }),
  execute: ({ invocation, repo, conversations }) => {
    const parsed = ChannelCloseSchema.parse(invocation.input);
    return closeThread(
      { invocation, repo, conversations },
      {
        reason: parsed.reason,
        note: parsed.note?.trim() || undefined,
        citedMessageIds: parsed.cited_message_ids,
        quotedText: parsed.quoted_text,
      },
    );
  },
};

// -----------------------------------------------------------------------
// Channel member mode management
// -----------------------------------------------------------------------

const ChannelSetMemberModeSchema = z.object({
  channel_id: z.string().min(1),
  member_id: z.string().min(1),
  mode: z.enum(['active', 'passive', 'muted', 'temp_disable']),
});

export const channelSetMemberModeTool: OrchestratorTool<typeof ChannelSetMemberModeSchema> = {
  id: 'channel.set_member_mode',
  schema: ChannelSetMemberModeSchema,
  toInvocation: (args) => ({
    action: 'write',
    resourceType: 'message',
    permissionMcpId: 'channels',
    input: args,
  }),
  execute: ({ invocation, repo }) => {
    const channelId = String(invocation.input.channel_id);
    const memberId = String(invocation.input.member_id);
    const mode = String(invocation.input.mode) as 'active' | 'passive' | 'muted' | 'temp_disable';

    const channel = repo.getChannel(invocation.organizationId, channelId);
    if (!channel) {
      return { status: 'error', error: `Channel not found: ${channelId}` };
    }

    const member = repo.getMember(invocation.organizationId, memberId);
    if (!member) {
      return { status: 'error', error: `Member not found: ${memberId}` };
    }

    repo.setChannelMemberMode(invocation.organizationId, channelId, memberId, mode);

    return {
      status: 'ok',
      channelId,
      memberId,
      mode,
    };
  },
};
