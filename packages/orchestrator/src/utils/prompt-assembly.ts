import type { ModelMessage } from 'ai';
import { PROMPT_CACHE_BOUNDARY } from '@ujima/llm';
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
  speakerNames?: ReadonlyMap<string, string>;
}): ModelMessage[] {
  const { currentMemberId, speakerNames } = input;
  const knownToolCallIds = extractToolCallIdsFromMessages(input.historyMessages);
  const timeline = [
    ...input.historyMessages.map((message) => ({
      // A summary covers what came before every message that is still here.
      createdAt: isCompactionSummarySystemMessage(message) ? '' : message.createdAt,
      id: message.id,
      messages: toModelMessages([message], currentMemberId, { speakerNames }),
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
  // The next turn sends the history again, but not the runtime context that
  // follows it. So the context comes after the marker and before the request.
  const lastHistoryMessage = out.at(-1);
  if (lastHistoryMessage) out[out.length - 1] = { ...lastHistoryMessage, providerOptions: PROMPT_CACHE_BOUNDARY };
  if (input.contextMessages?.length) out.push(...input.contextMessages);
  if (input.currentRequestMessage?.kind === 'system') {
    // Schedules, goal tasks and delegate results wake an agent with a system
    // message. The history leaves those out, but here it is the request.
    out.push({ role: 'user', content: `From Ujima (system):\n${input.currentRequestMessage.content}` });
  } else if (input.currentRequestMessage) {
    out.push(...toModelMessages([input.currentRequestMessage], currentMemberId, { speakerNames }));
  } else if (input.currentRequest) {
    out.push(input.currentRequest);
  }
  return out;
}
