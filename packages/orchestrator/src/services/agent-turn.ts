import {
  SocketEventNames,
  type RunState,
  type WakeReason,
} from '@ujima/shared';
import type { AgentTeamHandle, FallbackProvider } from '@ujima/framework';
import type { ConversationService } from './conversation.js';
import type { RealtimeService } from './context.js';
import type { AgentTurnStore } from './repository-reader.js';
import { extractReasoningChunk } from '../utils/extract-reasoning.js';
import { appendArtifactFileToolCall } from './artifact-file-card.js';
import {
  buildAgentStepMessages,
  composedStepToolCalls,
  prepareAgentStepPublication,
} from './agent-step-publish.js';
import {
  appendArtifactFileFromRunSteps,
  collectRunStepToolCalls,
  collectRunStepToolResults,
  collectToolStatuses,
  publishRunReplyTrace,
  publishStreamedTrace,
  type StreamedRunTrace,
} from './run-trace-publisher.js';
import { normalizeTokenUsage } from './token-usage.js';
import { pendingApprovalRunSummary } from './approval-summary.js';
import { describeRunFailure, runFailureContextForMember } from '../utils/error-message.js';
import { findToolApprovalRequiredError, findToolInputRequiredError } from './tool-loop-result.js';
import {
  findTerminatingTool,
  findTerminatingToolFromRunSteps,
  runUsedChannelPass,
  runUsedThreadPublishingTool,
} from './run-reply-guard.js';
import { stepHasFinalText, type AgentLoopChunk, type AgentLoopStep, type HumanPause } from './agent-loop.js';
import { RunTurnPublisher } from './run-turn-publisher.js';
import type { runAgentWithRetry } from './agent-loop.js';

export interface RunReplyInput {
  organizationId: string;
  agentId: string;
  threadId: string;
  runId: string;
  systemPromptSuffix?: string;
  additionalToolIds?: readonly string[];
  abortSignal: AbortSignal;
  onChunk: (chunk: AgentLoopChunk) => void;
  onStepFinish: (step: AgentLoopStep, steps: AgentLoopStep[]) => Promise<void>;
  /** The member's own provider is down, and this one takes over. */
  onProviderFallback: (fallback: FallbackProvider) => void;
}

export type RunReply = Awaited<ReturnType<typeof runAgentWithRetry>>;

const VISIBLE_TERMINATING_TOOLS = new Set(['message', 'channel.post', 'channel.reply', 'channel.handoff']);

function isDelegateRun(
  run: RunState,
  repo: Pick<AgentTurnStore, 'getMessage'>,
): boolean {
  if (!run.sourceMessageId || typeof repo.getMessage !== 'function') return false;
  const source = repo.getMessage(run.organizationId, run.sourceMessageId);
  return !!(source?.metadata as { delegate?: unknown } | undefined)?.delegate;
}

export interface AgentTurnHost {
  repo: AgentTurnStore;
  realtime: RealtimeService;
  conversations?: ConversationService;
  resolveDirectRunContext(organizationId: string, agentId: string): {
    team: AgentTeamHandle;
    member: NonNullable<ReturnType<AgentTurnStore['getMember']>> | null;
  };
  applyDashboardTeamOverrides(organizationId: string): void;
  resolveSystemPromptSuffix(input: {
    organizationId: string;
    agentId: string;
    threadId?: string;
    wakeReason?: string | null;
  }): string | undefined;
  generateRunReply(input: RunReplyInput): Promise<RunReply>;
  detectRunPauseForHuman(organizationId: string, runId: string): HumanPause | null;
  runKey(organizationId: string, runId: string): string;
  registerAbortController(key: string, controller: AbortController): void;
  unregisterAbortController(key: string): void;
  saveRunAndEmit(
    event: typeof SocketEventNames.runStarted | typeof SocketEventNames.runUpdated,
    run: RunState,
  ): RunState;
  emitRunChunk(run: RunState, chunk: AgentLoopChunk): void;
  emitRunTokens(
    organizationId: string,
    runId: string,
    threadId: string | null | undefined,
    memberId: string,
    currentSteps: readonly { usage?: unknown }[],
  ): void;
  consumeDeferredApprovalResume(organizationId: string, runId: string): boolean;
  replayApprovedToolsForRun(run: RunState): Promise<boolean>;
  resolveTerminatingTool(organizationId: string, runId: string, detected: string | null): string | null;
  completeRun(run: RunState, summary: string, terminatingTool: string | null): RunState;
  completeSilentRun(
    run: RunState,
    summary: string,
    terminatingTool: string,
    wakeReason: WakeReason | null,
  ): RunState;
  persistSilentTrace(run: RunState, reasoningContent?: string): void;
  waitForApproval(run: RunState, summary: string): RunState;
  waitForInput(run: RunState, summary: string): RunState;
  failRun(run: RunState, summary: string, errorCode?: string): RunState;
}

/** One complete Agent turn. SpiritService remains the public facade. */
export class AgentTurn {
  constructor(private readonly host: AgentTurnHost) {}

  async executeTurn(
    run: RunState,
    eventName: typeof SocketEventNames.runStarted | typeof SocketEventNames.runUpdated = SocketEventNames.runUpdated,
  ): Promise<RunState> {
    const currentRun = this.host.repo.getRun(run.organizationId, run.id);
    if (currentRun && ['completed', 'failed', 'cancelled'].includes(currentRun.status)) {
      return currentRun;
    }
    const pause = this.host.detectRunPauseForHuman(run.organizationId, run.id);
    if (pause) return this.waitForHuman(run, pause);

    this.host.applyDashboardTeamOverrides(run.organizationId);
    const { team, member } = this.host.resolveDirectRunContext(run.organizationId, run.agentId);
    if (!member) {
      throw new Error(`Member not found: ${run.agentId}`);
    }
    if (member.retiredAt) {
      return this.host.failRun(run, `Agent retired: ${run.agentId}`);
    }

    const role = team.getRole(member.roleName);
    if (!role) {
      throw new Error(`Role not found: ${member.roleName}`);
    }

    const agent = team.getAgent(member.id) ?? team.getAgent(member.name);
    if (!agent) {
      return this.host.failRun(run, `Agent not found: ${member.id}`);
    }

    // No strict pre-flight on the preferred provider's key. The model resolver
    // handles provider fallback and reports a missing-provider error below.

    const preCancel = this.host.repo.getRun(run.organizationId, run.id);
    if (preCancel?.status === 'cancelled') {
      return preCancel;
    }

    let running = this.host.saveRunAndEmit(eventName, {
      ...run,
      status: 'running',
      step: 'running',
      summary: 'Run executing',
    });

    const postCancel = this.host.repo.getRun(run.organizationId, run.id);
    if (postCancel?.status === 'cancelled') {
      return postCancel;
    }

    const abortKey = this.host.runKey(run.organizationId, run.id);
    const abortController = new AbortController();
    this.host.registerAbortController(abortKey, abortController);
    const streamedTrace: StreamedRunTrace = { text: '', reasoning: '' };
    let persistedStepCount = 0;
    let sawTerminatingTool = false;
    let answeringMember = member;
    const turn = new RunTurnPublisher(
      (message, options) => {
        this.host.conversations?.publishMessage(message, undefined, undefined, options);
        return message;
      },
      (message) => {
        this.host.repo.updateMessage(message);
      },
    );

    try {
      const sourceMessage = run.sourceMessageId && typeof this.host.repo.getMessage === 'function'
        ? this.host.repo.getMessage(run.organizationId, run.sourceMessageId)
        : null;
      const workflowContext = sourceMessage?.metadata?.workflowContext;
      const systemPromptSuffix = [
        this.host.resolveSystemPromptSuffix({
          organizationId: run.organizationId,
          agentId: run.agentId,
          threadId: run.threadId ?? '',
          wakeReason: run.wakeReason,
        }),
        workflowContext?.systemPromptSuffix,
      ]
        .filter((part): part is string => Boolean(part))
        .join('\n\n') || undefined;
      const additionalToolIds = workflowContext?.toolIds;
      const result = await this.host.generateRunReply({
        organizationId: run.organizationId,
        agentId: run.agentId,
        threadId: run.threadId ?? '',
        runId: run.id,
        systemPromptSuffix,
        additionalToolIds,
        abortSignal: abortController.signal,
        onProviderFallback: ({ provider, model }) => {
          answeringMember = { ...member, llm: provider, model };
          running = this.host.saveRunAndEmit(SocketEventNames.runUpdated, {
            ...running,
            fallbackModel: `${provider}/${model}`,
          });
        },
        onChunk: (chunk) => {
          if (abortController.signal.aborted) return;
          if (chunk.restart) Object.assign(streamedTrace, { text: '', reasoning: '' });
          if (chunk.kind === 'text') streamedTrace.text += chunk.delta;
          if (chunk.kind === 'reasoning') streamedTrace.reasoning += chunk.delta;
          this.host.emitRunChunk(running, chunk);
        },
        onStepFinish: async (_step, currentSteps) => {
          if (abortController.signal.aborted) return;
          if (this.host.repo.getRun(run.organizationId, run.id)?.status === 'cancelled') return;
          const unpersisted = currentSteps.slice(persistedStepCount);
          const terminatorState = { sawTerminatingTool };
          for (const s of unpersisted) {
            persistedStepCount++;
            const prepared = await prepareAgentStepPublication({
              step: s,
              teamRoot: team.workspace.root,
              terminatorState,
              resolveRunStepArtifact: (toolCallId) =>
                appendArtifactFileFromRunSteps(this.host.repo, running, team.workspace.root, toolCallId),
              isStepTerminated: (step) => {
                const persistedTerminator = findTerminatingToolFromRunSteps(
                  this.host.repo.listRunSteps(running.organizationId, running.id),
                );
                return (
                  runUsedThreadPublishingTool({ steps: [step] }) || persistedTerminator !== null
                );
              },
            });
            sawTerminatingTool = terminatorState.sawTerminatingTool;
            if (!prepared) continue;
            if (prepared.artifactPublished) turn.markArtifactFilePublished();

            const finalThreadId = running.threadId;
            if (!finalThreadId) continue;
            const channelId = this.host.repo.getThread(running.organizationId, finalThreadId)?.channelId;

            const toolCalls = composedStepToolCalls(prepared);
            const hasVisibleTerminator = VISIBLE_TERMINATING_TOOLS.has(findTerminatingTool(s) ?? '');
            const hasAnswerText = stepHasFinalText(s);
            const stepMessages = buildAgentStepMessages({
              organizationId: running.organizationId,
              threadId: finalThreadId,
              channelId: channelId ?? undefined,
              senderId: running.agentId,
              runId: running.id,
              prepared,
              toolCalls,
              metadata: { runId: running.id },
            });
            for (const [index, stepMessage] of stepMessages.entries()) {
              // Claude Code runs its tools inside one step. Only the text after them is the answer.
              const isAnswer =
                hasVisibleTerminator ||
                (hasAnswerText && (toolCalls.length === 0 || index === stepMessages.length - 1));
              if (!isAnswer) stepMessage.metadata = { ...stepMessage.metadata, runProgress: true };
              if (isDelegateRun(running, this.host.repo)) {
                turn.publishMessage(stepMessage, {
                  suppressDmAlerts: true,
                  skipMentionResolution: true,
                  wakePolicy: 'never',
                });
              } else {
                turn.publishMessage(stepMessage, isAnswer ? undefined : { wakePolicy: 'never' });
              }
            }
          }
          // Discard the just-published deltas so that if the run is
          // cancelled mid-stream publishStreamedTrace only contains
          // text from the current (un-published) step — not a
          // concatenation of every turn the agent produced.
          streamedTrace.text = '';
          streamedTrace.reasoning = '';
          this.host.emitRunTokens(
            running.organizationId,
            running.id,
            running.threadId,
            running.agentId,
            currentSteps,
          );
        },
      });

      const usage = normalizeTokenUsage(result.usage);
      const latestRun = this.host.repo.getRun(run.organizationId, run.id);
      if (latestRun && latestRun.status !== 'running') {
        if (latestRun.status === 'cancelled') {
          publishStreamedTrace({
            repo: this.host.repo,
            conversations: this.host.conversations,
            run: latestRun,
            trace: streamedTrace,
            outcome: 'stopped',
          });
        }
        return latestRun;
      }

      if (this.host.consumeDeferredApprovalResume(run.organizationId, run.id)) {
        await this.host.replayApprovedToolsForRun(running);
        return await this.executeTurn(running);
      }

      const statuses = collectToolStatuses(result);
      const text = result.text.trim();
      const reasoningContent = extractReasoningChunk(result) ?? (streamedTrace.reasoning.trim() || undefined);
      const runSteps = this.host.repo.listRunSteps(run.organizationId, run.id);
      if (statuses.includes('waiting_for_input')) {
        const waitingStep = runSteps.find((step) => {
          const output = step.output as { status?: unknown; questionId?: unknown } | undefined;
          return output?.status === 'waiting_for_input' && typeof output.questionId === 'string';
        });
        const questionId =
          (waitingStep?.output as { questionId?: string } | undefined)?.questionId;
        const question = questionId
          ? this.host.repo.getInteractiveQuestion(run.organizationId, questionId)
          : null;
        return this.host.waitForInput(running, question?.questionText ?? 'Waiting for user input');
      }
      const goalToolCalls = collectRunStepToolCalls(result);
      const goalToolResults = collectRunStepToolResults(result);
      const artifactFileToolCall =
        (await appendArtifactFileToolCall(goalToolCalls, team.workspace.root, goalToolResults)) ??
        (await appendArtifactFileFromRunSteps(this.host.repo, run, team.workspace.root));
      const turnSnapshot = turn.snapshot();
      if (statuses.includes('waiting_for_approval')) {
        turn.backfillTokens({
          finalText: text,
          lastText: turn.lastContentValue,
          terminatingTool: null,
          usage,
        });
        return this.host.waitForApproval(running, pendingApprovalRunSummary(this.host.repo, running.organizationId, running.id));
      }

      const pendingApprovalExists = this.host.repo
        .listPendingApprovals(run.organizationId)
        .some((approval) => approval.runId === run.id);
      if (pendingApprovalExists) {
        turn.backfillTokens({
          finalText: text,
          lastText: turn.lastContentValue,
          terminatingTool: null,
          usage,
        });
        return this.host.waitForApproval(running, pendingApprovalRunSummary(this.host.repo, running.organizationId, running.id));
      }

      const detectedTerminatingTool =
        findTerminatingTool(result) ?? findTerminatingToolFromRunSteps(runSteps);
      const terminatingTool = this.host.resolveTerminatingTool(
        run.organizationId,
        run.id,
        detectedTerminatingTool,
      );
      turn.backfillTokens({
        finalText: text,
        lastText: turn.lastContentValue,
        terminatingTool,
        usage,
      });
      const usedPass = runUsedChannelPass(result) || terminatingTool === 'channel.pass';
      const finalThreadId = run.threadId;
      const channelId = finalThreadId
        ? this.host.repo.getThread(run.organizationId, finalThreadId)?.channelId
        : undefined;
      const wakeReason = (running.wakeReason ?? null) as WakeReason | null;
      const now = new Date().toISOString();
      if (usedPass && text.length > 0) {
        this.host.realtime.emit(
          SocketEventNames.agentPassedWithText,
          {
            organizationId: run.organizationId,
            channelId,
            threadId: run.threadId,
            memberId: run.agentId,
            runId: run.id,
            droppedText: text,
            occurredAt: now,
          },
        );
      }

      if (terminatingTool === 'channel.pass') {
        const latestBeforeSilent = this.host.repo.getRun(run.organizationId, run.id);
        if (latestBeforeSilent?.status === 'cancelled') return latestBeforeSilent;
        this.host.persistSilentTrace(running, reasoningContent);
        return this.host.completeSilentRun(running, 'passed', 'channel.pass', wakeReason);
      }

      if (terminatingTool === 'channel.ack') {
        const latestBeforeSilent = this.host.repo.getRun(run.organizationId, run.id);
        if (latestBeforeSilent?.status === 'cancelled') return latestBeforeSilent;
        this.host.persistSilentTrace(running, reasoningContent);
        return this.host.completeSilentRun(running, 'acked', 'channel.ack', wakeReason);
      }

      if (!terminatingTool && text.length === 0 && !artifactFileToolCall) {
        if (wakeReason === 'mention') {
          const byMemberId = running.byMemberId ?? run.agentId;
          const messageId = running.sourceMessageId;
          if (messageId) {
            this.host.realtime.emit(
              SocketEventNames.memberMustReplyFailed,
              {
                organizationId: run.organizationId,
                runId: run.id,
                memberId: run.agentId,
                byMemberId,
                channelId,
                threadId: run.threadId,
                messageId,
                occurredAt: now,
              },
            );
          }
          const latestBeforeFail = this.host.repo.getRun(run.organizationId, run.id);
          if (latestBeforeFail?.status === 'cancelled') return latestBeforeFail;
          return this.host.failRun(running, 'must_reply_failed: agent was @mentioned but did not reply');
        }
        this.host.realtime.emit(
          SocketEventNames.runEmptyCompletion,
          {
            organizationId: run.organizationId,
            runId: run.id,
            memberId: run.agentId,
            wakeReason: wakeReason ?? undefined,
            occurredAt: now,
          },
        );
        const latestBeforeEmpty = this.host.repo.getRun(run.organizationId, run.id);
        if (latestBeforeEmpty?.status === 'cancelled') return latestBeforeEmpty;
        return this.host.completeRun(running, 'empty', null);
      }

      if (terminatingTool && VISIBLE_TERMINATING_TOOLS.has(terminatingTool) && !artifactFileToolCall) {
        const latestBeforeComplete = this.host.repo.getRun(run.organizationId, run.id);
        if (latestBeforeComplete?.status === 'cancelled') return latestBeforeComplete;
        return this.host.completeRun(running, terminatingTool, terminatingTool);
      }

      const reply = text || 'Artifact updated.';
      const latestBeforePublish = this.host.repo.getRun(run.organizationId, run.id);
      if (latestBeforePublish?.status === 'cancelled') return latestBeforePublish;
      await publishRunReplyTrace({
        repo: this.host.repo,
        conversations: this.host.conversations,
        run: running,
        result: {
          ...result,
          steps: result.steps.slice(persistedStepCount),
        },
        reply,
        reasoningContent,
        teamRoot: team.workspace.root,
        artifactFileToolCall,
        ...turnSnapshot,
        suppressDmAlerts: isDelegateRun(running, this.host.repo),
      });

      return this.host.completeRun(running, terminatingTool ?? reply, terminatingTool);
    } catch (error) {
      const latestAfterError = this.host.repo.getRun(run.organizationId, run.id);
      if (latestAfterError && ['failed', 'cancelled'].includes(latestAfterError.status)) {
        publishStreamedTrace({
          repo: this.host.repo,
          conversations: this.host.conversations,
          run: latestAfterError,
          trace: streamedTrace,
          outcome: latestAfterError.status === 'cancelled' ? 'stopped' : 'failed',
        });
        return latestAfterError;
      }
      const approvalError = findToolApprovalRequiredError(error);
      if (approvalError) {
        if (this.host.consumeDeferredApprovalResume(run.organizationId, run.id)) {
          await this.host.replayApprovedToolsForRun(running);
          return await this.executeTurn(running);
        }
        return this.waitForHuman(running, { kind: 'approval', id: approvalError.approvalId });
      }
      const inputError = findToolInputRequiredError(error);
      if (inputError) return this.waitForHuman(running, { kind: 'input', id: inputError.questionId });
      publishStreamedTrace({
        repo: this.host.repo,
        conversations: this.host.conversations,
        run: running,
        trace: streamedTrace,
        outcome: 'failed',
      });
      console.error('[agent-turn] direct run failed', {
        organizationId: run.organizationId,
        runId: run.id,
        agentId: run.agentId,
        error: error instanceof Error ? (error.stack ?? error.message) : String(error),
      });
      const failure = describeRunFailure(error, runFailureContextForMember(team, answeringMember));
      if (failure.code) {
        console.warn('[agent-turn] provider error detail', {
          runId: run.id,
          errorCode: failure.code,
          detail: failure.detail,
        });
      }
      return this.host.failRun(running, failure.message, failure.code);
    } finally {
      this.host.unregisterAbortController(abortKey);
    }
  }

  private waitForHuman(run: RunState, pause: HumanPause): RunState {
    if (pause.kind === 'approval') {
      return this.host.waitForApproval(run, pendingApprovalRunSummary(this.host.repo, run.organizationId, run.id));
    }
    const question = this.host.repo.getInteractiveQuestion(run.organizationId, pause.id);
    return this.host.waitForInput(run, question?.questionText ?? 'Waiting for user input');
  }
}
