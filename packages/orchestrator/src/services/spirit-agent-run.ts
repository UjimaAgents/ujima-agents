import { stepCountIs, type LanguageModel, type ModelMessage, type ToolSet } from 'ai';
import { isTransientProviderError, providerDisplayName, type CodexRequestScope } from '@ujima/llm';
import type { McpServerSummary } from './spirit-mcp-helpers.js';
import {
  SocketEventNames,
  type Message,
  type RunState,
  type WakeReason,
} from '@ujima/shared';
import { type AgentTeamHandle, buildAgentSystemPrompt } from '@ujima/framework';
import { resolveVisiblePromptChannels } from '../utils/visible-prompt-channels.js';
import { runAgentWithRetry, stepTerminatesRun } from './agent-loop.js';
import { requireTeam } from '../utils/require-team.js';
import { defaultResolveProviderName } from '../utils/to-model-messages.js';
import { applyDashboardTeamOverrides } from './dashboard-team-overrides.js';
import {
  listEffectiveAgentToolIds,
} from '../tools/index.js';
import { isComputerAvailable } from './computer.js';
import type { ApiRepository } from './repository-reader.js';
import { takeInterruptMessages } from '../utils/interrupt-loader.js';
import { pictureMessages } from '../utils/pictures.js';
import { buildAgentMessage, buildSystemMessage } from './message-factory.js';
import type { ModelResolverInput } from './spirit-types.js';
import { SpiritServiceBase } from './spirit-service-base.js';
import type { AgentLoopLogger } from '../debug/agent-loop-logger.js';
import { buildRunContext } from './agent-run-context.js';
import { hasTokenUsage, normalizeTokenUsage } from './token-usage.js';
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
    /** Returns the messages that arrived since the prompt was built or since the last call. */
    takeArrivedMessages: () => ModelMessage[];
    /** Builds the messages again from the stored conversation and run steps. */
    rebuildMessages: () => Promise<ModelMessage[]>;
    onFailedStep: (error: unknown) => Promise<LanguageModel | null>;
    debugLogger: AgentLoopLogger;
    maxSteps: number;
  }): Promise<RunReply> {
    const { debugLogger, maxSteps } = params;
    const { organizationId, agentId, threadId, runId, abortSignal, onChunk, onStepFinish } = params.input;

    let pictures: ModelMessage[] = [];

    const result = await runAgentWithRetry({
      model: params.model,
      system: params.systemPrompt,
      messages: params.messages,
      tools: params.toolDefs,
      attachedMcpServers: params.attachedMcpServers,
      stopWhen: stepCountIs(maxSteps),
      maxOutputTokens: this.maxOutputTokens,
      temperature: this.temperature,
      // Only the Codex model reads this, so no other provider gets it.
      providerOptions: {
        codex: { conversation: `${organizationId}:${threadId}:${agentId}`, run: runId } satisfies CodexRequestScope,
      },
      toolChoice: 'auto',
      abortSignal,
      detectExternalPause: () => this.detectRunPauseForHuman(organizationId, runId),
      onChunk: (chunk) => {
        debugLogger.handleChunk(chunk);
        onChunk(chunk);
      },
      onStepFinish: async (step, currentSteps) => {
        const usage = normalizeTokenUsage(step.usage);
        if (hasTokenUsage(usage)) this.repo.addRunTokens(organizationId, runId, usage);
        pictures = (step.toolResults ?? []).flatMap(({ output, result }) => pictureMessages(this.repo, organizationId, output ?? result));
        await debugLogger.handleStepFinish(step);
        await onStepFinish(step, currentSteps);
      },
      loadInterruptMessages: () => [...pictures.splice(0), ...params.takeArrivedMessages()],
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
      onFailedStep: params.onFailedStep,
    });

    const { steps, usage } = result;
    // The SDK reports "tool-calls" when it stopped between a tool result and the next step.
    if (
      steps.length >= maxSteps &&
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
    const reasoningEffort = sourceMessage?.metadata?.reasoningEffort;

    const modelInput = {
      organizationId: input.organizationId,
      memberId: input.agentId,
      reasoningEffort,
    };
    const model = await this.modelResolver(modelInput);

    const wakeReason = (runRow?.wakeReason ?? null) as WakeReason | null;
    const { toolDefs, attachedMcpServers, availableConnectors } = await this.paletteBuilder.buildWakeToolPalette({
      organizationId: input.organizationId,
      memberId: input.agentId,
      runId: input.runId,
      threadId: input.threadId,
      sourceMessage,
      toolIds: listEffectiveAgentToolIds(role, input.additionalToolIds).filter((id) => id !== 'computer' || isComputerAvailable()),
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
    const takeArrivedMessages = () =>
      takeInterruptMessages({
        repo: this.repo,
        organizationId: input.organizationId,
        threadId: input.threadId,
        agentId: input.agentId,
        promptMessageIds,
        heldMessageIds: this.heldMessages.get(this.runKey(input.organizationId, input.runId)),
      });
    // A run that continues after a pause ends its prompt with the messages sent meanwhile.
    // Left in the queue, they would start a second run that answers them again.
    const continues = runCtx.hasPriorSteps;

    return this.executeAgentLoop({
      model,
      systemPrompt: runCtx.system,
      messages: continues ? [...runCtx.messages, ...takeArrivedMessages()] : runCtx.messages,
      toolDefs,
      attachedMcpServers,
      input,
      takeArrivedMessages,
      rebuildMessages: async () => (await buildContext()).messages,
      onFailedStep: (error) => this.takeFallbackModel(input, modelInput, error),
      debugLogger: runCtx.debugLogger,
      maxSteps: this.maxIterationsPerRun * (reasoningEffort === 'persistent' ? 10 : 1),
    });
  }

  /** The workspace's fallback model, when the member's own provider is down or limits requests. */
  private async takeFallbackModel(
    input: RunReplyInput,
    modelInput: ModelResolverInput,
    error: unknown,
  ): Promise<LanguageModel | null> {
    const { team, member, role } = this.resolveMemberAgentRole(input.organizationId, input.agentId);
    const fallback = team.config.fallbackProvider;
    if (!fallback || !isTransientProviderError(error)) return null;
    const own = defaultResolveProviderName(member, role);
    if (own === fallback.provider) return null;
    let model: LanguageModel;
    try {
      model = await this.modelResolver({ ...modelInput, fallback });
    } catch (fallbackError) {
      console.warn(`[agent-loop] fallback provider "${fallback.provider}" cannot be used`, fallbackError);
      return null;
    }
    if (input.abortSignal.aborted) return null;
    console.warn(`[agent-loop] provider "${own}" is down, using "${fallback.provider}" for the rest of the run`, error);
    input.onProviderFallback(fallback);
    if (input.threadId) {
      const kindOf = (provider: string) => team.getProvider(provider)?.kind ?? provider;
      const sameKind = kindOf(own) === kindOf(fallback.provider);
      const nameOf = (provider: string) => (sameKind ? `"${provider}"` : providerDisplayName(kindOf(provider)));
      this.conversations?.publishMessage(
        buildSystemMessage({
          organizationId: input.organizationId,
          threadId: input.threadId,
          channelId: this.repo.getThread(input.organizationId, input.threadId)?.channelId,
          content: `${nameOf(own)} is down or limiting requests, so ${member.name} is using ${nameOf(fallback.provider)} (${fallback.model}) for this reply.`,
          metadata: { runId: input.runId },
        }),
        [],
        undefined,
        { wakePolicy: 'never', suppressDmAlerts: true },
      );
    }
    return model;
  }
}
