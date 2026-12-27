import {
  DEFAULT_SPIRIT_TEMPERATURE,
  SocketEventNames,
  type Message,
  type RunState,
  type RunStep,
  AGENT_KIND,
} from '@ujima/shared';
import { composeSystemPromptSuffix } from './spirit-run-detail.js';
import type { ToolInvocationInput, ToolInvocationResult } from './tool-service.js';
import { createConnectorAuditWriter } from './connector-audit.js';
import { createSpiritModelResolver } from '../utils/create-spirit-model-resolver.js';
import { filterVisibleMessages } from '../utils/message-visibility.js';
import { isPendingToolResult, pendingToolStatus } from '../utils/run-transcript.js';
import type { ConversationService } from './conversation.js';
import type { RealtimeService } from './context.js';
import type { ApiRepository } from './repository-reader.js';
import type { TeamStore } from './team-store.js';
import type { ToolService } from './tool-service.js';
import { ACTIVE_GOAL_STATUSES, goalModeEnabledFromMessage, pendingGoalTasksPrompt } from './goal-mode-prompt.js';
import { scheduleModeEnabledFromMessage } from './schedule-prompt.js';
import type { AgentLoopChunk } from './agent-loop.js';
import { normalizeStepTokenUsage } from './token-usage.js';
import { releaseComputer } from './computer.js';
import { isLiveStatus } from './live-status.js';
import { SILENT_TERMINATING_TOOLS } from './run-reply-guard.js';
import { wrapAttachmentCapture } from '../utils/tool-output.js';
import type { HumanPause } from './agent-loop.js';
import type {
  SpiritMcpPool,
  ModelResolver,
  SpiritServiceOptions,
} from './spirit-types.js';

const ON_CALL_PROMPT =
  'The person says this on a voice call, and your answer is read aloud. Give the result first, in at most three short ' +
  'sentences, without lists, tables or links. The words were heard by a machine, so a name can be spelled wrong.';

/** Two modes of Codex are more than an effort: they also change how the agent works. */
const MODE_PROMPTS: Record<string, string> = {
  ultra:
    'The person chose the mode Ultra. Split the work, and give parts that do not depend on each other to your teammates ' +
    'without being asked, when that gets a better or faster result. Check what they hand back before you use it.',
  persistent:
    'The person chose the mode Persistent. Keep working until the goal is fully reached: check your result, improve it, ' +
    'and do the useful next steps without being asked. Do not end your turn to ask whether to go on.',
};

/** Bounds the cost of a run that does not end by itself. Coding work often needs dozens of steps. */
const DEFAULT_MAX_ITERATIONS_PER_RUN = 50;

function mcpReplayTarget(invocation: ToolInvocationInput): { serverId: string; toolName: string } | null {
  if (invocation.toolId !== 'mcp') return null;
  const input = invocation.input ?? {};
  const serverId =
    invocation.permissionMcpId ??
    (typeof input.mcpServerId === 'string' ? input.mcpServerId : undefined);
  const toolName = typeof input.toolName === 'string' ? input.toolName : undefined;
  return serverId && toolName ? { serverId, toolName } : null;
}

export class SpiritServiceBase {
  protected readonly maxIterationsPerRun: number;
  protected readonly maxOutputTokens: number | undefined;
  protected readonly temperature: number;
  protected readonly modelResolver: ModelResolver;
  protected readonly conversations?: ConversationService;
  protected readonly mcpPool?: SpiritMcpPool;
  protected readonly deferredApprovalResumes = new Set<string>();
  private readonly approvedReplays = new Set<string>();
  protected readonly runAbortControllers = new Map<string, AbortController>();
  /** Messages that a working agent reads only after its run, by run. */
  protected readonly heldMessages = new Map<string, Set<string>>();
  protected runCompletedHook?: (run: RunState) => Promise<void> | void;
  protected readonly attachmentApprovalRequester?: SpiritServiceOptions['attachmentApprovalRequester'];
  protected readonly attachmentCapture?: SpiritServiceOptions['attachmentCapture'];

  constructor(
    protected readonly teamStore: TeamStore,
    protected readonly repo: ApiRepository,
    protected readonly realtime: RealtimeService,
    protected readonly tools: ToolService,
    options: SpiritServiceOptions = {},
  ) {
    this.maxIterationsPerRun = options.maxIterationsPerRun ?? DEFAULT_MAX_ITERATIONS_PER_RUN;
    this.maxOutputTokens = options.maxOutputTokens ?? 15_000;
    this.temperature = options.temperature ?? DEFAULT_SPIRIT_TEMPERATURE;
    this.modelResolver = options.modelResolver ?? this.defaultModelResolver();
    this.conversations = options.conversations;
    this.mcpPool = options.mcpPool;
    this.attachmentApprovalRequester = options.attachmentApprovalRequester;
    this.attachmentCapture = options.attachmentCapture;
  }

  protected listStepsAwaitingApprovedReplay(organizationId: string, runId: string) {
    const pendingApprovalToolCallIds = new Set(
      this.repo
        .listPendingApprovals(organizationId, runId)
        .filter((approval) => approval.toolCallId)
        .map((approval) => approval.toolCallId as string),
    );
    return this.repo.listRunSteps(organizationId, runId).filter((step) => {
      const waitsFor = pendingToolStatus(step.output);
      if (waitsFor === 'waiting_for_approval') return !pendingApprovalToolCallIds.has(step.toolCallId);
      if (waitsFor !== 'waiting_for_input') return false;
      const { questionId } = step.output as { questionId: string };
      return this.repo.getInteractiveQuestion(organizationId, questionId)?.status === 'answered';
    });
  }

  /**
   * Runs the approved tools of a run, each one once. A step stays marked as
   * awaiting until its tool returns, so an approval that lands meanwhile must
   * not start a second replay: the running one picks it up. Returns false in
   * that case, and when the run ended meanwhile: rejecting one tool or stopping
   * the run also refuses the tools that still wait. The caller must not resume.
   */
  protected async replayApprovedToolsForRun({ organizationId, id: runId }: RunState): Promise<boolean> {
    const key = this.runKey(organizationId, runId);
    if (this.approvedReplays.has(key)) return false;
    this.approvedReplays.add(key);
    try {
      const replayed = new Set<string>();
      for (;;) {
        const status = this.repo.getRun(organizationId, runId)?.status;
        if (status === 'failed' || status === 'cancelled') return false;
        const step = this.listStepsAwaitingApprovedReplay(organizationId, runId).find(
          (item) => !replayed.has(item.id),
        );
        if (!step) return true;
        replayed.add(step.id);
        await this.replayApprovedToolStep(step);
      }
    } finally {
      this.approvedReplays.delete(key);
      this.deferredApprovalResumes.delete(key);
    }
  }

  private async replayApprovedToolStep(step: RunStep): Promise<void> {
    const invocation: ToolInvocationInput = {
      organizationId: step.organizationId,
      runId: step.runId,
      memberId: step.agentId,
      threadId: step.threadId,
      toolCallId: step.toolCallId,
      toolId: step.toolId,
      action: step.action,
      resourceType: step.resourceType,
      resourcePath: step.resourcePath || undefined,
      input: step.input,
      bypassPermission: true,
    };
    let result: ToolInvocationResult | undefined;
    let replayError: unknown;
    try {
      result = await this.tools.invoke(invocation);
    } catch (err) {
      replayError = err;
      // ToolService persists failures; continue replay so a single
      // bad step doesn't strand sibling approvals on the same run.
    }
    this.completeMcpReplay(invocation, result, replayError, createConnectorAuditWriter({ repo: this.repo }));
    this.persistReplayResultIfMissing(step, invocation, result, replayError);
  }

  private completeMcpReplay(
    invocation: ToolInvocationInput,
    result: ToolInvocationResult | undefined,
    replayError: unknown,
    audit: ReturnType<typeof createConnectorAuditWriter>,
  ): void {
    const target = mcpReplayTarget(invocation);
    if (!target) return;
    const success = result?.ok === true;
    audit.invocationCompleted({
      organizationId: invocation.organizationId,
      actorMemberId: invocation.memberId,
      runId: invocation.runId,
      serverId: target.serverId,
      toolName: target.toolName,
      success,
      errorMessage: success
        ? undefined
        : replayError instanceof Error
          ? replayError.message
          : typeof result?.error === 'string'
            ? result.error
            : 'replay invocation failed',
    });
    if (success && result) {
      this.captureMcpReplayAttachments(invocation, target, result);
    }
  }

  private captureMcpReplayAttachments(
    invocation: ToolInvocationInput,
    target: { serverId: string; toolName: string },
    result: ToolInvocationResult,
  ): void {
    if (!this.attachmentCapture) return;
    try {
      const capture = this.attachmentCapture({
        organizationId: invocation.organizationId,
        runId: invocation.runId,
        memberId: invocation.memberId,
        serverId: target.serverId,
        toolName: target.toolName,
        toolCallId: invocation.toolCallId,
        toolResult: result.output,
      });
      if (capture.attachmentRefs.length === 0) return;
      result.output = wrapAttachmentCapture(result.output, capture.attachmentRefs.map((ref) => ref.ref));
    } catch (err) {
      console.warn('[spirit-service-base] replay capture threw', err);
    }
  }

  private persistReplayResultIfMissing(
    step: RunStep,
    invocation: ToolInvocationInput,
    result: ToolInvocationResult | undefined,
    replayError: unknown,
  ): void {
    const current = this.repo
      .listRunSteps(invocation.organizationId, invocation.runId, { toolCallId: invocation.toolCallId })[0];
    if (current?.output !== undefined && !isPendingToolResult(current.output)) return;

    this.repo.saveRunStep({
      ...step,
      threadId: step.threadId ?? invocation.threadId,
      output: result?.output ?? {
        status: 'blocked',
        error: replayError instanceof Error ? replayError.message : 'Tool replay failed',
      },
      status: result?.ok ? 'ok' : 'error',
    });
  }

  protected detectRunPauseForHuman(organizationId: string, runId: string): HumanPause | null {
    return this.repo.getPendingRunPause(organizationId, runId);
  }

  setRunCompletedHook(hook: ((run: RunState) => Promise<void> | void) | undefined): void {
    this.runCompletedHook = hook;
  }

  /** Leaves a message in the queue until the run has ended. Does nothing when the run has ended already. */
  holdMessage(organizationId: string, runId: string, messageId: string): void {
    const key = this.runKey(organizationId, runId);
    if (!this.runAbortControllers.has(key)) return;
    this.heldMessages.set(key, (this.heldMessages.get(key) ?? new Set()).add(messageId));
  }

  protected invokeRunTerminalHook(run: RunState): void {
    this.heldMessages.delete(this.runKey(run.organizationId, run.id));
    if (!isLiveStatus(run.status)) releaseComputer(run.id);
    if (!this.runCompletedHook) return;
    try {
      const result = this.runCompletedHook(run);
      if (result && typeof (result as Promise<unknown>).then === 'function') {
        (result as Promise<unknown>).catch(() => {
          // best-effort
        });
      }
    } catch {
      // best-effort
    }
  }

  protected saveRunAndEmit(
    event: typeof SocketEventNames.runStarted | typeof SocketEventNames.runUpdated | typeof SocketEventNames.runCompleted,
    run: RunState,
  ): RunState {
    const saved = this.repo.saveRun(run);
    this.realtime.emit(
      event,
      { organizationId: saved.organizationId, run: saved },
    );
    return saved;
  }

  protected emitRunChunk(
    run: Pick<RunState, 'organizationId' | 'id' | 'agentId' | 'threadId'>,
    chunk: AgentLoopChunk,
  ): void {
    if (!run.threadId || (!chunk.delta && !chunk.restart)) {
      return;
    }

    this.realtime.emit(
      SocketEventNames.runChunk,
      {
        organizationId: run.organizationId,
        runId: run.id,
        threadId: run.threadId,
        agentId: run.agentId,
        kind: chunk.kind,
        delta: chunk.delta,
        restart: chunk.restart,
      },
    );
  }

  protected emitRunTokens(
    organizationId: string,
    runId: string,
    threadId: string | undefined,
    agentId: string,
    steps: readonly { usage?: unknown }[],
  ): void {
    const usage = normalizeStepTokenUsage(steps);
    if (usage.inputTokens === 0 && usage.outputTokens === 0) return;

    this.realtime.emit(
      SocketEventNames.runTokens,
      {
        organizationId,
        runId,
        ...(threadId ? { threadId } : {}),
        agentId,
        inputTokens: usage.inputTokens,
        outputTokens: usage.outputTokens,
      },
    );
  }

  protected findLatestThreadMessageForRun(
    organizationId: string,
    threadId: string,
    runId: string,
    agentId: string,
  ): Message | undefined {
    let cursor: string | undefined;
    do {
      const page = this.repo.listMessages(organizationId, threadId, cursor, 100);
      for (const item of filterVisibleMessages(page.data).slice().reverse()) {
        if (
          item.metadata?.runId === runId &&
          item.senderId === agentId &&
          item.senderKind === AGENT_KIND &&
          item.kind === AGENT_KIND
        ) {
          return item;
        }
      }
      cursor = page.hasMore ? page.nextCursor : undefined;
    } while (cursor);
    return undefined;
  }

  protected runKey(organizationId: string, runId: string): string {
    return `${organizationId}:${runId}`;
  }

  /**
   * Resolve the final terminating tool for a run, preserving any silent
   * terminator that a mid-run side-effect (mirror-loop guard, vacuous-ack
   * suppression) already wrote onto the run row. Without this step, the
   * freshly-computed `detected` value (which sees the model's original
   * toolcall via result steps) would clobber the `message.react` that the
   * mirror-suppress flow persisted earlier — and metrics would report a
   * publish that never actually went through.
   */
  protected resolveTerminatingTool(
    organizationId: string,
    runId: string | null | undefined,
    detected: string | null,
  ): string | null {
    if (!runId) return detected;
    const persisted = this.repo.getRun(organizationId, runId);
    const persistedTerminator = persisted?.terminatingTool;
    if (persistedTerminator && SILENT_TERMINATING_TOOLS.has(persistedTerminator)) {
      return persistedTerminator;
    }
    return detected;
  }

  protected consumeDeferredApprovalResume(organizationId: string, runId: string): boolean {
    const key = this.runKey(organizationId, runId);
    if (!this.deferredApprovalResumes.has(key)) {
      return false;
    }
    this.deferredApprovalResumes.delete(key);
    return true;
  }

  protected resolveSystemPromptSuffix(input: {
    organizationId: string;
    agentId: string;
    threadId?: string;
    wakeReason?: string | null;
  }): string | undefined {
    const latestHumanMessage = input.threadId
      ? this.repo.getLatestHumanMessageInThread(input.organizationId, input.threadId)
      : undefined;
    let goalMode = goalModeEnabledFromMessage(latestHumanMessage);

    // Agent-created goals activate goal mode without a user-toggled
    // message flag: an active goal on the thread's channel implies it.
    if (!goalMode && input.threadId) {
      const channelId = this.repo.getThread?.(input.organizationId, input.threadId)?.channelId;
      const channelGoal = channelId
        ? this.repo.getGoalByChannel?.(input.organizationId, channelId)
        : null;
      if (channelGoal && ACTIVE_GOAL_STATUSES.has(channelGoal.status)) goalMode = true;
    }

    const goalTasks = this.repo.listGoalTasksByOrganization?.(input.organizationId) ?? [];
    const pendingTaskSuffix = pendingGoalTasksPrompt(
      input.agentId,
      goalTasks,
      goalTasks.length ? this.repo.listGoals?.(input.organizationId) ?? [] : [],
    );

    return composeSystemPromptSuffix({
      extraSuffix: [
        pendingTaskSuffix,
        latestHumanMessage?.metadata?.onCall && ON_CALL_PROMPT,
        MODE_PROMPTS[latestHumanMessage?.metadata?.reasoningEffort ?? ''],
      ].filter(Boolean).join('\n\n') || undefined,
      messageContent: latestHumanMessage?.content,
      goalMode,
      scheduleMode: scheduleModeEnabledFromMessage(latestHumanMessage),
      heartbeatMode: input.wakeReason === 'heartbeat',
    });
  }

  protected defaultModelResolver(): ModelResolver {
    return createSpiritModelResolver(this.teamStore, this.repo);
  }
}
