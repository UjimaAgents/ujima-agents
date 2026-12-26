import { isAgentOnlyThread, type Message } from '@ujima/shared';
import { messageState, type Decisions } from './decisions.js';
import { NotificationService } from './notification.js';
import type { ApiRepository } from './repository-reader.js';

export interface NotificationsDomainInput {
  repo: ApiRepository;
  decisions: Decisions;
}

export interface NotificationsDomainOutput {
  notifications: NotificationService;
}

const NEEDS_PERSON =
  '`newest_message` was just written by an agent. Should it reach the people of the team on their phone now? ' +
  'Yes when it asks a person something, when something failed, is blocked or waits for a person, ' +
  'or when it brings the result that a person asked for. ' +
  'No when it only reports progress, thanks, agrees, or speaks to another agent.';

/** Tells if a message must reach the phone. When no model can decide, every message does. */
export function phoneDecider({ repo, decisions }: NotificationsDomainInput) {
  return async (message: Message): Promise<boolean> => {
    const { organizationId, id, threadId, senderId, senderKind, kind, metadata } = message;
    const members = repo.listMembers(organizationId).filter(({ retiredAt }) => !retiredAt);
    const others = members.filter((member) => member.kind === 'human' && member.id !== senderId);
    const named = others.some((person) => message.mentions.includes(person.id));
    const hidden = metadata?.traceOnly || metadata?.runProgress;
    if (!metadata?.traceOnly && (named || kind === 'system')) return true;
    // No model has to tell that nobody waits for these.
    if (hidden || others.length === 0 || isAgentOnlyThread(threadId, members)) {
      return !(await decisions.canDecide(organizationId));
    }
    // A person who writes to others already had a decision about who answers.
    if (senderKind === 'human') return true;
    return !(await decisions.isClearlyNo(organizationId, id, messageState(repo, message), NEEDS_PERSON));
  };
}

export function createNotificationsDomain(input: NotificationsDomainInput): NotificationsDomainOutput {
  return { notifications: new NotificationService(input.repo, phoneDecider(input)) };
}
