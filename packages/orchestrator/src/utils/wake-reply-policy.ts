import type { ConversationKind, WakeReason } from '@ujima/shared';
import { isOneToOneThread, parseDmThreadId } from '@ujima/shared';

export interface WakeReplyPolicy {
  conversationKind: ConversationKind;
  suppressPassTool: boolean;
  mandatoryReply: boolean;
  scaffoldBlock: string;
}

// How a turn ends. These scaffolds are the only place in the prompt that says
// when to use channel.reply and channel.close. They are part of the cached
// system prompt, so they depend on the kind of thread and never on the wake.
// Do not quote phrases the model could send: models copy quoted examples.
const TURN_START_RULES = [
  '## Ending your turn',
  'Read the <thread-state> block that comes before the request. Its fields are computed from the real channel state, so trust them over your own reading.',
  'If you still need tools or verification, do that work first. Do not call channel.reply or channel.close as your first tool just to reserve a response.',
] as const;

const DM_WAKE_SCAFFOLD = [
  ...TURN_START_RULES,
  'This is a direct message. Every message from your conversation partner is addressed to you, with or without an @mention.',
  'When the work is done, answer with one channel.reply. Write no other text with it.',
  'If <reply-obligation> is optional-backpressure and you have nothing new to say, call channel.close with a note instead.',
].join('\n');

// Agent↔agent DM scaffold: a 1:1 between agents is exactly where the
// self-chatter loop forms, so channel.close is the expected stand-down.
const AGENT_DM_WAKE_SCAFFOLD = [
  ...TURN_START_RULES,
  'This is a direct message thread with ANOTHER AGENT, not a human.',
  'Call channel.reply only when you have new information, a finished result, or a question that moves the work forward.',
  'Otherwise call channel.close with a note at once. That is how the exchange ends.',
].join('\n');

const CHANNEL_WAKE_SCAFFOLD = [
  ...TURN_START_RULES,
  'When the work is done, call exactly one of these tools and write no other text with it:',
  '- channel.reply posts a visible message: an answer, a result, a question or a changed status.',
  '- channel.close ends the turn silently. Use reason "ack" if you were addressed. For any other reason, the note must name a fact from <thread-state>.',
  'Use the first rule that fits:',
  '1. The last message only acknowledges your work and asks nothing: close, even if it mentions you.',
  '2. <reply-obligation> is optional-backpressure: agents have woken each other many times, so a reply is optional. Reply only if it is useful to the reader. Otherwise close.',
  // Agents closed with out_of_scope when a person named them. The person saw no answer at all.
  '3. <you-explicitly-addressed> or <you-implicitly-addressed> is true: reply. If the topic is outside your role, reply with one line that names a better teammate. Close only if you have no real content to add; repeating the message in other words is not a reply.',
  '4. You are not addressed: give a brief response to a general greeting or a general question to the channel, and reply when your role lets you add something concrete. Otherwise close.',
].join('\n');

export const ANTI_MIRROR_SCAFFOLD_LINE =
  'IMPORTANT — anti-mirror rule: Do NOT paraphrase the previous message. If your intended reply restates what the previous turn already said, differs only by swapping names, or amounts to "noted / understood / I will await", call channel.close with reason "ack". Filler acknowledgements waste team attention and trigger redundant wakes.';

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
  wakeReason?: WakeReason | null;
  /**
   * Set by callers when the DM peer is another agent. Human DMs keep
   * the mandatory-reply contract; agent DMs can close silently.
   */
  dmPeerIsAgent?: boolean;
}): WakeReplyPolicy {
  const conversationKind: ConversationKind = isOneToOneThread(input.threadId) ? 'dm' : 'channel';
  const mandatoryReply = input.wakeReason === 'mention';
  const isAgentDm = conversationKind === 'dm' && input.dmPeerIsAgent === true;
  const suppressPassTool =
    mandatoryReply ||
    (conversationKind === 'dm' && !isAgentDm && input.wakeReason !== 'channel-read');

  const dmScaffold = isAgentDm ? AGENT_DM_WAKE_SCAFFOLD : DM_WAKE_SCAFFOLD;
  const scaffoldBlock = conversationKind === 'dm' ? dmScaffold : CHANNEL_WAKE_SCAFFOLD;

  return {
    conversationKind,
    suppressPassTool,
    mandatoryReply,
    scaffoldBlock,
  };
}

export function buildPassDenialReason(
  policy: Pick<WakeReplyPolicy, 'mandatoryReply' | 'conversationKind'>,
): string {
  if (policy.mandatoryReply) {
    return 'mandatory-reply: you were @mentioned. Reply via channel.reply or silently close with channel.close reason "ack".';
  }
  return 'direct-message: silent stand-down is not allowed in a human 1:1 DM. Reply via channel.reply.';
}

export function filterToolsForWakeReplyPolicy(
  toolIds: readonly string[],
  policy: Pick<WakeReplyPolicy, 'suppressPassTool' | 'conversationKind'>,
): string[] {
  return toolIds.filter((toolId) => {
    // Keep channel-originated conversations IN the channel. An agent
    // woken by channel activity has no `channel.dm` in its palette, so
    // it can only reply on the shared surface where the team can see
    // it — it cannot peel a teammate (or a human) into a siloed 1:1.
    // DMs remain reachable on DM wakes.
    if (policy.conversationKind === 'channel' && toolId === 'channel.dm') {
      return false;
    }
    return true;
  });
}
