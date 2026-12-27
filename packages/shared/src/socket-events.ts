import { z } from 'zod';
import {
  ApprovalRequestSchema,
  CallRecordSchema,
  ChannelSchema,
  IdSchema,
  MessageReactionSchema,
  MessageTakenBySchema,
  MessageSchema,
  RunStateSchema,
  TimestampSchema,
  ToolCallSchema,
  ToolResultSchema,
} from './org-schemas.js';
import {
  WorkflowNodeRunSchema,
  WorkflowRunSchema,
} from './workflows.js';

interface InThread {
  threadId?: string;
}

/** The conversation an event belongs to. Events name it in different places. */
export function eventThreadId(payload: unknown): string | undefined {
  const event = payload as InThread & { message?: InThread; run?: InThread; approval?: InThread };
  return event.threadId ?? event.message?.threadId ?? event.run?.threadId ?? event.approval?.threadId;
}

export const SocketEventNames = Object.freeze({
  channelMessage: 'channel:message',
  threadMessage: 'thread:message',
  dmMessage: 'dm:message',
  messageReaction: 'message:reaction',
  messageTaken: 'message:taken',
  callUpdated: 'call:updated',
  approvalRequested: 'approval:requested',
  approvalResolved: 'approval:resolved',
  runStarted: 'run:started',
  runUpdated: 'run:updated',
  runCompleted: 'run:completed',
  workflowRunUpdated: 'workflow:run_updated',
  workflowNodeUpdated: 'workflow:node_updated',
  runChunk: 'run:chunk',
  runTokens: 'run:tokens',
  memberAlerted: 'member.alerted',
  memberAlertFailed: 'member.alert_failed',
  memberMustReplyFailed: 'member.must_reply_failed',
  channelArchived: 'channel.archived',
  toolCalled: 'tool:called',
  toolResult: 'tool:result',
  wakeSuppressed: 'wake:suppressed',
  runSilentCompletion: 'run:silent_completion',
  runEmptyCompletion: 'run:empty_completion',
  mirrorSuppressed: 'agent:mirror_suppressed',
});

export type SocketEventName = (typeof SocketEventNames)[keyof typeof SocketEventNames];

export const WorkflowRunUpdatedEventSchema = z.object({
  organizationId: IdSchema,
  run: WorkflowRunSchema,
  nodeRuns: z.array(WorkflowNodeRunSchema),
});
export type WorkflowRunUpdatedEvent = z.infer<typeof WorkflowRunUpdatedEventSchema>;

export const WorkflowNodeUpdatedEventSchema = z.object({
  organizationId: IdSchema,
  workflowRunId: IdSchema,
  run: WorkflowRunSchema,
  nodeRun: WorkflowNodeRunSchema,
});
export type WorkflowNodeUpdatedEvent = z.infer<typeof WorkflowNodeUpdatedEventSchema>;

/**
 * Why an agent was woken. Drives the reply rules in the prompt and
 * observability events.
 *
 * `@all` expansions count as `mention` — the user opted into
 * "everyone respond" by typing `@all`. To reach this agent
 * without forcing a reply, post without `@` or use a system
 * message.
 */
export const WakeReasonSchema = z.enum([
  'mention',
  'dm',
  'channel-read',
  'handoff',
  'parent-thread',
  'delegate_complete',
  'heartbeat',
]);
export type WakeReason = z.infer<typeof WakeReasonSchema>;

export const ChannelMessageEventSchema = z.object({
  organizationId: IdSchema,
  channelId: IdSchema,
  message: MessageSchema,
});
export type ChannelMessageEvent = z.infer<typeof ChannelMessageEventSchema>;

export const ThreadMessageEventSchema = z.object({
  organizationId: IdSchema,
  threadId: IdSchema,
  message: MessageSchema,
});
export type ThreadMessageEvent = z.infer<typeof ThreadMessageEventSchema>;

export const DMMessageEventSchema = z.object({
  organizationId: IdSchema,
  message: MessageSchema,
});
export type DMMessageEvent = z.infer<typeof DMMessageEventSchema>;

export const MessageReactionEventSchema = z.object({
  organizationId: IdSchema,
  threadId: IdSchema,
  channelId: IdSchema.optional(),
  messageId: IdSchema,
  /** All reactions on the message, not only the new one. */
  reactions: z.array(MessageReactionSchema),
});
export type MessageReactionEvent = z.infer<typeof MessageReactionEventSchema>;

export const MessageTakenEventSchema = z.object({
  organizationId: IdSchema,
  threadId: IdSchema,
  channelId: IdSchema.optional(),
  messageId: IdSchema,
  takenBy: MessageTakenBySchema,
});
export type MessageTakenEvent = z.infer<typeof MessageTakenEventSchema>;

/** A call that goes on. Each event has the whole state, so a lost event does no harm. */
export const CallSchema = z.object({
  id: IdSchema,
  threadId: IdSchema,
  /** The agent, or nothing for a call with a channel. */
  agentId: IdSchema.optional(),
  personId: IdSchema,
  startedAt: TimestampSchema,
  /** What was said last, by everybody. The text of the newest line still grows, and is empty when somebody just starts. */
  lines: z.array(z.object({ memberId: IdSchema, text: z.string(), /** The number of the line in this call. */ at: z.number().int() })),
  /** What the call cost so far, in US cents. */
  cents: z.number().optional(),
  /** The agents that work on an answer. */
  working: z.array(IdSchema),
  /** What the agents of a channel say, in order. The page plays the sound of each. The text of the newest one can still grow. */
  speech: z.array(z.object({ id: IdSchema, memberId: IdSchema, text: z.string() })),
  /** The agent that gets the next words, because the person pressed its face. */
  askNext: IdSchema.optional(),
  /** Why nobody answers the last words: they were for somebody else, or no decision was made. */
  unanswered: z.object({ problem: z.string().optional(), undecided: z.boolean() }).optional(),
  /** Set when the call is over. */
  ended: CallRecordSchema.omit({ lines: true }).optional(),
});
export type Call = z.infer<typeof CallSchema>;

export const CallUpdatedEventSchema = z.object({
  organizationId: IdSchema,
  threadId: IdSchema,
  call: CallSchema,
});
export type CallUpdatedEvent = z.infer<typeof CallUpdatedEventSchema>;

export const ApprovalRequestedEventSchema = z.object({
  organizationId: IdSchema,
  threadId: IdSchema.optional(),
  approval: ApprovalRequestSchema,
});
export type ApprovalRequestedEvent = z.infer<typeof ApprovalRequestedEventSchema>;

export const ApprovalResolvedEventSchema = z.object({
  organizationId: IdSchema,
  threadId: IdSchema.optional(),
  approval: ApprovalRequestSchema,
});
export type ApprovalResolvedEvent = z.infer<typeof ApprovalResolvedEventSchema>;

export const RunEventSchema = z.object({
  organizationId: IdSchema,
  run: RunStateSchema,
});
export type RunEvent = z.infer<typeof RunEventSchema>;

export const RunChunkEventSchema = z.object({
  organizationId: IdSchema,
  runId: IdSchema,
  threadId: IdSchema,
  agentId: IdSchema,
  kind: z.enum(['text', 'reasoning']),
  delta: z.string(),
  /** The step starts again. Discard the live text of this run. */
  restart: z.boolean().optional(),
});
export type RunChunkEvent = z.infer<typeof RunChunkEventSchema>;

/**
 * Live accumulated token usage for an in-flight run. Ephemeral on
 * the client — discarded when the run leaves a live status. The
 * final tally that survives reload is persisted on the last agent
 * message, not on this event.
 */
export const RunTokenUsageEventSchema = z.object({
  organizationId: IdSchema,
  runId: IdSchema,
  threadId: IdSchema.optional(),
  agentId: IdSchema,
  inputTokens: z.number().int().min(0),
  outputTokens: z.number().int().min(0),
});
export type RunTokenUsageEvent = z.infer<typeof RunTokenUsageEventSchema>;

export const MemberAlertedEventSchema = z.object({
  organizationId: IdSchema,
  memberId: IdSchema,
  channelId: IdSchema.optional(),
  threadId: IdSchema.optional(),
  messageId: IdSchema,
  byMemberId: IdSchema,
  reason: z.string().min(1),
});
export type MemberAlertedEvent = z.infer<typeof MemberAlertedEventSchema>;

export const MemberAlertFailureStageSchema = z.enum([
  'run_create',
  'run_failed',
]);
export type MemberAlertFailureStage = z.infer<typeof MemberAlertFailureStageSchema>;

export const MemberAlertFailedEventSchema = z.object({
  organizationId: IdSchema,
  memberId: IdSchema,
  channelId: IdSchema.optional(),
  threadId: IdSchema.optional(),
  messageId: IdSchema,
  byMemberId: IdSchema,
  reason: z.string().min(1),
  stage: MemberAlertFailureStageSchema,
  runId: IdSchema.optional(),
  error: z.string().min(1),
  errorCode: z.string().optional(),
  occurredAt: z.string().datetime({ offset: true }),
});
export type MemberAlertFailedEvent = z.infer<typeof MemberAlertFailedEventSchema>;

export const ChannelUpdatedEventSchema = z.object({
  organizationId: IdSchema,
  channel: ChannelSchema,
});
export type ChannelUpdatedEvent = z.infer<typeof ChannelUpdatedEventSchema>;

export const ToolCalledEventSchema = z.object({
  organizationId: IdSchema,
  runId: IdSchema,
  threadId: IdSchema.optional(),
  agentId: IdSchema,
  toolCall: ToolCallSchema,
});
export type ToolCalledEvent = z.infer<typeof ToolCalledEventSchema>;

export const ToolResultEventSchema = z.object({
  organizationId: IdSchema,
  runId: IdSchema,
  threadId: IdSchema.optional(),
  agentId: IdSchema,
  toolResult: ToolResultSchema,
});
export type ToolResultEvent = z.infer<typeof ToolResultEventSchema>;

/**
 * Read-all-speak-when-useful runtime events. See ujima_agents_runtime_plan.md.
 */
// Mirror-loop guard tripped: model was about to repeat the prior
// turn near-verbatim. Reply suppressed, the run ends without a message. UI surfaces
// "Agent X was about to repeat itself — silenced".
export const MirrorSuppressedEventSchema = z.object({
  organizationId: IdSchema,
  channelId: IdSchema.optional(),
  threadId: IdSchema.optional(),
  memberId: IdSchema,
  runId: IdSchema,
  suppressedText: z.string(),
  similarityScore: z.number(),
  occurredAt: TimestampSchema,
});
export type MirrorSuppressedEvent = z.infer<typeof MirrorSuppressedEventSchema>;

export const WakeSuppressedReasonSchema = z.enum([
  'roster',
  'self-channel',
  'sender-self',
  'quota',
  'system-message',
  'agent-sender-no-broad-wake',
  'non-agent-member',
  'retired',
  'cross-org',
  'mode-blocked',
  'mode-passive',
  /** A decision model picked other agents for this message. */
  'not-chosen',
]);
export type WakeSuppressedReason = z.infer<typeof WakeSuppressedReasonSchema>;

export const WakeSuppressedEventSchema = z.object({
  organizationId: IdSchema,
  channelId: IdSchema.optional(),
  threadId: IdSchema.optional(),
  memberId: IdSchema,
  messageId: IdSchema,
  reason: WakeSuppressedReasonSchema,
  occurredAt: TimestampSchema,
});
export type WakeSuppressedEvent = z.infer<typeof WakeSuppressedEventSchema>;

export const RunSilentCompletionEventSchema = z.object({
  organizationId: IdSchema,
  runId: IdSchema,
  memberId: IdSchema,
  wakeReason: WakeReasonSchema.optional(),
  occurredAt: TimestampSchema,
});
export type RunSilentCompletionEvent = z.infer<typeof RunSilentCompletionEventSchema>;

export const RunEmptyCompletionEventSchema = z.object({
  organizationId: IdSchema,
  runId: IdSchema,
  memberId: IdSchema,
  wakeReason: WakeReasonSchema.optional(),
  occurredAt: TimestampSchema,
});
export type RunEmptyCompletionEvent = z.infer<typeof RunEmptyCompletionEventSchema>;

export const MemberMustReplyFailedEventSchema = z.object({
  organizationId: IdSchema,
  runId: IdSchema,
  memberId: IdSchema,
  byMemberId: IdSchema,
  channelId: IdSchema.optional(),
  threadId: IdSchema.optional(),
  messageId: IdSchema,
  occurredAt: TimestampSchema,
});
export type MemberMustReplyFailedEvent = z.infer<typeof MemberMustReplyFailedEventSchema>;

export const SocketEventSchemas = Object.freeze({
  [SocketEventNames.channelMessage]: ChannelMessageEventSchema,
  [SocketEventNames.threadMessage]: ThreadMessageEventSchema,
  [SocketEventNames.dmMessage]: DMMessageEventSchema,
  [SocketEventNames.messageReaction]: MessageReactionEventSchema,
  [SocketEventNames.messageTaken]: MessageTakenEventSchema,
  [SocketEventNames.callUpdated]: CallUpdatedEventSchema,
  [SocketEventNames.approvalRequested]: ApprovalRequestedEventSchema,
  [SocketEventNames.approvalResolved]: ApprovalResolvedEventSchema,
  [SocketEventNames.runStarted]: RunEventSchema,
  [SocketEventNames.runUpdated]: RunEventSchema,
  [SocketEventNames.runCompleted]: RunEventSchema,
  [SocketEventNames.workflowRunUpdated]: WorkflowRunUpdatedEventSchema,
  [SocketEventNames.workflowNodeUpdated]: WorkflowNodeUpdatedEventSchema,
  [SocketEventNames.runChunk]: RunChunkEventSchema,
  [SocketEventNames.runTokens]: RunTokenUsageEventSchema,
  [SocketEventNames.memberAlerted]: MemberAlertedEventSchema,
  [SocketEventNames.memberAlertFailed]: MemberAlertFailedEventSchema,
  [SocketEventNames.memberMustReplyFailed]: MemberMustReplyFailedEventSchema,
  [SocketEventNames.channelArchived]: ChannelUpdatedEventSchema,
  [SocketEventNames.toolCalled]: ToolCalledEventSchema,
  [SocketEventNames.toolResult]: ToolResultEventSchema,
  [SocketEventNames.wakeSuppressed]: WakeSuppressedEventSchema,
  [SocketEventNames.runSilentCompletion]: RunSilentCompletionEventSchema,
  [SocketEventNames.runEmptyCompletion]: RunEmptyCompletionEventSchema,
  [SocketEventNames.mirrorSuppressed]: MirrorSuppressedEventSchema,
});
