import type { ConversationKind } from '@ujima/shared';
import { isOneToOneThread, parseDmThreadId } from '@ujima/shared';

export interface WakeReplyPolicy {
  conversationKind: ConversationKind;
  scaffoldBlock: string;
}

// How a turn ends. These scaffolds are the only place in the prompt that says
// when to use channel.reply and message.react. They are part of the cached
// system prompt, so they depend on the kind of thread and never on the wake.
// Do not quote phrases the model could send: models copy quoted examples.
const TURN_START_RULES = [
  '## Ending your turn',
  'Read the <thread-state> block that comes before the request. Its fields are computed from the real channel state, so trust them over your own reading.',
  'If you still need tools or verification, do that work first. Do not call channel.reply or message.react as your first tool just to reserve a response.',
] as const;

const DM_WAKE_SCAFFOLD = [
  ...TURN_START_RULES,
  'This is a direct message. Every message from your conversation partner is addressed to you, with or without an @mention.',
  'When the work is done, answer with one channel.reply. Write no other text with it.',
  'If you have nothing new to say (thanks, FYI, already covered), call message.react with any emoji that fits instead.',
].join('\n');

// Agent↔agent DM scaffold: a 1:1 between agents is exactly where the
// self-chatter loop forms, so a reaction is the expected way out.
const AGENT_DM_WAKE_SCAFFOLD = [
  ...TURN_START_RULES,
  'This is a direct message thread with ANOTHER AGENT, not a human.',
  'Call channel.reply only when you have new information, a finished result, or a question that moves the work forward.',
  'Otherwise call message.react at once, with any emoji that fits. That is how the exchange ends.',
].join('\n');

const CHANNEL_WAKE_SCAFFOLD = [
  ...TURN_START_RULES,
  'When the work is done, call exactly one of these tools and write no other text with it:',
  '- channel.reply posts a visible message: an answer, a result, a question or a changed status.',
  '- message.react puts an emoji on the message instead of a reply. Choose any emoji that fits. Use it when you have nothing new to add: thanks, FYI, or a point already covered.',
  'If the person asks for a reaction, use message.react with the requested emoji or emotion. When everyone is asked, add your own reaction even if others already reacted.',
  'Use the first rule that fits:',
  '1. The last message only acknowledges your work and asks nothing: react, even if it mentions you.',
  '2. <reply-obligation> is optional-backpressure: agents have woken each other many times, so a reply is optional. Reply only if it is useful to the reader. Otherwise react.',
  // Agents stayed silent when a person named them. The person saw no answer at all.
  '3. <you-explicitly-addressed> or <you-implicitly-addressed> is true: reply. If the topic is outside your role, reply with one line that names a better teammate. React only if you have no real content to add; repeating the message in other words is not a reply.',
  '4. You are not addressed: give a brief response to a general greeting or a general question to the channel, and reply when your role lets you add something concrete. Otherwise react.',
].join('\n');

export const ANTI_MIRROR_SCAFFOLD_LINE =
  'IMPORTANT — anti-mirror rule: Do NOT paraphrase the previous message. If your intended reply restates what the previous turn already said, differs only by swapping names, or amounts to "noted / understood / I will await", call message.react instead. Filler acknowledgements waste team attention and trigger redundant wakes.';

/**
 * True when both participants of a 1:1 DM thread are agents. For a
 * pairwise DM "the peer is an agent" is equivalent to "both
 * participants are agents" (the acting member is always an agent on a
 * wake run), so this needs no self-member id. `isAgentMember` is the
 * caller's roster lookup — `repo.getMember(id)?.kind === 'agent'` on
 * the run paths, `team.agents` membership in the policy gate.
 */
export function isAgentOnlyDmThread(
  threadId: string,
  isAgentMember: (memberId: string) => boolean,
): boolean {
  const parsed = parseDmThreadId(threadId);
  if (!parsed) return false;
  return isAgentMember(parsed.participantA) && isAgentMember(parsed.participantB);
}

export function resolveWakeReplyPolicy(input: {
  threadId: string;
  /** Set by callers when the DM peer is another agent. */
  dmPeerIsAgent?: boolean;
}): WakeReplyPolicy {
  const conversationKind: ConversationKind = isOneToOneThread(input.threadId) ? 'dm' : 'channel';
  const dmScaffold = input.dmPeerIsAgent === true ? AGENT_DM_WAKE_SCAFFOLD : DM_WAKE_SCAFFOLD;
  const scaffoldBlock = conversationKind === 'dm' ? dmScaffold : CHANNEL_WAKE_SCAFFOLD;

  return { conversationKind, scaffoldBlock };
}
