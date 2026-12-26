import type { Message } from '@ujima/shared';
import { needsOwnRun } from '../utils/interrupt-loader.js';
import { messageState, type Decisions } from './decisions.js';
import type { PendingThreadAlert } from './pending-member-alerts.js';
import type { ApiRepository } from './repository-reader.js';

/** True for a message of a person that only says "stop". No model has to read that. */
export function isStopRequest(
  repo: { getMember(organizationId: string, memberId: string): { name: string } | null },
  message: Message,
): boolean {
  if (message.senderKind !== 'human') return false;
  const text = message.mentions.reduce(
    (rest, id) => rest.replaceAll(`@${repo.getMember(message.organizationId, id)?.name ?? id}`, ' '),
    message.content,
  );
  return /^[\s,]*(please\s+)?stop(\s+(it|now|please|working))?[\s.!]*$/i.test(text);
}

const readNow = (name: string) =>
  `${name} is still at work on \`work_of_${name}\`, and a person just wrote \`newest_message\`. ` +
  `Should ${name} read it before that work is done? ` +
  `Yes when it stops, changes, corrects or adds to that work, asks about it, answers ${name}, or is urgent. ` +
  'No only when it is a separate request that can wait until that work is done.';

/**
 * A working agent reads new messages before its next step. This finds the ones that can wait, so that each
 * gets a run of its own afterwards. The agent works on meanwhile and does not wait for the decision.
 */
export function interjectionDecider(
  repo: ApiRepository,
  decisions: Decisions,
  holdMessage: (organizationId: string, runId: string, messageId: string) => void,
) {
  return async ({ organizationId, memberId, threadId, messageId }: PendingThreadAlert): Promise<void> => {
    const message = repo.getMessage(organizationId, messageId);
    // `takenBy` means that a model already decided about this message.
    if (message?.senderKind !== 'human' || message.metadata?.takenBy || needsOwnRun(message)) return;
    const run = repo.findActiveRunForMemberThread(organizationId, memberId, threadId);
    const work = run?.sourceMessageId ? repo.getMessage(organizationId, run.sourceMessageId) : null;
    if (run?.status !== 'running' || !work) return;
    const name = repo.getMember(organizationId, memberId)?.name ?? memberId;
    const state = { ...messageState(repo, message), [`work_of_${name}`]: work.content.slice(0, 2_000) };
    if (await decisions.isClearlyNo(organizationId, messageId, state, readNow(name))) {
      holdMessage(organizationId, run.id, messageId);
    }
  };
}
