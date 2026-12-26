import type { Message } from '@ujima/shared';
import type { ModelMessage } from 'ai';
import type { ApiRepository } from '../services/repository-reader.js';
import { isDelegateMessage } from '../services/run-reply-guard.js';
import { speakerNames, toModelMessages } from './to-model-messages.js';

/** The prompt of these depends on the message that started the run. */
export function needsOwnRun(message: Message): boolean {
  return isDelegateMessage(message) || !!message.metadata?.goalMode || !!message.metadata?.scheduleMode;
}

/**
 * Takes the messages that arrived for a running agent out of its wake queue.
 * A message that stays in the queue starts a run of its own after this one.
 */
export function takeInterruptMessages(input: {
  repo: Pick<ApiRepository, 'getMessage' | 'listMembers' | 'listPendingWakeIntents' | 'markWakeIntentDropped'>;
  organizationId: string;
  threadId: string;
  agentId: string;
  promptMessageIds: ReadonlySet<string>;
  /** Messages that wait until this run has ended. */
  heldMessageIds?: ReadonlySet<string>;
}): ModelMessage[] {
  const { repo, organizationId, agentId } = input;
  let names: ReadonlyMap<string, string> | undefined;
  return repo.listPendingWakeIntents(organizationId, input.threadId, agentId).flatMap((intent) => {
    if (intent.memberId !== agentId) return [];
    const message = repo.getMessage(organizationId, intent.messageId);
    if (!message || needsOwnRun(message)) return [];
    if (input.heldMessageIds?.has(message.id) && !input.promptMessageIds.has(message.id)) return [];
    names ??= speakerNames(repo, organizationId);
    const modelMessages = toModelMessages([message], agentId, { speakerNames: names });
    if (!modelMessages.length) return [];
    repo.markWakeIntentDropped(organizationId, intent.id);
    return input.promptMessageIds.has(message.id) ? [] : modelMessages;
  });
}
