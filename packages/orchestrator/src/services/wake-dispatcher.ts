import {
  AGENT_KIND,
  SocketEventNames,
  isAgentOnlyThread,
  type AgentOnlyMember,
  type Channel,
  type Message,
  type MessageMention,
  type MessageTakenBy,
  type WakeReason,
  type WakeSuppressedReason,
} from '@ujima/shared';
import { NoDecisionError } from './decisions.js';
import { isVacuousAck } from './mirror-guard.js';
import type { RealtimeService } from './context.js';
import { normalizeToDottedToolName } from './run-reply-guard.js';

/**
 * Wake-related member data needed from the repo.
 */
export interface WakeDispatcherRepo {
  getMember(
    organizationId: string,
    memberId: string,
  ): { id: string; name: string; kind?: string; retiredAt?: string | null } | null;
  getChannelMemberMode(
    organizationId: string,
    channelId: string,
    memberId: string,
  ): 'muted' | 'temp_disable' | 'passive' | 'active' | null | undefined;
  listMembers(
    organizationId: string,
  ): { id: string; kind?: string; retiredAt?: string | null }[];
  getChannel(
    organizationId: string,
    channelId: string,
  ): { memberIds: string[]; kind?: string } | null;
}

export const WAKEABLE_AGENT_DM_TERMINATORS = new Set([
  'message',
  'channel.reply',
  'channel.post',
  'channel.handoff',
]);

export interface WakeDispatcherDeps {
  repo: WakeDispatcherRepo;
  realtime: RealtimeService;
  /** Picks who answers, the best agent first. Null when no model can decide. */
  decide?: (message: Message, agentIds: string[]) => Promise<string[] | null>;
  /** The idle agents, when a message starts larger work for the team. Each of them then reads it and judges for itself. */
  volunteers?: (message: Message, agentIds: string[]) => Promise<string[]>;
  onTaken?: (message: Message, takenBy: MessageTakenBy) => void;
  onVolunteers?: (message: Message, memberIds: string[]) => void;
  onMemberAlerted?: (input: {
    organizationId: string;
    memberId: string;
    channelId?: string;
    threadId: string;
    messageId: string;
    byMemberId: string;
    reason: string;
    wakeReason: WakeReason;
  }) => Promise<void> | void;
}

/**
 * Owns wake/alert decision logic:
 * - Which members to wake (mention, DM, channel-read)
 * - Member mode checks (muted, passive, retired)
 * - Wake-suppressed realtime events
 *
 * Does NOT own:
 * - The budget of agent-started turns (that's checked where a wake starts its run)
 * - Message persistence or realtime emit for messages (that's MessageWriter)
 * - Conversation compaction logic
 */
export class WakeDispatcher {
  constructor(private readonly deps: WakeDispatcherDeps) {}

  /**
   * Alert members who were @-mentioned in a message.
   */
  async alertMentionedMembers(
    message: Message,
    mentions: MessageMention[],
    channel: Channel | null,
  ): Promise<void> {
    const { repo } = this.deps;
    const seen = new Set<string>();
    const fanout: Promise<void>[] = [];

    for (const mention of mentions) {
      if (seen.has(mention.memberId)) continue;
      seen.add(mention.memberId);
      if (mention.memberId === message.senderId) continue;

      const member = repo.getMember(message.organizationId, mention.memberId);
      if (!member || member.kind !== AGENT_KIND || member.retiredAt) continue;

      // Muted/temp_disable agents don't wake even on @mention
      if (channel) {
        const memberMode = repo.getChannelMemberMode(
          message.organizationId,
          channel.id,
          member.id,
        );
        if (memberMode === 'muted' || memberMode === 'temp_disable') continue;
      }

      // Scoped channel member check
      if (channel) {
        if (channel.kind === 'self') continue;
        if (channel.memberIds.length > 0 && !channel.memberIds.includes(member.id)) continue;
      }

      fanout.push(this.alertMember(message, member.id, channel, 'mention'));
    }

    await Promise.all(fanout);
  }

  /**
   * Alert channel readers when a human posts to a public channel without
   * addressing an agent. A mention names who should answer, so nobody else wakes.
   * When a model can decide, only the agents wake that should answer, and a
   * message of an agent can wake its colleagues too.
   */
  async alertChannelReaders(
    message: Message,
    channel: Channel | null,
    mentions: MessageMention[],
  ): Promise<void> {
    const { repo } = this.deps;
    if (!channel || (channel.kind !== 'general' && channel.kind !== 'group')) return;
    if (message.kind === 'system' || message.senderId === 'system') return;
    if (message.senderKind !== 'human' && (!this.deps.decide || isVacuousAck(message.content))) return;

    const addressesAnAgent = mentions.some((mention) => {
      const member = repo.getMember(message.organizationId, mention.memberId);
      return member?.kind === AGENT_KIND && !member.retiredAt;
    });
    // A mention names who answers. Only volunteers can still wake.
    const volunteers = channel.volunteers && message.senderKind === 'human' ? this.deps.volunteers : undefined;
    if (addressesAnAgent && !volunteers) return;

    const candidates =
      channel.memberIds.length === 0
        ? repo.listMembers(message.organizationId)
        : channel.memberIds
            .map((memberId) => repo.getMember(message.organizationId, memberId))
            .filter((member): member is NonNullable<typeof member> => member !== null);

    const ready: string[] = [];
    for (const member of candidates) {
      if (member.kind !== AGENT_KIND) {
        this.emitWakeSuppressed(message, channel, member.id, 'non-agent-member');
        continue;
      }
      if (member.retiredAt) {
        this.emitWakeSuppressed(message, channel, member.id, 'retired');
        continue;
      }
      if (member.id === message.senderId) {
        this.emitWakeSuppressed(message, channel, member.id, 'sender-self');
        continue;
      }
      const memberMode = repo.getChannelMemberMode(
        message.organizationId,
        channel.id,
        member.id,
      );
      if (memberMode === 'muted' || memberMode === 'temp_disable') {
        this.emitWakeSuppressed(message, channel, member.id, 'mode-blocked');
        continue;
      }
      if (memberMode === 'passive') {
        this.emitWakeSuppressed(message, channel, member.id, 'mode-passive');
        continue;
      }
      if (!mentions.some((mention) => mention.memberId === member.id)) ready.push(member.id);
    }
    // Both ask about the same message at once, so one request to the model carries both.
    const [answers, willing]: [string[], string[]] = await Promise.all([
      addressesAnAgent ? [] : this.chooseAnswers(message, ready),
      volunteers?.(message, ready).catch(() => []) ?? [],
    ]);
    const unasked = willing.filter((memberId) => ready.includes(memberId) && !answers.includes(memberId));
    if (unasked.length) this.deps.onVolunteers?.(message, unasked);
    const chosen = [...answers, ...unasked];
    await Promise.all(
      ready.map((memberId) =>
        chosen.includes(memberId)
          ? this.alertMember(message, memberId, channel, 'channel-read')
          : this.emitWakeSuppressed(message, channel, memberId, 'not-chosen'),
      ),
    );
  }

  /** Without a decision every agent answers a person, and no agent answers an agent. */
  private async chooseAnswers(message: Message, ready: string[]): Promise<string[]> {
    const fromPerson = message.senderKind === 'human';
    if (ready.length === 0 || (fromPerson && ready.length === 1)) return ready;
    try {
      const memberIds = await this.deps.decide?.(message, ready);
      if (!memberIds) return fromPerson ? ready : [];
      if (memberIds.length) this.deps.onTaken?.(message, { memberIds });
      return memberIds;
    } catch (error) {
      if (!(error instanceof NoDecisionError)) console.error('wake: decision failed', error);
      if (!fromPerson) return [];
      const problem = error instanceof NoDecisionError ? error.message : 'The decision failed.';
      this.deps.onTaken?.(message, { memberIds: ready, problem });
      return ready;
    }
  }

  /**
   * Alert DM participants (when they weren't already @-mentioned).
   */
  async alertDirectMessageParticipants(
    message: Message,
    channel: Channel | null,
  ): Promise<void> {
    const { repo } = this.deps;
    if (!channel || channel.kind !== 'dm') return;

    const recipients = channel.memberIds.filter(
      (memberId) => memberId !== message.senderId,
    );

    await Promise.all(
      recipients.map(async (recipientId) => {
        const memberMode = repo.getChannelMemberMode(
          message.organizationId,
          channel.id,
          recipientId,
        );
        if (memberMode === 'muted' || memberMode === 'temp_disable') return;

        try {
          await this.alertMember(message, recipientId, channel, 'dm');
        } catch (error) {
          console.warn('DM participant alert failed', {
            organizationId: message.organizationId,
            messageId: message.id,
            recipientId,
            error,
          });
        }
      }),
    );
  }

  shouldSuppressDmWake(message: Message, channel: Channel | null): boolean {
    if (!channel || channel.kind !== 'dm') return false;
    if (message.kind !== AGENT_KIND) return false;
    const members = channel.memberIds
      .map((id) => this.deps.repo.getMember(message.organizationId, id))
      .filter((member) => member != null)
      .map((member) => ({ id: member.id, kind: member.kind }));
    if (!isAgentOnlyThread(message.threadId, members as readonly AgentOnlyMember[])) return false;
    const handoff = (
      message.metadata as { handoff?: { complete?: boolean } } | undefined
    )?.handoff;
    if (handoff?.complete === true || isVacuousAck(message.content)) return true;
    if (message.toolCalls.length === 0) return message.content.trim().length === 0;
    return !message.toolCalls.some((call) =>
      WAKEABLE_AGENT_DM_TERMINATORS.has(normalizeToDottedToolName(call.toolName)),
    );
  }

  /** Fire-and-forget: logs on failure instead of unhandled rejection. */
  fanout(label: string, promise: Promise<unknown>): void {
    promise.catch((error) => {
      console.error(
        `wake: ${label} failed`,
        error instanceof Error ? error.stack ?? error.message : String(error),
      );
    });
  }

  private emitWakeSuppressed(
    message: Message,
    channel: Channel | null,
    memberId: string,
    reason: WakeSuppressedReason,
  ): void {
    this.deps.realtime.emit(
      SocketEventNames.wakeSuppressed,
      {
        organizationId: message.organizationId,
        channelId: channel?.id,
        threadId: message.threadId,
        memberId,
        messageId: message.id,
        reason,
        occurredAt: new Date().toISOString(),
      },
    );
  }

  async alertMember(
    message: Message,
    memberId: string,
    channel: Channel | null,
    reason: WakeReason | string,
  ): Promise<void> {
    const member = this.deps.repo.getMember(
      message.organizationId,
      memberId,
    );
    if (!member || member.kind !== 'agent' || member.retiredAt) return;

    const wakeReason: WakeReason =
      reason === 'mention' ||
      reason === 'dm' ||
      reason === 'channel-read' ||
      reason === 'handoff' ||
      reason === 'parent-thread'
        ? reason
        : 'mention';

    this.deps.realtime.emit(
      SocketEventNames.memberAlerted,
      {
        organizationId: message.organizationId,
        memberId: member.id,
        channelId: channel?.id,
        threadId: message.threadId,
        messageId: message.id,
        byMemberId: message.senderId,
        reason: String(reason),
      },
    );

    await this.deps.onMemberAlerted?.({
      organizationId: message.organizationId,
      memberId: member.id,
      channelId: channel?.id,
      threadId: message.threadId,
      messageId: message.id,
      byMemberId: message.senderId,
      reason: String(reason),
      wakeReason,
    });
  }
}
