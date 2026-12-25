import { stepCountIs, tool, type LanguageModel, type ModelMessage, type ToolSet } from 'ai';
import { classifyTool, type McpToolDescriptor } from '@ujima/shared';
import { toModelToolErrorOutput, toModelToolOutput } from './tool-loop-result.js';
import type { SpiritMcpResolution } from './spirit-types.js';
import { mcpPermissionToolName } from './mcp-runtime.js';
import {
  buildMcpNamespace,
  mcpToolInputSchema,
  sanitizeMcpToolName,
  uniqueMcpToolId,
  type McpServerSummary,
} from './spirit-mcp-helpers.js';
import {
  SocketEventNames,
  type Message,
  type ReasoningEffort,
  type RunState,
  type SpiritRole,
  type WakeReason,
} from '@ujima/shared';
import { type AgentTeamHandle, buildAgentSystemPrompt } from '@ujima/framework';
import { resolveVisiblePromptChannels } from '../utils/visible-prompt-channels.js';
import { runAgentWithRetry, stepTerminatesRun } from './agent-loop.js';
import { requireTeam } from '../utils/require-team.js';
import { applyDashboardTeamOverrides } from './dashboard-team-overrides.js';
import {
  listEffectiveAgentToolIds,
} from '../tools/index.js';
import type { ApiRepository } from './repository-reader.js';
import { takeInterruptMessages } from '../utils/interrupt-loader.js';
import { buildAgentMessage } from './message-factory.js';
import { SpiritServiceBase } from './spirit-service-base.js';
import type { AgentLoopLogger } from '../debug/agent-loop-logger.js';
import { buildRunContext } from './agent-run-context.js';
import { ToolPaletteBuilder } from './tool-palette-builder.js';
import { AgentTurn, type RunReply, type RunReplyInput } from './agent-turn.js';

export class SpiritServiceAgentRun extends SpiritServiceBase {
  private _paletteBuilder: ToolPaletteBuilder | undefined;
  protected readonly agentTurn: AgentTurn;

  constructor(...args: ConstructorParameters<typeof SpiritServiceBase>) {
    super(...args);
    this.agentTurn = new AgentTurn({
      repo: this.repo,
      realtime: this.realtime,
      conversations: this.conversations,
      resolveDirectRunContext: (organizationId, agentId) => ({
        team: requireTeam(this.teamStore, organizationId),
        member: this.repo.getMember(organizationId, agentId),
      }),
      applyDashboardTeamOverrides: (organizationId) =>
        applyDashboardTeamOverrides(this.repo, organizationId, this.teamStore),
      generateRunReply: (input) => this.generateRunReply(input),
      detectRunPauseForHuman: this.detectRunPauseForHuman.bind(this),
      emitRunChunk: this.emitRunChunk.bind(this),
      emitRunTokens: this.emitRunTokens.bind(this),
      runKey: this.runKey.bind(this),
      registerAbortController: (key, controller) => this.runAbortControllers.set(key, controller),
      unregisterAbortController: (key) => this.runAbortControllers.delete(key),
      saveRunAndEmit: this.saveRunAndEmit.bind(this),
      consumeDeferredApprovalResume: this.consumeDeferredApprovalResume.bind(this),
      replayApprovedToolsForRun: this.replayApprovedToolsForRun.bind(this),
      resolveTerminatingTool: this.resolveTerminatingTool.bind(this),
      completeRun: this.completeRun.bind(this),
      completeSilentRun: this.completeSilentRun.bind(this),
      persistSilentTrace: this.persistSilentTrace.bind(this),
      waitForApproval: this.waitForApproval.bind(this),
      waitForInput: this.waitForInput.bind(this),
      failRun: this.failRun.bind(this),
      resolveSystemPromptSuffix: this.resolveSystemPromptSuffix.bind(this),
    });
  }

  private get paletteBuilder(): ToolPaletteBuilder {
    if (!this._paletteBuilder) {
      this._paletteBuilder = new ToolPaletteBuilder({
        repo: this.repo,
        tools: this.tools,
        mcpPool: this.mcpPool,
        attachmentApprovalRequester: this.attachmentApprovalRequester,
        attachmentCapture: this.attachmentCapture,
        buildMcpToolDefinitions: (ctx) => this.buildMcpToolDefinitions(ctx),
      });
    }
    return this._paletteBuilder;
  }

  protected resolveMemberAgentRole(
    organizationId: string,
    memberId: string,
  ): { team: AgentTeamHandle; organization: NonNullable<ReturnType<ApiRepository['getOrganization']>>; member: NonNullable<ReturnType<ApiRepository['getMember']>>; agent: NonNullable<ReturnType<AgentTeamHandle['getAgent']>>; role: NonNullable<ReturnType<AgentTeamHandle['getRole']>> } {
    const team = requireTeam(this.teamStore, organizationId);
    const organization = this.repo.getOrganization(organizationId);
    if (!organization) throw new Error(`Organization not found: ${organizationId}`);
    const member = this.repo.getMember(organizationId, memberId);
    if (!member) throw new Error(`Member not found: ${memberId}`);
    const agent = team.getAgent(member.id) ?? team.getAgent(member.name);
    if (!agent) throw new Error(`Agent not found: ${member.id}`);
    const role = team.getRole(agent.roleName);
    if (!role) throw new Error(`Role not found: ${agent.roleName}`);
    return { team, organization, member, agent, role };
  }

  protected completeRun(
    run: RunState,
    summary: string,
    terminatingTool: string | null = null,
  ): RunState {
    const completed = this.saveRunAndEmit(SocketEventNames.runCompleted, {
      ...run,
      status: 'completed',
      step: 'completed',
      summary,
      terminatingTool,
      endedAt: new Date().toISOString(),
    });
    this.invokeRunTerminalHook(completed);
    return completed;
  }

  protected completeSilentRun(
    run: RunState,
    summary: string,
    terminatingTool: string,
    wakeReason: WakeReason | null,
  ): RunState {
    this.realtime.emit(
      SocketEventNames.runSilentCompletion,
      {
        organizationId: run.organizationId,
        runId: run.id,
        memberId: run.agentId,
        wakeReason: wakeReason ?? undefined,
        occurredAt: new Date().toISOString(),
      },
    );
    return this.completeRun(run, summary, terminatingTool);
  }

  protected persistSilentTrace(run: RunState, reasoningContent?: string): void {
    if (!reasoningContent) return;
    this.publishWithoutWake(run, { content: '', reasoningContent, metadata: { runId: run.id, traceOnly: true } });
  }

  private publishWithoutWake(
    run: Pick<RunState, 'organizationId' | 'threadId' | 'agentId'>,
    draft: Pick<Message, 'content' | 'reasoningContent' | 'metadata'>,
  ): void {
    if (!run.threadId) return;
    const channelId = this.repo.getThread(run.organizationId, run.threadId)?.channelId;
    const message = buildAgentMessage({
      organizationId: run.organizationId,
      threadId: run.threadId,
      channelId,
      senderId: run.agentId,
      ...draft,
    });
    if (this.conversations) {
      this.conversations.publishMessage(message, [], undefined, {
        wakePolicy: 'never',
        skipMentionResolution: true,
      });
    } else {
      this.repo.saveMessage(message);
    }
  }

  protected waitForApproval(run: RunState, summary: string): RunState {
    const waiting = this.saveRunAndEmit(SocketEventNames.runUpdated, {
      ...run,
      status: 'waiting_for_approval',
      step: 'waiting_for_approval',
      summary,
    });
    this.invokeRunTerminalHook(waiting);
    return waiting;
  }

  protected waitForInput(run: RunState, summary: string): RunState {
    const waiting = this.saveRunAndEmit(SocketEventNames.runUpdated, {
      ...run,
      status: 'waiting_for_input',
      step: 'waiting_for_input',
      summary,
    });
    this.invokeRunTerminalHook(waiting);
    return waiting;
  }

  protected failRun(run: RunState, summary: string, errorCode?: string): RunState {
    const failed = this.saveRunAndEmit(SocketEventNames.runCompleted, {
      ...run,
      status: 'failed',
      step: 'failed',
      summary,
      ...(errorCode ? { errorCode } : {}),
      endedAt: new Date().toISOString(),
    });
    this.invokeRunTerminalHook(failed);
    return failed;
  }

  private async executeAgentLoop(params: {
    model: LanguageModel;
    systemPrompt: string;
    messages: ModelMessage[];
    toolDefs: ToolSet;
    attachedMcpServers: McpServerSummary[];
    input: RunReplyInput;
    promptMessageIds: ReadonlySet<string>;
    /** Builds the messages again from the stored conversation and run steps. */
    rebuildMessages: () => Promise<ModelMessage[]>;
    debugLogger: AgentLoopLogger;
  }): Promise<RunReply> {
    const { debugLogger } = params;
    const { organizationId, agentId, threadId, runId, abortSignal, onChunk, onStepFinish } = params.input;

    const result = await runAgentWithRetry({
      model: params.model,
      system: params.systemPrompt,
      messages: params.messages,
      tools: params.toolDefs,
      attachedMcpServers: params.attachedMcpServers,
      stopWhen: stepCountIs(this.maxIterationsPerRun),
      maxOutputTokens: this.maxOutputTokens,
      temperature: this.temperature,
      providerOptions: {
        openai: {
          conversationKey: `${organizationId}:${threadId}:${runId}`,
        },
      },
      toolChoice: 'auto',
      abortSignal,
      detectExternalPause: () => this.detectRunPauseForHuman(organizationId, runId),
      onChunk: (chunk) => {
        debugLogger.handleChunk(chunk);
        onChunk(chunk);
      },
      onStepFinish: async (step, currentSteps) => {
        await debugLogger.handleStepFinish(step);
        await onStepFinish(step, currentSteps);
      },
      loadInterruptMessages: () =>
        takeInterruptMessages({
          repo: this.repo,
          organizationId,
          threadId,
          agentId,
          promptMessageIds: params.promptMessageIds,
        }),
      logLabel: 'spirit-agent-run',
      memberLabel: agentId,
    }, {
      onContextLengthExceeded: async () => {
        const compacted = await this.conversations
          ?.archiveConversation({ organizationId, threadId, memberId: agentId, mode: 'summarize' })
          .catch((error: unknown) => {
            console.error('[agent-loop] could not summarize the conversation', error);
            return null;
          });
        return compacted?.summaryMessage ? params.rebuildMessages() : null;
      },
    });

    const { steps, usage } = result;
    // The SDK reports "tool-calls" when it stopped between a tool result and the next step.
    if (
      steps.length >= this.maxIterationsPerRun &&
      result.finishReason === 'tool-calls' &&
      !steps.some(stepTerminatesRun) &&
      !abortSignal.aborted
    ) {
      this.publishWithoutWake(
        { organizationId, threadId, agentId },
        {
          content: `I stopped after ${steps.length} steps, before I finished. Ask me to continue and I will go on from here.`,
          metadata: { runId },
        },
      );
      throw new Error(`Stopped at the limit of ${steps.length} steps before the work was finished.`);
    }

    debugLogger.setTokenUsage({
      inputTokens: usage?.inputTokens,
      outputTokens: usage?.outputTokens,
      totalTokens: usage?.totalTokens,
    });
    debugLogger.flush().catch(() => undefined);

    return result;
  }

  async generateRunReply(input: RunReplyInput): Promise<RunReply> {
    const { team, organization, member, agent, role } = this.resolveMemberAgentRole(input.organizationId, input.agentId);

    const runRow = this.repo.getRun?.(input.organizationId, input.runId);
    const sourceMessageId = (runRow?.sourceMessageId ?? undefined) as string | undefined;
    const sourceMessage = sourceMessageId ? this.repo.getMessage(input.organizationId, sourceMessageId) : null;
    const reasoningEffort = sourceMessage?.metadata?.reasoningEffort as ReasoningEffort | undefined;

    const model = await this.modelResolver({
      organizationId: input.organizationId,
      memberId: input.agentId,
      role: 'worker',
      reasoningEffort,
    });

    const wakeReason = (runRow?.wakeReason ?? null) as WakeReason | null;
    const { toolDefs, attachedMcpServers, availableConnectors } = await this.paletteBuilder.buildWakeToolPalette({
      organizationId: input.organizationId,
      memberId: input.agentId,
      runId: input.runId,
      threadId: input.threadId,
      sourceMessage,
      wakeReason,
      roleToolIds: [
        ...new Set([...listEffectiveAgentToolIds(role.tools), ...(input.additionalToolIds ?? [])]),
      ],
      team,
    });

    const availableToolIds = Object.keys(toolDefs);
    const availableSkills = this.repo.listOrganizationSkillInstalls?.(input.organizationId) ?? [];
    const baseSystemPrompt = buildAgentSystemPrompt(
      team.workspace.root,
      organization.name,
      member.id,
      member.name,
      input.threadId,
      agent,
      role,
      this.repo.listMembers(input.organizationId).filter((m) => m.id !== member.id),
      team.agents,
      resolveVisiblePromptChannels(team.channels, this.repo, input.organizationId),
      organization.organizationChart,
      availableSkills,
      availableToolIds,
      attachedMcpServers.map((s) => ({ name: s.serverName, toolNames: s.toolNames })),
      availableConnectors,
      model,
    );

    const cultureChannelId = input.threadId
      ? this.repo.getThread(input.organizationId, input.threadId)?.channelId
      : undefined;
    const promptMessageIds = new Set<string>();
    const buildContext = () => {
      const threadMessages = this.repo.listUncompactedMessages(input.organizationId, { threadId: input.threadId });
      for (const message of threadMessages) promptMessageIds.add(message.id);
      return buildRunContext({
        organizationId: input.organizationId,
        agentId: input.agentId,
        threadId: input.threadId,
        channelId: cultureChannelId,
        runId: input.runId,
        model,
        team,
        repo: this.repo,
        baseSystemPrompt,
        sourceMessage,
        wakeReason,
        systemPromptSuffix: input.systemPromptSuffix,
        toolDefs,
        mcpServers: attachedMcpServers,
        threadMessages,
      });
    };
    const runCtx = await buildContext();

    return this.executeAgentLoop({
      model,
      systemPrompt: runCtx.system,
      messages: runCtx.messages,
      toolDefs,
      attachedMcpServers,
      input,
      promptMessageIds,
      rebuildMessages: async () => (await buildContext()).messages,
      debugLogger: runCtx.debugLogger,
    });
  }

  async buildMcpToolDefinitions(ctx: {
    organizationId: string;
    memberId: string;
    runId: string;
    threadId: string;
    role: SpiritRole;
  }): Promise<{ toolSet: ToolSet; servers: McpServerSummary[] }> {
    if (!this.mcpPool || !this.mcpResolver) return { toolSet: {} as ToolSet, servers: [] };
    let resolutions: SpiritMcpResolution[];
    try {
      resolutions = await this.mcpResolver({
        organizationId: ctx.organizationId,
        memberId: ctx.memberId,
        role: ctx.role,
      });
    } catch {
      return { toolSet: {} as ToolSet, servers: [] };
    }
    if (resolutions.length === 0) return { toolSet: {} as ToolSet, servers: [] };

    type ToolEntry = readonly [
      string,
      {
        toolName: string;
        description: string;
        serverId: string;
        serverName: string;
        inputSchema?: Record<string, unknown>;
      },
    ];
    const entries: ToolEntry[] = [];
    const servers: McpServerSummary[] = [];
    const usedToolIds = new Set<string>();
    const pool = this.mcpPool;
    for (const resolution of resolutions) {
      // Two separate try blocks: the listTools fallback must NOT mask
      // failures from the post-fetch seed writes. Pre-fix a single
      // try/catch wrapped both, so a transient DB lock on the cache
      // write would land in the catch and overwrite the freshly
      // fetched live tools with stale cache data (or an empty list)
      // — the agent silently lost its MCP tools even though the
      // server had responded successfully.
      let toolList: McpToolDescriptor[] = [];
      try {
        const connection = await pool.get(resolution.def, { agentId: ctx.memberId });
        const liveTools = await connection.listTools();
        toolList = liveTools.map((t) => {
          const declared = typeof (t as { destructive?: boolean }).destructive === 'boolean'
            ? (t as { destructive?: boolean }).destructive
            : undefined;
          return {
            name: t.name,
            description: t.description ?? '',
            inputSchema:
              t.inputSchema && typeof t.inputSchema === 'object' && !Array.isArray(t.inputSchema)
                ? (t.inputSchema as Record<string, unknown>)
                : undefined,
            ...(declared !== undefined ? { destructive: declared } : {}),
          };
        });
      } catch {
        toolList = this.repo.getMcpToolCache(ctx.organizationId, resolution.serverId)?.tools ?? [];
      }

      // Post-fetch seeds: refresh the tool cache AND insert inferred
      // classifications. The cache write makes a runtime spawn the
      // equivalent of an MCP Test for governance-UI visibility — the
      // Tools tab and `requireTool` both read from mcp_tool_cache, so
      // without this write a brand-new server's tools couldn't be
      // governed from the UI until the operator manually ran Test.
      // The classifications seed uses INSERT OR IGNORE so manual
      // overrides survive; the cache write uses UPSERT and is safe to
      // repeat concurrently.
      //
      // Failures here are non-fatal — they don't justify throwing
      // away the toolList we just fetched. Log and move on so the
      // agent keeps its palette and a transient lock doesn't strand
      // it from its MCP.
      if (toolList.length > 0) {
        try {
          this.repo.saveMcpToolCache({
            mcpServerId: resolution.serverId,
            organizationId: ctx.organizationId,
            tools: toolList,
            fetchedAt: new Date().toISOString(),
          });
        } catch (err) {
          console.warn(
            `[spirit-agent-run] failed to write mcp_tool_cache for server="${resolution.serverId}":`,
            err,
          );
        }
        try {
          const seedEntries = toolList.map((d) => {
            const inf = classifyTool({
              name: d.name,
              description: d.description,
              category: resolution.def.category,
              declaredDestructive: d.destructive,
            });
            return {
              toolName: d.name,
              risk: inf.risk,
              needsReview: inf.needsReview,
              reason: inf.reason,
            };
          });
          this.repo.seedInferredClassifications(
            ctx.organizationId,
            resolution.serverId,
            seedEntries,
          );
        } catch (err) {
          console.warn(
            `[spirit-agent-run] failed to seed mcp_tool_classifications for server="${resolution.serverId}":`,
            err,
          );
        }
      }

      // Per-tool grant filter. When the agent has at least one row in
      // agent_tool_attachments for this server *that applies to the
      // current spirit role*, narrow the palette to those tools.
      // Zero matching rows = "all tools" mode (back-compat).
      //
      // Role filter is load-bearing: a worker-only grant must not flip
      // the palette into allowlist mode for supervisor runs, and vice
      // versa. Pre-fix the scope column was stored but the filter
      // ignored it, so a worker grant could erase the supervisor's
      // tools or expose them to the wrong role entirely.
      const grants = this.repo.listAgentToolAttachments(
        ctx.organizationId,
        ctx.memberId,
        resolution.serverId,
      );
      const applicableGrants = grants.filter(
        (g) => g.scope === ctx.role || g.scope === 'both',
      );
      if (applicableGrants.length > 0) {
        const allowedNames = new Set(applicableGrants.map((g) => g.toolName));
        toolList = toolList.filter((t) => allowedNames.has(t.name));
      }

      const nsSlug = buildMcpNamespace(resolution.serverName, resolution.serverId);
      if (toolList.length > 0) {
        servers.push({
          serverName: resolution.serverName,
          serverId: resolution.serverId,
          toolNames: toolList.map((t) => t.name),
        });
      }
      for (const t of toolList) {
        const baseToolId = `mcp__${nsSlug}__${sanitizeMcpToolName(t.name)}`;
        const aiToolId = uniqueMcpToolId(baseToolId, resolution.serverId, t.name, usedToolIds);
        entries.push([
          aiToolId,
          {
            toolName: t.name,
            description: t.description || `${resolution.serverName}.${t.name}`,
            serverId: resolution.serverId,
            serverName: resolution.serverName,
            inputSchema:
              t.inputSchema && typeof t.inputSchema === 'object' && !Array.isArray(t.inputSchema)
                ? (t.inputSchema as Record<string, unknown>)
                : undefined,
          },
        ]);
      }
    }
    const toolSet = Object.fromEntries(
      entries.map(([aiToolId, entry]) => [
        aiToolId,
        tool({
          description: entry.description,
          inputSchema: mcpToolInputSchema(entry.inputSchema),
          execute: async (rawArgs, { toolCallId }) => {
            const args = (rawArgs ?? {}) as Record<string, unknown>;
            const invokeMeta: Parameters<typeof this.tools.invoke>[0] = {
              organizationId: ctx.organizationId,
              runId: ctx.runId,
              memberId: ctx.memberId,
              threadId: ctx.threadId,
              toolCallId,
              toolId: 'mcp',
              action: 'mcp',
              resourceType: 'mcp',
              resourcePath: `${entry.serverId}:${entry.toolName}`,
              permissionMcpId: entry.serverId,
              // Synthetic id namespaces MCP tools away from built-in tool ids
              // (e.g. `self.note`) for the legacy allowed_tools match path.
              // Governance reads the raw name from input.toolName below.
              permissionToolName: mcpPermissionToolName(entry.serverId, entry.toolName),
              input: {
                mcpServerId: entry.serverId,
                mcpServerName: entry.serverName,
                toolName: entry.toolName,
                args,
              },
            };

            try {
              const result = await this.tools.invoke(invokeMeta);
              return toModelToolOutput(result);
            } catch (error) {
              return toModelToolErrorOutput(error);
            }
          },
        }),
      ]),
    ) as ToolSet;
    return { toolSet, servers };
  }
}
