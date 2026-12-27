import { setTimeout as sleep } from 'node:timers/promises';
import { streamText, type AssistantContent, type LanguageModel, type ModelMessage, type ToolContent, type ToolSet } from 'ai';
import {
  classifyModelError,
  ContextLengthExceededError,
  findToolApprovalRequiredError,
  findToolInputRequiredError,
  ModelNotFoundError,
  SchemaTooLargeError,
  ToolApprovalRequiredError,
  ToolInputRequiredError,
} from './error-classification.js';

export {
  classifyModelError,
  ContextLengthExceededError,
  findToolApprovalRequiredError,
  findToolInputRequiredError,
  isContextLengthExceededError,
  ModelNotFoundError,
  SchemaTooLargeError,
  ToolApprovalRequiredError,
  ToolInputRequiredError,
} from './error-classification.js';

export const RUN_TERMINATING_TOOL_NAMES = new Set([
  'message',
  'channel.reply',
  'message.react',
  // Removed tools. Stored runs name them.
  'channel.close',
  'channel.post',
  'channel.handoff',
  'channel.ack',
  'channel.pass',
]);

export function normalizeToDottedToolName(name: string): string {
  return name.replace(/_/g, '.');
}

export interface AgentLoopStep {
  text?: string;
  toolCalls?: { toolCallId?: string; toolName?: string; input?: unknown; providerExecuted?: boolean }[];
  toolResults?: { toolCallId?: string; toolName?: string; output?: unknown; result?: unknown }[];
  /** @internal SDK-provided static tool calls — use `normalizedToolCalls()` instead. */
  staticToolCalls?: { toolCallId?: string; toolName?: string; providerExecuted?: boolean }[];
  /** @internal SDK-provided dynamic tool calls — use `normalizedToolCalls()` instead. */
  dynamicToolCalls?: { toolCallId?: string; toolName?: string; providerExecuted?: boolean }[];
  /** @internal SDK-provided static tool results — use `normalizedToolResults()` instead. */
  staticToolResults?: { toolName?: string; output?: unknown; result?: unknown }[];
  /** @internal SDK-provided dynamic tool results — use `normalizedToolResults()` instead. */
  dynamicToolResults?: { toolName?: string; output?: unknown; result?: unknown }[];
  /** @internal SDK-provided step content — use `normalizedToolCalls()` / `normalizedToolResults()` instead. */
  content?: { type?: string; text?: string; toolCallId?: string; toolName?: string; output?: unknown; result?: unknown; providerExecuted?: boolean }[];
  usage?: { inputTokens?: number; outputTokens?: number; totalTokens?: number };
  [key: string]: unknown;
}

export function normalizedToolCalls(
  step: AgentLoopStep,
): { toolCallId?: string; toolName?: string; input?: unknown; providerExecuted?: boolean }[] {
  return [
    ...(step.toolCalls ?? []),
    ...(step.staticToolCalls ?? []),
    ...(step.dynamicToolCalls ?? []),
  ];
}

export function normalizedToolResults(
  step: AgentLoopStep,
): { toolCallId?: string; toolName?: string; output?: unknown; result?: unknown }[] {
  return [
    ...(step.toolResults ?? []),
    ...(step.staticToolResults ?? []),
    ...(step.dynamicToolResults ?? []),
    ...(step.content ?? []).filter((c) => c.type === 'tool-result'),
  ];
}

export interface AgentLoopChunk {
  kind: 'text' | 'reasoning';
  delta: string;
  /** The step starts again. Discard what it streamed so far. */
  restart?: boolean;
}

export interface AgentLoopResult {
  text: string;
  steps: AgentLoopStep[];
  toolResults: { toolName?: string; output?: unknown }[];
  usage?: { inputTokens?: number; outputTokens?: number; totalTokens?: number };
  finishReason?: unknown;
  [key: string]: unknown;
}

export type HumanPause =
  | { kind: 'approval'; id: string }
  | { kind: 'input'; id: string };

function rethrowClassified(error: unknown): never {
  const approval = findToolApprovalRequiredError(error);
  if (approval) throw approval;
  const input = findToolInputRequiredError(error);
  if (input) throw input;
  if (
    error instanceof ModelNotFoundError ||
    error instanceof SchemaTooLargeError ||
    error instanceof ContextLengthExceededError
  ) throw error;
  const classified = classifyModelError(error);
  if (classified) throw classified;
  // Abort errors (AI_AbortError / DOMException "AbortError") are intentionally
  // left unclassified — they propagate unchanged and are not retried.
  throw error;
}

function stepToolResultItems(step: AgentLoopStep): { output?: unknown; result?: unknown }[] {
  return normalizedToolResults(step);
}

function toolResultPayload(result: { output?: unknown; result?: unknown }): unknown {
  return result.output ?? result.result;
}

export function approvalWaitFromSteps(steps: readonly AgentLoopStep[]): string | null {
  for (const step of steps) {
    for (const result of stepToolResultItems(step)) {
      const output = toolResultPayload(result) as { status?: unknown; approvalId?: unknown } | undefined;
      if (output?.status === 'waiting_for_approval' && typeof output.approvalId === 'string') {
        return output.approvalId;
      }
    }
  }
  return null;
}

export function inputWaitFromSteps(steps: readonly AgentLoopStep[]): string | null {
  for (const step of steps) {
    for (const result of stepToolResultItems(step)) {
      const output = toolResultPayload(result) as { status?: unknown; questionId?: unknown } | undefined;
      if (output?.status === 'waiting_for_input' && typeof output.questionId === 'string') {
        return output.questionId;
      }
    }
  }
  return null;
}

export function humanPauseFromSteps(steps: readonly AgentLoopStep[]): HumanPause | null {
  const approvalId = approvalWaitFromSteps(steps);
  if (approvalId) return { kind: 'approval', id: approvalId };
  const questionId = inputWaitFromSteps(steps);
  if (questionId) return { kind: 'input', id: questionId };
  return null;
}

export function stepPausesRun(step: AgentLoopStep): boolean {
  return humanPauseFromSteps([step]) !== null;
}

function throwHumanPause(pause: HumanPause): never {
  if (pause.kind === 'approval') throw new ToolApprovalRequiredError(pause.id);
  throw new ToolInputRequiredError(pause.id);
}

/** The step's messages with each interrupt at the place where it arrived. */
function withInterrupts(
  messages: readonly ModelMessage[],
  interrupts: ReadonlyMap<number, ModelMessage[]>,
): ModelMessage[] {
  const merged: ModelMessage[] = [];
  for (const [index, message] of messages.entries()) {
    merged.push(message);
    const arrived = interrupts.get(index + 1);
    if (arrived) merged.push(...arrived);
  }
  return merged;
}

/** All that a failed call says, also what the provider answered. */
function errorText(error: unknown): string {
  if (!error || typeof error !== 'object') return String(error ?? '');
  const { message, responseBody, lastError, cause } = error as Record<string, unknown>;
  return [message, responseBody, lastError && errorText(lastError), cause && errorText(cause)].filter(Boolean).join(' ');
}

/** The same messages for a model that cannot see. */
function withoutPictures(messages: readonly ModelMessage[]): ModelMessage[] {
  return messages.map((message) =>
    message.role === 'user' && typeof message.content !== 'string'
      ? { ...message, content: message.content.map((part) => (part.type === 'image' ? { type: 'text', text: '[You cannot see this picture, because your model reads only text.]' } : part)) }
      : message,
  );
}

const TERMINATOR_BY_STATUS: Record<string, string> = {
  passed: 'channel.pass',
  acked: 'channel.ack',
  acknowledged: 'channel.ack',
  closed: 'channel.close',
  reacted: 'message.react',
  handoff_sent: 'channel.handoff',
};

const FAILED_TOOL_STATUSES = new Set(['rejected', 'blocked', 'error']);

/** True when a tool returned a report that it did not do what was asked. */
export function toolOutputFailed(output: unknown): boolean {
  if (!output || typeof output !== 'object') return false;
  const record = output as Record<string, unknown>;
  return (
    record.ok === false ||
    record.message_sent === false ||
    typeof record.error === 'string' ||
    FAILED_TOOL_STATUSES.has(String(record.status)) ||
    toolOutputFailed(record.result)
  );
}

/**
 * Dotted name of the tool behind a call, result or saved run step. A result
 * without a name is recognised by the status only a terminating tool returns.
 */
export function toolNameOf(item: {
  toolName?: unknown;
  toolId?: unknown;
  output?: unknown;
  result?: unknown;
}): string | undefined {
  const name = item.toolName ?? item.toolId;
  if (typeof name === 'string' && name) return normalizeToDottedToolName(name);
  return TERMINATOR_BY_STATUS[String((toolResultPayload(item) as { status?: unknown } | undefined)?.status)];
}

/**
 * Names of the tools a step ran, without the calls that failed. A failed
 * `channel.reply` sent nothing, so it must not count as the agent's answer.
 */
export function succeededToolNames(step: AgentLoopStep): Set<string> {
  const content = step.content ?? [];
  const failedIds = new Set(content.filter((part) => part.type === 'tool-error').map((part) => part.toolCallId));
  // Results can be large. Classify each one just once.
  const successful = normalizedToolResults(step).filter((item) => {
    if (!toolOutputFailed(toolResultPayload(item))) return true;
    failedIds.add(item.toolCallId);
    return false;
  });
  const names = new Set<string>();
  for (const item of [
    ...normalizedToolCalls(step),
    ...content.filter((part) => part.type === 'tool-call'),
    ...successful,
  ]) {
    if (item.toolCallId && failedIds.has(item.toolCallId)) continue;
    const name = toolNameOf(item);
    if (name) names.add(name);
  }
  return names;
}

export function stepTerminatesRun(step: AgentLoopStep): boolean {
  return [...succeededToolNames(step)].some((name) => RUN_TERMINATING_TOOL_NAMES.has(name));
}

export function stepHasFinalText(step: AgentLoopStep): boolean {
  const text = typeof step.text === 'string' ? step.text.trim() : '';
  const contentText = (step.content ?? []).some((part) => {
    const record = part as { type?: string; text?: unknown };
    return record.type === 'text' && typeof record.text === 'string' && record.text.trim();
  });
  if (!text && !contentText) return false;
  return !stepHasPendingToolCall(step);
}

function stepHasPendingToolCall(step: AgentLoopStep): boolean {
  return normalizedToolCalls(step).some((item) => item.providerExecuted !== true);
}

const MAX_STEP_RETRIES = 2;
const STEP_RETRY_DELAY_MS = 500;

export interface LoopModel {
  model: LanguageModel;
  temperature?: number;
  /** True for a failure that can go away by itself, such as a lost connection. */
  isTransientError?: (error: unknown) => boolean;
  /** Called when the loop does not need the model any more. */
  close?: () => void;
}

export async function runAgentLoop(input: LoopModel & {
  system: string;
  messages: NonNullable<Parameters<typeof streamText>[0]['messages']>;
  tools: ToolSet;
  stopWhen: NonNullable<Parameters<typeof streamText>[0]['stopWhen']>;
  maxOutputTokens?: number;
  providerOptions?: Parameters<typeof streamText>[0]['providerOptions'];
  toolChoice?: Parameters<typeof streamText>[0]['toolChoice'];
  abortSignal?: AbortSignal;
  /** Drops superseded transient input before a model request, including a retry. */
  compactTransient?: (messages: ModelMessage[]) => ModelMessage[];
  loadInterruptMessages?: () => Promise<ModelMessage[]> | ModelMessage[];
  onChunk?: (chunk: AgentLoopChunk) => PromiseLike<void> | void;
  onStepFinish?: (step: AgentLoopStep, steps: AgentLoopStep[]) => PromiseLike<void> | void;
  detectExternalPause?: () => HumanPause | null;
  /**
   * Returns the model that goes on from the last finished step, or null to give up. Called once,
   * when retries did not help and the step has not produced anything.
   */
  onFailedStep?: (error: unknown) => Promise<LoopModel | null>;
  /** Returns shorter messages that include the finished steps, or null to give up. Called once. */
  onContextLengthExceeded?: (error: ContextLengthExceededError) => Promise<ModelMessage[] | null>;
}): Promise<AgentLoopResult> {
  const steps: AgentLoopStep[] = [];
  const compact = input.compactTransient ?? ((items: ModelMessage[]) => items);
  let messages = compact(sanitizeModelMessages(input.messages));
  let responseMessages: ModelMessage[] = [];
  let stepIsOpen = false;
  let stepCalledTool = false;
  let stepHasOutput = false;
  let stepRetries = 0;
  let contextReduced = false;
  let blind = false;
  let current: LoopModel = input;
  const userStopWhen = input.stopWhen;
  const onChunk = input.onChunk;
  // The SDK builds the messages again at each step and leaves out what an earlier step added.
  const interrupts = new Map<number, ModelMessage[]>();

  // A finished step never changes. Keep this cursor across retries, just like steps.
  let checkedSteps = 0;
  const stopWhen: NonNullable<Parameters<typeof streamText>[0]['stopWhen']> = async (info) => {
    if (input.detectExternalPause?.()) return true;
    while (checkedSteps < steps.length) {
      const step = steps[checkedSteps];
      if (step && (stepPausesRun(step) || stepTerminatesRun(step))) return true;
      checkedSteps++;
    }
    if (typeof userStopWhen === 'function') {
      try {
        // `info` leaves out the steps from before a retry.
        return await (userStopWhen as unknown as (i: unknown) => boolean | Promise<boolean>)({ ...info, steps });
      } catch {
        return false;
      }
    }
    return false;
  };

  const execute = async (): Promise<AgentLoopResult> => {
    let stepBroke = false;
    const result = streamText({
      model: current.model,
      system: input.system,
      messages,
      tools: input.tools,
      stopWhen,
      ...(input.maxOutputTokens !== undefined ? { maxOutputTokens: input.maxOutputTokens } : {}),
      ...(current.temperature !== undefined ? { temperature: current.temperature } : {}),
      ...(input.providerOptions ? { providerOptions: input.providerOptions } : {}),
      ...(input.abortSignal ? { abortSignal: input.abortSignal } : {}),
      ...(input.toolChoice !== undefined ? { toolChoice: input.toolChoice } : {}),
      onChunk: async ({ chunk }) => {
        stepHasOutput = true;
        const delta = chunkDelta(chunk);
        if (!delta) return;
        if (chunk.type === 'text-delta') await onChunk?.({ kind: 'text', delta });
        if (chunk.type === 'reasoning-delta') await onChunk?.({ kind: 'reasoning', delta });
      },
      prepareStep: async ({ stepNumber, messages: nextMessages }) => {
        if (stepNumber === 0) return undefined;
        const pause = input.detectExternalPause?.();
        if (pause) throwHumanPause(pause);
        const loaded = sanitizeModelMessages(await input.loadInterruptMessages?.() ?? []);
        const arrived = blind ? withoutPictures(loaded) : loaded;
        if (arrived.length) {
          const previous = interrupts.get(nextMessages.length);
          if (previous) previous.push(...arrived);
          else interrupts.set(nextMessages.length, arrived);
        }
        if (!interrupts.size) return undefined;
        return { messages: compact(sanitizeModelMessages(withInterrupts(nextMessages, interrupts))) };
      },
      onError: () => {
        stepBroke = true;
      },
      onStepFinish: async (step) => {
        // The SDK also finishes a step that an error cut short.
        if (stepBroke) return;
        const loopStep = step as unknown as AgentLoopStep;
        steps.push(loopStep);
        responseMessages = step.response?.messages ?? [];
        stepHasOutput = false;
        stepRetries = 0;
        const pause = humanPauseFromSteps([loopStep]) ?? input.detectExternalPause?.();
        if (pause) throwHumanPause(pause);
        await input.onStepFinish?.(loopStep, steps);
      },
    });

    for await (const part of result.fullStream) {
      if (part.type === 'start-step') {
        stepIsOpen = true;
        stepCalledTool = false;
      }
      if (part.type === 'tool-call') stepCalledTool = true;
      if (part.type === 'finish-step') stepIsOpen = false;
      if (part.type === 'error') throw part.error;
    }
    const [text, usage, finishReason] = await Promise.all([result.text, result.totalUsage, result.finishReason]);

    const toolResults = steps.flatMap((step) => step.toolResults ?? []);
    const pause = humanPauseFromSteps(steps) ?? input.detectExternalPause?.();
    if (pause) throwHumanPause(pause);
    const normalizedUsage = normalizeStepTokenUsage(steps);
    return {
      text,
      steps,
      toolResults,
      usage: normalizedUsage.totalTokens > 0 ? normalizedUsage : usage,
      finishReason,
    } as unknown as AgentLoopResult;
  };

  /** The messages to go on with after a failure, or null when the run must fail. */
  const recover = async (error: unknown): Promise<ModelMessage[] | null> => {
    if (input.abortSignal?.aborted) return null;
    const classified = classifyModelError(error);
    if (classified instanceof ContextLengthExceededError) {
      if (contextReduced) return null;
      contextReduced = true;
      return (await input.onContextLengthExceeded?.(classified)) ?? null;
    }
    const all = compact(withInterrupts([...messages, ...responseMessages], interrupts));
    if (!blind && !stepHasOutput && /image|vision|multimodal|modalit/i.test(errorText(error)) && all.some((message) => message.role === 'user' && typeof message.content !== 'string' && message.content.some(({ type }) => type === 'image'))) {
      blind = true;
      return withoutPictures(all);
    }
    // A call that failed before the stream opened was already retried by the SDK,
    // and a tool that this step called would run a second time.
    const canRetry = stepIsOpen && !stepCalledTool && stepRetries < MAX_STEP_RETRIES;
    if (canRetry && current.isTransientError?.(error)) {
      stepRetries += 1;
      console.warn('[agent-loop] model stream broke, asking the step again', { retry: stepRetries, error });
      await sleep(STEP_RETRY_DELAY_MS * stepRetries, undefined, { signal: input.abortSignal });
    } else {
      if (stepHasOutput || current !== input) return null;
      const next = await input.onFailedStep?.(error);
      if (!next) return null;
      current.close?.();
      current = next;
      stepRetries = 0;
    }
    return all;
  };

  try {
    for (;;) {
      try {
        return await execute();
      } catch (error) {
        const next = await recover(error);
        if (!next) rethrowClassified(error);
        if (stepIsOpen) await onChunk?.({ kind: 'text', delta: '', restart: true });
        messages = sanitizeModelMessages(next);
        responseMessages = [];
        interrupts.clear();
        stepIsOpen = false;
      }
    }
  } finally {
    current.close?.();
  }
}

function chunkDelta(chunk: unknown): string {
  if (!chunk || typeof chunk !== 'object') return '';
  const record = chunk as Record<string, unknown>;
  return typeof record.delta === 'string'
    ? record.delta
    : typeof record.text === 'string'
      ? record.text
      : '';
}

export interface NormalizedTokenUsage {
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
}

export function normalizeTokenUsage(usage: unknown): NormalizedTokenUsage {
  const value = usage as { inputTokens?: unknown; outputTokens?: unknown; totalTokens?: unknown } | undefined;
  const inputTokens = tokenTotal(value?.inputTokens);
  const outputTokens = tokenTotal(value?.outputTokens);
  const totalTokens = tokenTotal(value?.totalTokens) || inputTokens + outputTokens;
  return { inputTokens, outputTokens, totalTokens };
}

export function normalizeStepTokenUsage(steps: readonly { usage?: unknown }[]): NormalizedTokenUsage {
  let inputTokens = 0;
  let outputTokens = 0;
  for (const step of steps) {
    const usage = normalizeTokenUsage(step.usage);
    if (usage.inputTokens > 0) inputTokens = usage.inputTokens;
    outputTokens += usage.outputTokens;
  }
  return { inputTokens, outputTokens, totalTokens: inputTokens + outputTokens };
}

function tokenTotal(value: unknown): number {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) return Math.floor(value);
  if (value && typeof value === 'object') return tokenTotal((value as { total?: unknown }).total);
  return 0;
}

export function sanitizeModelMessages(messages: readonly ModelMessage[]): ModelMessage[] {
  const out: ModelMessage[] = [];
  let pendingToolCallIds = new Set<string>();

  for (let index = 0; index < messages.length; index++) {
    const message = messages[index];
    if (!message) continue;
    if (message.role === 'assistant') {
      const sanitized = sanitizeAssistantMessage(message, toolResultIdsFor(messages[index + 1]));
      pendingToolCallIds = sanitized ? toolCallIdsFor(sanitized.content) : new Set<string>();
      if (sanitized) out.push(sanitized);
      continue;
    }

    if (message.role === 'tool') {
      const sanitized = sanitizeToolMessage(message, pendingToolCallIds);
      pendingToolCallIds = new Set<string>();
      if (sanitized) out.push(sanitized);
      continue;
    }

    pendingToolCallIds = new Set<string>();
    out.push(message);
  }

  return out;
}

function sanitizeAssistantMessage(
  message: Extract<ModelMessage, { role: 'assistant' }>,
  nextToolResultIds: Set<string>,
): Extract<ModelMessage, { role: 'assistant' }> | null {
  if (!Array.isArray(message.content)) return message;
  const content: AssistantContent = [];
  let changed = false;
  for (const part of message.content) {
    if (isToolCallPart(part) && !nextToolResultIds.has(part.toolCallId)) {
      changed = true;
      continue;
    }
    content.push(part);
  }
  if (!changed) return message;
  if (content.length === 0) return null;
  return { ...message, content };
}

function sanitizeToolMessage(
  message: Extract<ModelMessage, { role: 'tool' }>,
  pendingToolCallIds: Set<string>,
): Extract<ModelMessage, { role: 'tool' }> | null {
  if (!Array.isArray(message.content)) return null;
  if (pendingToolCallIds.size === 0) return null;
  const content: ToolContent = [];
  for (const part of message.content) {
    if (isToolResultPart(part) && pendingToolCallIds.has(part.toolCallId)) content.push(part);
  }
  if (content.length === 0) return null;
  return { ...message, content };
}

function toolResultIdsFor(message: ModelMessage | undefined): Set<string> {
  if (!message || message.role !== 'tool' || !Array.isArray(message.content)) return new Set();
  const ids = new Set<string>();
  for (const part of message.content) {
    if (isToolResultPart(part)) ids.add(part.toolCallId);
  }
  return ids;
}

function toolCallIdsFor(content: Extract<ModelMessage, { role: 'assistant' }>['content']): Set<string> {
  if (!Array.isArray(content)) return new Set();
  const ids = new Set<string>();
  for (const part of content) {
    if (isToolCallPart(part)) ids.add(part.toolCallId);
  }
  return ids;
}

function isToolCallPart(part: unknown): part is { type: 'tool-call'; toolCallId: string } {
  return !!part && typeof part === 'object' &&
    (part as { type?: unknown }).type === 'tool-call' &&
    typeof (part as { toolCallId?: unknown }).toolCallId === 'string';
}

function isToolResultPart(part: unknown): part is { type: 'tool-result'; toolCallId: string } {
  return !!part && typeof part === 'object' &&
    (part as { type?: unknown }).type === 'tool-result' &&
    typeof (part as { toolCallId?: unknown }).toolCallId === 'string';
}
