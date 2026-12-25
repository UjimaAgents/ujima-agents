import type { ModelMessage } from 'ai';
import type { Message, RunStep } from '@ujima/shared';
import { isCompactionSummarySystemMessage } from '../services/conversation-summary.js';
import { sortByCreatedAt } from './message-sort.js';
import { toModelMessages } from './to-model-messages.js';
import { completedRunSteps, extractToolCallIdsFromMessages, runStepsToModelMessages } from './run-transcript.js';

export function buildPromptMessages(input: {
  historyMessages: readonly Message[];
  currentMemberId: string;
  runSteps?: readonly RunStep[];
  contextMessages?: readonly ModelMessage[];
  currentRequestMessage?: Message | null;
  currentRequest?: ModelMessage;
  includeReasoning?: boolean;
  speakerNames?: ReadonlyMap<string, string>;
}): ModelMessage[] {
  const { currentMemberId, includeReasoning, speakerNames } = input;
  const knownToolCallIds = extractToolCallIdsFromMessages(input.historyMessages);
  const timeline = [
    ...input.historyMessages.map((message) => ({
      // A summary covers what came before every message that is still here.
      createdAt: isCompactionSummarySystemMessage(message) ? '' : message.createdAt,
      id: message.id,
      messages: toModelMessages([message], currentMemberId, { includeReasoning, speakerNames }),
    })),
    ...sortByCreatedAt(
      completedRunSteps(input.runSteps ?? [])
        .filter((step) => !knownToolCallIds.has(step.toolCallId))
        .map((step) => ({
          createdAt: step.createdAt,
          id: step.id,
          messages: runStepsToModelMessages([step]),
        })),
    ),
  ].sort((left, right) => {
    const byTime = left.createdAt.localeCompare(right.createdAt);
    return byTime !== 0 ? byTime : left.id.localeCompare(right.id);
  });

  const out = timeline.flatMap((entry) => entry.messages);
  // Ephemeral runtime context belongs after the stable transcript prefix and
  // before the fresh source request.
  if (input.contextMessages?.length) out.push(...input.contextMessages);
  if (input.currentRequestMessage) {
    out.push(
      ...toModelMessages([input.currentRequestMessage], currentMemberId, { includeReasoning, speakerNames }),
    );
  } else if (input.currentRequest) {
    out.push(input.currentRequest);
  }
  return out;
}
