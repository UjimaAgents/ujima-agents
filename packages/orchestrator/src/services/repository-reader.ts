import type { Repository } from '@ujima/runtime-core';

/** What services may call. A plain object can stand in for it in tests, unlike the class with its private fields. */
export type ApiRepository = Pick<Repository, keyof Repository>;

// ── Narrow port types ─────────────────────────────────────────────
// Each picks only the methods its domain needs from ApiRepository.
// Services should migrate from ApiRepository to the narrowest port.

export type RunStore = Pick<
  ApiRepository,
  | 'saveRun'
  | 'getRun'
  | 'listRuns'
  | 'listActiveRuns'
  | 'listThreadRuns'
  | 'saveRunStep'
  | 'listRunSteps'
  | 'findActiveRunForMemberThread'
>;

export type MemberStore = Pick<
  ApiRepository,
  | 'getOrganization'
  | 'listOrganizations'
  | 'saveOrganization'
  | 'saveWorkspaceSetting'
  | 'getWorkspaceSetting'
  | 'deleteWorkspaceSetting'
  | 'saveMember'
  | 'saveWorkspaceMember'
  | 'getMember'
  | 'listMembers'
  | 'getWorkspaceMember'
  | 'listWorkspaceMembers'
  | 'saveSpirit'
  | 'getSpirit'
  | 'getSpiritByTriple'
  | 'getSpiritByRunId'
  | 'listActiveSpiritsForMember'
  | 'listSpiritsForSession'
  | 'getTaskSession'
>;

export type MessageStore = Pick<
  ApiRepository,
  | 'saveMessage'
  | 'updateMessage'
  | 'getMessage'
  | 'findMessageByClientId'
  | 'getLatestHumanMessageInThread'
  | 'listMessages'
  | 'listChannelMessages'
  | 'listUncompactedMessages'
  | 'searchChannelMessages'
  | 'countMessagesSince'
  | 'countUncompactedMessageChars'
  | 'replaceMessageMentions'
  | 'getThread'
  | 'ensureThread'
  | 'getAttachment'
  | 'listMessageAttachments'
  | 'saveAttachment'
  | 'deleteAttachment'
  | 'linkAttachmentsToMessage'
>;

export type ChannelStore = Pick<
  ApiRepository,
  | 'saveChannel'
  | 'getChannel'
  | 'listAllChannels'
  | 'listChannels'
  | 'setChannelMembers'
  | 'deleteChannel'
  | 'setChannelMemberMode'
  | 'getChannelMemberMode'
  | 'listChannelMemberModes'
  | 'listChannelMemberModesForChannel'
  | 'deleteChannelMemberMode'
>;

/**
 * Everything ConversationService (plus its MentionResolver, WakeDispatcher,
 * and compaction collaborators) reads or writes. Services should take this
 * slice instead of the full ApiRepository.
 */
export type ConversationStore = Pick<
  ApiRepository,
  | 'ensureThread'
  | 'findMessageByClientId'
  | 'getAttachment'
  | 'getChannel'
  | 'getChannelMemberMode'
  | 'getMember'
  | 'getMessage'
  | 'getOrganization'
  | 'getRun'
  | 'getThread'
  | 'linkAttachmentsToMessage'
  | 'listAllChannels'
  | 'listChannelMessages'
  | 'listChannels'
  | 'listMembers'
  | 'listMessageAttachments'
  | 'listMessages'
  | 'replaceMessageMentions'
  | 'saveChannel'
  | 'saveMessage'
  | 'saveRun'
  | 'searchChannelMessages'
  | 'setChannelMembers'
  | 'updateMessage'
  | 'countUncompactedMessageChars'
  | 'listRunSteps'
>;

/** Persistence boundary for one Agent turn. Keep the turn off ApiRepository. */
export type AgentTurnStore = RunStore &
  MemberStore &
  MessageStore &
  ChannelStore &
  Pick<
    ApiRepository,
    | 'getInteractiveQuestion'
    | 'recordProceduresApplied'
    | 'listOrganizationSkillInstalls'
    | 'listPendingApprovals'
  >;
