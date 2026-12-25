import type { Message, MessageToolCall, RunStep } from '@ujima/shared';
import type { ModelMessage } from 'ai';
import { toModelToolName } from '../tools/names.js';
import { sortByCreatedAt } from './message-sort.js';
import {
  buildAssistantToolRoundMessages,
  resolveToolCallPayload,
  type ToolRoundCall,
} from './model-tool-round.js';

export { resolveToolCallPayload, toToolResultOutput } from './model-tool-round.js';
export { sanitizeModelMessages } from '@ujima/agent-core';

export function extractToolCallIdsFromMessages(messages: readonly Message[]): Set<string> {
  const ids = new Set<string>();
  for (const message of messages) {
    for (const call of message.toolCalls) {
      if (call.toolCallId && call.result !== undefined && !isPendingToolResult(call.result)) {
        ids.add(call.toolCallId);
      }
    }
  }
  return ids;
}

/**
 * What this tool call waits for, when a person must answer before it can finish.
 * The result of a delegate that waits for a person has the same status, but no
 * id: that call is finished, and must not run again.
 */
export function pendingToolStatus(result: unknown): 'waiting_for_approval' | 'waiting_for_input' | undefined {
  const { status, approvalId, questionId } = (result ?? {}) as Record<string, unknown>;
  if (status === 'waiting_for_approval' && typeof approvalId === 'string') return status;
  if (status === 'waiting_for_input' && typeof questionId === 'string') return status;
  return undefined;
}

export function isPendingToolResult(result: unknown): boolean {
  return pendingToolStatus(result) !== undefined;
}

export function completedRunSteps(steps: readonly RunStep[]): RunStep[] {
  const byCall = new Map<string, RunStep>();
  for (const step of sortByCreatedAt(steps)) {
    if (step.output === undefined || isPendingToolResult(step.output)) continue;
    byCall.set(step.toolCallId, step);
  }
  return sortByCreatedAt([...byCall.values()]);
}

const COMPACT_VALUE_MAX_CHARS = 2_000;

/** One line of text for a tool value, with the middle of a long value left out. */
export function compactValue(value: unknown): string {
  const text = typeof value === 'string' ? value : JSON.stringify(value) ?? '';
  const normalized = text.replace(/\s+/g, ' ').trim();
  if (normalized.length <= COMPACT_VALUE_MAX_CHARS) return normalized;
  const half = COMPACT_VALUE_MAX_CHARS / 2;
  return `${normalized.slice(0, half)} … ${normalized.slice(-half)}`;
}

/** The start and end of a long tool output. A short output stays as it is. */
export function shortenToolOutput(output: unknown): unknown {
  const text = compactValue(output);
  return text.length > COMPACT_VALUE_MAX_CHARS ? text : output;
}

/** A step stores the path of a file tool beside its input. The model must see it again as an argument. */
function stepArguments(step: RunStep): RunStep['input'] {
  const name = { file: 'file_path', folder: 'path' }[step.resourceType as string];
  return name && step.resourcePath ? { [name]: step.resourcePath, ...step.input } : step.input;
}

export function runStepsToModelMessages(steps: readonly RunStep[]): ModelMessage[] {
  return completedRunSteps(steps).flatMap((step) => {
    const call: ToolRoundCall = {
      toolCallId: step.toolCallId,
      toolName: toModelToolName(step.toolId),
      args: stepArguments(step),
      result: step.output,
      isError: step.status !== 'ok',
    };
    return buildAssistantToolRoundMessages({
      toolCalls: [call],
      splitPerCall: true,
    });
  });
}

export function messageToolCallsToModelMessages(
  text: string | undefined,
  toolCalls: readonly MessageToolCall[],
  shortened: boolean,
): ModelMessage[] {
  const resolved = toolCalls.map((call) => {
    const payload = resolveToolCallPayload(call);
    return {
      toolCallId: call.toolCallId,
      toolName: call.toolName,
      args: payload.args,
      result: shortened ? shortenToolOutput(payload.result) : payload.result,
      isError: payload.isError,
    };
  });
  return buildAssistantToolRoundMessages({
    text,
    toolCalls: resolved,
  });
}
