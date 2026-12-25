import type { PermissionMiddleware } from '@ujima/permissions';
import {
  AGENT_KIND,
  SocketEventNames,
  channelRoom,
  getDirectMessageThreadId,
  isOneToOneThread,
  memberRoom,
  orgRoom,
  threadRoom,
  type MemberAlertFailureStage,
  type Member,
  type Message,
  type RunState,
} from '@ujima/shared';
import { randomUUID } from 'node:crypto';
import { AsyncMutex } from '../utils/async-mutex.js';
import { AiService, type McpToolResolver } from '../ai-service.js';
import { ActiveSpiritRegistry } from './active-spirit-registry.js';
import { ApprovalService } from './approval.js';
import { createAuthDomain } from './auth-domain.js';
import { createNotificationsDomain } from './notifications-domain.js';
import { ChannelRetentionService } from './channel-retention.js';
import type { ApiServiceContext } from './context.js';
import { ConversationService, type ConversationServiceOptions } from './conversation.js';
import { WorkflowEngineService } from './workflow-engine.js';
import { LiveWorkflowEffects } from './workflow-effects-live.js';
import { buildConversationSummaryViaLlm } from './conversation-summary.js';
import { GoalSystemService } from './goal-system.js';
import { createSchedulerDomain } from './scheduler-domain.js';
import { createAdminDomain } from './admin-domain.js';
import type { McpRegistryService } from './mcp-registry.js';
import { createConnectorAuditWriter } from './connector-audit.js';
import { findRegistryEntry } from '@ujima/mcp-client';
import { join } from 'node:path';
import { findRegistryMatch } from './connector-catalog.js';
import { captureToolResultAttachments } from './agent-attachment-capture.js';
import type { AttachmentCaptureClosure } from './agent-attachment-closure.js';
import type { TierCurationService } from './tier-curation.js';
import type { GovernanceService } from './governance-service.js';
import {
  drainPendingThreadAlertAfterRun,
  enqueuePendingThreadAlert,
  type PendingThreadAlert,
  type PendingThreadAlertRepository,
} from './pending-member-alerts.js';
import type { AuthService } from './auth.js';
import type { BootstrapService } from './bootstrap.js';
import type { OnboardingService } from './onboarding.js';
import type { PluginRegistryService } from './plugin-registry.js';
import type { ApiRepository } from './repository-reader.js';
import type { SettingsService } from './settings.js';
import { type WorkspaceService, type WorkspaceCatalog } from './workspace.js';
import { SpiritService, type ModelResolver, type SpiritMcpPool } from './spirit.js';
import type { SchedulerService } from './scheduler.js';
import type { NotificationService } from './notification.js';
import type { TaskSessionService } from './task-session.js';
import { filterVisibleMessages } from '../utils/message-visibility.js';
import type { TeamStore } from './team-store.js';
import type { DelegateKind } from '../utils/delegate-turn.js';
import { getDelegateKind } from '../utils/delegate-turn.js';
import {
  createPermissionGatedToolService,
  saveBlockedToolRunStep,
  type PermissionContextBuilder,
  type ToolService,
} from './tool-service.js';
import { ToolServiceImpl, type ApprovalRequester } from './tool-service-impl.js';
import { ApprovedRunScopeTracker } from '../utils/approved-run-scopes.js';
import { createSpiritModelResolver } from '../utils/create-spirit-model-resolver.js';
import { conversationContextWindowTokens } from '../utils/model-context-window.js';
import type { AgentDelegateResult } from '../tools/types.js';
import { buildSystemMessage } from './message-factory.js';

export type { ApiServiceContext, RealtimeService } from './context.js';
export { createTeamStore } from './team-store.js';
export type { TeamStore } from './team-store.js';
export { ApprovalService } from './approval.js';
export type {
  ApprovalRequestInput,
  ApprovalResolveInput,
  ResumeRun,
} from './approval.js';
export { AuthService, PasswordResetError, MIN_PASSWORD_LENGTH } from './auth.js';
export {
  probeProviderConnection,
  type ProviderProbeCode,
  type ProviderProbeInput,
  type ProviderProbeResult,
} from './provider-probe.js';
export type {
  AuthState,
  AuthenticatedSession,
  LoginInput,
  RegisterOwnerAuthInput,
} from './auth.js';
export { BootstrapService } from './bootstrap.js';
export type { BootstrapResponse } from './bootstrap.js';
export { ChannelRetentionService } from './channel-retention.js';
export { ConfigSyncService } from './config-sync.js';
export type {
  ReconcileTeamConfigInput,
  ReconcileTeamConfigResult,
  ReconcileTeamConfigStats,
} from './config-sync.js';
export {
  ACTIVE_WORKSPACE_SETTING_KEY,
  TEAM_CONFIG_SETTING_KEY,
  persistTeamConfig,
} from './config-sync.js';
export { ConversationService } from './conversation.js';
export {
  GoalSystemService,
  IMPLEMENT_QUESTION_OPTION,
  IMPLEMENT_QUESTION_REJECT_OPTION,
  IMPLEMENT_QUESTION_TEXT,
} from './goal-system.js';
export type { ParsedPlanTask, GoalTaskUpdateResult } from './goal-system.js';
export { publishGoalTaskUpdatedCard } from './goal-task-card.js';
export {
  SELF_NOTE_COMPACTED_MARKER,
  SELF_NOTE_SUMMARY_MARKER,
  buildStructuredConversationSummary,
  buildSelfNoteSummary,
  formatTimestampedContent,
  isMessageWithMarker,
  isCompactedSelfNote,
  isSelfSummaryNote,
  toReadableEnglishTimestamp,
} from './conversation-summary.js';
export { OnboardingService, buildStarterTeam } from './onboarding.js';
export { DEFAULT_SKILL_URLS } from './onboarding.js';
export type {
  OnboardingInlineTeam,
  OnboardingInput,
  OnboardingResult,
} from './onboarding.js';
export type { CreateRunInput } from './spirit.js';
export {
  SchedulerService,
  createScheduledJobRecord,
  computeNextCronRun,
  parseCronExpression,
  resolveScheduledJobNextRunAt,
} from './scheduler.js';
export type { SchedulerServiceOptions } from './scheduler.js';
export { SettingsService } from './settings.js';
export {
  applyDashboardTeamOverrides,
  deleteDashboardTeamOverride,
  upsertDashboardTeamOverride,
} from './dashboard-team-overrides.js';
export { orgWorkspaceId, organizationIdFromWorkspaceId } from '@ujima/shared';
export {
  assertGrantableOwnerFromParentOrg,
  copyProviderCredentials,
  grantOrganizationAccessForMember,
  grantWorkspaceOwnerForMember,
  grantWorkspaceOwnerFromParentOrg,
  WORKSPACE_OWNER_MEMBER_ID,
} from './workspace-org-provision.js';
export {
  ensureChannelThread,
  ensureDirectMessageConversation,
} from './member-channels.js';
export { WorkspaceService } from './workspace.js';
export {
  migrateUnifiedWorkspaceOrg,
  ORGANIZATION_WORKSPACE_IDS_KEY,
} from './workspace-org-migration.js';
export type { WorkspaceOrgMigrationResult } from './workspace-org-migration.js';
export type {
  CreateWorkspaceInput,
  ListAccessibleWorkspacesResult,
  WorkspaceCatalog,
  WorkspaceListItem,
} from './workspace.js';
export type {
  OrganizationSettingsResponse,
  TeamSettingsResponse,
  UpdateOrganizationInput,
} from './settings.js';
export { TaskSessionService, taskRunChannelId } from './task-session.js';
export type { CreateTaskSessionInput, TaskSessionDetail } from './task-session.js';
export { ActiveSpiritRegistry, isAliveStatus } from './active-spirit-registry.js';
export type { ActiveSpiritEntry } from './active-spirit-registry.js';
export { SpiritService, pickProviderModel } from './spirit.js';
export type {
  ModelResolver,
  ModelResolverInput,
  RunSpiritInput,
  RunSpiritOutcome,
  SpawnSpiritInput,
  SpiritServiceOptions,
} from './spirit.js';
export { McpRegistryService } from './mcp-registry.js';
export { createTierCurationService, type TierCurationService } from './tier-curation.js';
export type {
  AttachMcpInput,
  CreateMcpServerInput,
  ImportMcpServersInput,
  ImportMcpServersResult,
  TestMcpResult,
  UpdateMcpServerInput,
} from './mcp-registry.js';
export { GovernanceService } from './governance-service.js';
export { PluginRegistryService } from './plugin-registry.js';
export type {
  PluginInstallInput,
  SkillInvocation,
} from './plugin-registry.js';
export {
  ERR_NO_WORKSPACE_ROOT,
  WorkspaceRootRequiredError,
  assertWorkspaceRootPathExists,
  isWorkspaceRootRequiredError,
  requireOrganizationWorkspaceRoot,
} from './workspace-root.js';
export type {
  ApiRepository,
  BootstrapSnapshot,
  ConversationRepository,
  PaginatedChannels,
  PaginatedMessages,
  PaginatedRuns,
  PaginatedTaskSessions,
  RepositoryReader,
} from './repository-reader.js';
export {
  listProviderStatuses,
  summarizeTeam,
  validateProviderKeys,
} from './team.js';
export type { TeamSummary } from './team.js';
export { ApprovedRunScopeTracker } from '../utils/approved-run-scopes.js';
export { createPermissionGatedToolService } from './tool-service.js';
export type {
  PermissionContextBuilder,
  ToolInvocationInput,
  ToolInvocationResult,
  ToolService,
} from './tool-service.js';
export { ToolServiceImpl } from './tool-service-impl.js';
export type { ApprovalRequester } from './tool-service-impl.js';

export interface ApiServicesContext extends ApiServiceContext {
  permissions: PermissionMiddleware;
  buildPermissionContext: PermissionContextBuilder;
  repo: ApiRepository;
  workspaces: WorkspaceCatalog;
  archiveRoot?: string;
  /**
   * Phase 2: optional model resolver override. Tests pass a mock that
   * returns a `MockLanguageModelV3`; production leaves it unset and
   * the SpiritService walks the team config + provider credentials.
   */
  spiritModelResolver?: ModelResolver;
  /**
   * Optional MCP pool. When provided, SpiritService injects per-agent
   * attached MCP tools into the runtime palette. Production wires the
   * runtime host's shared pool; tests can pass a stub or leave unset
   * (the spirit run path still works without MCP tools).
   */
  mcpPool?: SpiritMcpPool;
}

export interface ApiServices {
  ai: AiService;
  tools: ToolService;
  conversations: ConversationService;
  retention: ChannelRetentionService;
  runs: SpiritService;
  approvals: ApprovalService;
  auth: AuthService;
  bootstrap: BootstrapService;
  teamStore: TeamStore;
  onboarding: OnboardingService;
  settings: SettingsService;
  workspaces: WorkspaceService;
  scheduler: SchedulerService;
  notifications: NotificationService;
  taskSessions: TaskSessionService;
  goals: GoalSystemService;
  spirits: SpiritService;
  activeSpirits: ActiveSpiritRegistry;
  mcpRegistry: McpRegistryService;
  tierCuration: TierCurationService;
  governance: GovernanceService;
  pluginRegistry: PluginRegistryService;
  workflowEngine: WorkflowEngineService;
}

type WakeMemberInput = PendingThreadAlert;
const AGENT_DELEGATE_POLL_INTERVAL_MS = 500;
const AGENT_DELEGATE_TIMEOUT_MS = 120_000;

class WirePort<Args extends readonly unknown[], Result> {
  private handler: ((...args: Args) => Result) | undefined;

  constructor(private readonly name: string) {}

  bind(handler: (...args: Args) => Result): void {
    this.handler = handler;
  }

  call(...args: Args): Result {
    if (!this.handler) throw new Error(`Service wire port is not bound: ${this.name}`);
    return this.handler(...args);
  }
}

interface WakeMemberDeps {
  spirits: Pick<SpiritService, 'handleAlert'>;
  runs: Pick<SpiritService, 'createRun'>;
  realtime: Pick<ApiServiceContext['realtime'], 'emit'>;
  repo: PendingThreadAlertRepository &
    Pick<ApiRepository, 'listActiveRuns'> &
    Partial<Pick<ApiRepository, 'getMessage' | 'getMember' | 'getLatestHumanMessageInThread' | 'agentTurnsSinceHumanMessage'>>;
  conversations?: Pick<ConversationService, 'publishMessage'>;
}

/**
 * Turns agents may start in one thread before a person has to write again.
 *
 * A reply that hands a task on wakes the next agent and also the one it answers,
 * so a handoff takes 2 turns. 30 lets a task pass through a team of 8 (14 turns)
 * and once more for corrections. Two agents that only answer each other stop
 * after 15 exchanges.
 */
const AGENT_TURN_BUDGET = 30;

/** Returns why an agent may not wake another one now, and says so in the thread once. */
function agentTurnBudgetError(deps: WakeMemberDeps, input: WakeMemberInput): string | undefined {
  const { organizationId, threadId } = input;
  if (deps.repo.getMember?.(organizationId, input.byMemberId)?.kind !== AGENT_KIND) return undefined;
  const spent = deps.repo.agentTurnsSinceHumanMessage?.(organizationId, threadId);
  if (!spent || spent.turns < AGENT_TURN_BUDGET) return undefined;

  const where = deps.repo.getLatestHumanMessageInThread?.(organizationId, threadId) ? 'here' : 'in any channel';
  const notice = `Agents took ${AGENT_TURN_BUDGET} turns here without a message from a person, so they stopped. Write ${where} to let them go on.`;
  // One notice for each time the budget runs out.
  const id = `agent-turn-budget:${threadId}:${spent.since}`;
  if (!deps.repo.getMessage?.(organizationId, id)) {
    deps.conversations?.publishMessage(
      { ...buildSystemMessage({ organizationId, threadId, channelId: input.channelId, content: notice }), id },
      [],
      undefined,
      { wakePolicy: 'never' },
    );
  }
  return notice;
}

const createRunMutex = new AsyncMutex();

function createRunMutexKey(
  input: WakeMemberInput,
  sequencing: WakeSequencingMode,
): string {
  return sequencing === 'parallel'
    ? `${input.organizationId}:${input.threadId}:${input.memberId}`
    : `${input.organizationId}:${input.threadId}`;
}

function errMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function pendingMemberAlertWithCreatedAt(
  input: WakeMemberInput,
  repo: WakeMemberDeps['repo'],
): WakeMemberInput {
  return {
    ...input,
    messageCreatedAt:
      repo.getMessage?.(input.organizationId, input.messageId)?.createdAt ??
      new Date().toISOString(),
  };
}

function threadHasActiveRun(
  repo: WakeMemberDeps['repo'],
  organizationId: string,
  threadId: string,
): boolean {
  return repo.listActiveRuns(organizationId).some((run) => run.threadId === threadId);
}

function agentHasActiveRunInThread(
  repo: WakeMemberDeps['repo'],
  organizationId: string,
  threadId: string,
  agentId: string,
): boolean {
  return repo.listActiveRuns(organizationId).some(
    (run) => run.threadId === threadId && run.agentId === agentId,
  );
}

type WakeSequencingMode = 'parallel' | 'serialized';

function resolveWakeSequencing(
  input: WakeMemberInput,
  repo: WakeMemberDeps['repo'],
): WakeSequencingMode {
  // The run that waits for a delegate can be in the same DM. In turn order the
  // delegate would start only after that run had given up on it.
  if (delegateMetadata(repo.getMessage?.(input.organizationId, input.messageId))) return 'parallel';
  if (isOneToOneThread(input.threadId)) return 'serialized';
  const thread = repo.getThread?.(input.organizationId, input.threadId);
  const channelId = input.channelId ?? thread?.channelId ?? input.threadId;
  const channel = repo.getChannel?.(input.organizationId, channelId);
  if (channel?.kind === 'dm' || channel?.kind === 'self') return 'serialized';
  if (channel?.kind === 'general' || channel?.kind === 'group' || channel?.kind === 'task-run') {
    return 'parallel';
  }
  return (thread?.memberIds?.length ?? 0) > 2 ? 'parallel' : 'serialized';
}

function latestDelegateReply(
  repo: Pick<ApiRepository, 'listMessages'>,
  organizationId: string,
  threadId: string,
  agentId: string,
  after: { createdAt: string; id: string },
) {
  const messages = filterVisibleMessages(repo.listMessages(organizationId, threadId, undefined, 100).data);
  const anchorIndex = messages.findIndex((message) => message.id === after.id);
  const candidates = anchorIndex >= 0
    ? messages.slice(anchorIndex + 1)
    : messages.filter((message) => message.createdAt > after.createdAt);
  return candidates.filter((message) => message.senderId === agentId).at(-1);
}

function delegateRunForMessage(
  repo: Pick<ApiRepository, 'listThreadRuns'>,
  organizationId: string,
  threadId: string,
  messageId: string,
): ReturnType<ApiRepository['listThreadRuns']>['data'][number] | undefined {
  return repo
    .listThreadRuns(organizationId, threadId, undefined, 25)
    .data.find((candidate) => candidate.sourceMessageId === messageId);
}

function resolveDelegateMessage(
  repo: ApiRepository,
  orgId: string,
  delegateId: string,
  fromMemberId?: string,
): {
  msg: Message;
  threadId: string;
  recipientId: string;
  agentName: string;
} {
  const msg = repo.getMessage(orgId, delegateId);
  if (!msg) throw new Error(`Delegate message "${delegateId}" not found.`);
  const thread = repo.getThread(orgId, msg.threadId);
  const otherMemberId = fromMemberId ?? msg.senderId;
  const recipientId =
    thread
      ? thread.memberIds.find((mid) => mid !== otherMemberId) ?? ''
      : '';
  const targetAgent = repo
    .listMembers(orgId)
    .find((member) => member.id === recipientId || member.name === recipientId);
  return {
    msg,
    threadId: msg.threadId,
    recipientId,
    agentName: targetAgent?.name ?? recipientId,
  };
}

function runIsTerminal(status: string): boolean {
  return !['queued', 'running', 'waiting_for_approval', 'waiting_for_input'].includes(status);
}

function runIsWaitingOnHuman(status: string | undefined): status is 'waiting_for_approval' | 'waiting_for_input' {
  return status === 'waiting_for_approval' || status === 'waiting_for_input';
}

interface DelegateMetadata {
  id?: string;
  parentRunId?: string;
  parentChannelId?: string;
  markerPosted?: boolean;
  returned?: boolean;
  kind?: DelegateKind;
  index?: number;
  status?:
    | 'queued'
    | 'running'
    | 'dispatched'
    | 'completed'
    | 'no_reply'
    | 'timed_out'
    | 'delegate_failed'
    | 'waiting_for_approval'
    | 'waiting_for_input'
    | 'cancelled';
  error?: string;
}

const FINAL_DELEGATE_STATUSES = new Set<DelegateMetadata['status']>(['completed', 'delegate_failed', 'cancelled']);

function delegateMetadata(message: { metadata?: Message['metadata'] } | null | undefined): DelegateMetadata | undefined {
  return message?.metadata?.delegate as DelegateMetadata | undefined;
}

function delegateIndex(message: { metadata?: Message['metadata'] } | null | undefined): number | undefined {
  return delegateMetadata(message)?.index;
}

/** First non-empty line of a delegation task, trimmed to a chat-friendly length. */
function summarizeDelegateTask(message: string): string {
  const firstLine = message.split(/\r?\n/).find((line) => line.trim().length > 0)?.trim() ?? message.trim();
  return firstLine.length > 140 ? `${firstLine.slice(0, 139)}…` : firstLine;
}

/**
 * Post the "← <agent> returned" pointer into the parent channel once a
 * channel-scoped delegation completes. No-op for DM delegations and
 * idempotent via the `markerPosted` flag on the delegate message, so the
 * blocking and non-blocking completion paths can both call it safely.
 */
function postDelegateDoneMarker(
  repo: Pick<ApiRepository, 'getMessage' | 'updateMessage'>,
  conversations: Pick<ConversationService, 'sendMessage'>,
  organizationId: string,
  delegateMessageId: string,
  summary?: string,
): void {
  const message = repo.getMessage(organizationId, delegateMessageId);
  const delegate = message?.metadata?.delegate as DelegateMetadata | undefined;
  if (!message || !delegate?.parentChannelId || delegate.markerPosted) return;

  // The completion pointer is optional UI sugar — a transient failure here
  // must NOT turn an already-completed delegation into an error. Swallow +
  // log instead of throwing. Within the try we post the marker FIRST, then
  // persist `markerPosted: true` only after the send succeeds: flipping the
  // flag first would, on a send failure, lose the marker forever and
  // suppress every retry. A duplicate marker (flag write fails after a good
  // send) is preferable to a silently dropped completion.
  try {
    const trimmed = summary ? summarizeDelegateTask(summary) : '';
    conversations.sendMessage({
      organizationId,
      threadId: delegate.parentChannelId,
      channelId: delegate.parentChannelId,
      senderId: message.senderId,
      content: trimmed ? `← Delegation returned: ${trimmed}` : '← Delegation completed.',
      mentions: [],
      metadata: {
        delegateMarker: {
          kind: 'done',
          delegationThreadId: message.threadId,
        },
      },
    });

    repo.updateMessage({
      ...message,
      metadata: {
        ...message.metadata,
        delegate: { ...delegate, markerPosted: true } as NonNullable<Message['metadata']>['delegate'],
      } as Message['metadata'],
    });
  } catch (err) {
    console.warn(
      `[delegate] failed to post completion marker for "${delegateMessageId}":`,
      err,
    );
  }
}

/** Delegations a run started, from the results its `agent.delegate` calls stored. */
function startedDelegateIds(repo: Pick<ApiRepository, 'listRunSteps'>, run: RunState): string[] {
  const ids = repo.listRunSteps(run.organizationId, run.id).flatMap((step) => {
    if (step.toolId !== 'agent.delegate') return [];
    const output = step.output as { task_id?: string; task_ids?: string[]; messageId?: string } | undefined;
    return [output?.task_id, output?.messageId, ...(output?.task_ids ?? [])];
  });
  return [...new Set(ids.filter((id): id is string => !!id))];
}

/** Reads the message again first: the delegate may have finished since the caller loaded it. */
function updateDelegateMessageStatus(
  repo: Pick<ApiRepository, 'getMessage' | 'updateMessage'>,
  organizationId: string,
  messageId: string,
  status: NonNullable<DelegateMetadata['status']>,
  error?: string,
): void {
  const message = repo.getMessage(organizationId, messageId);
  const delegate = delegateMetadata(message);
  if (!message || !delegate || FINAL_DELEGATE_STATUSES.has(delegate.status)) return;
  repo.updateMessage({
    ...message,
    metadata: {
      ...message.metadata,
      delegate: { ...delegate, id: message.id, status, ...(error ? { error } : {}) },
    } as Message['metadata'],
  });
}

function markDelegateReturned(
  repo: Pick<ApiRepository, 'getMessage' | 'updateMessage'>,
  organizationId: string,
  messageId: string,
): void {
  const message = repo.getMessage(organizationId, messageId);
  const delegate = delegateMetadata(message);
  if (!message || !delegate || delegate.returned) return;
  repo.updateMessage({
    ...message,
    metadata: { ...message.metadata, delegate: { ...delegate, returned: true } } as Message['metadata'],
  });
}

type WakeMember = (alert: WakeMemberInput) => Promise<string | undefined>;

/**
 * Start a delegate without waiting for it: a wake settles only when the whole
 * run has ended. Nobody awaits the outcome, so a delegate that could not start
 * is recorded on its message, where wait, status and join find it.
 */
function startDelegate(repo: ApiRepository, wakeMember: WakeMember, alert: WakeMemberInput): void {
  const fail = (error: string) => {
    updateDelegateMessageStatus(repo, alert.organizationId, alert.messageId, 'delegate_failed', error);
    retireTempAgent(repo, alert.organizationId, alert.memberId);
  };
  // The async wrapper turns a synchronous throw into a rejection.
  void (async () => wakeMember(alert))().then(
    (error) => {
      if (error) fail(error);
    },
    (error) => fail(errMessage(error)),
  );
}

function emitMemberAlertFailed(
  realtime: Pick<ApiServiceContext['realtime'], 'emit'>,
  input: WakeMemberInput,
  stage: MemberAlertFailureStage,
  error: string,
  runId?: string,
): void {
  const rooms = [
    orgRoom(input.organizationId),
    threadRoom(input.threadId),
    memberRoom(input.memberId),
    ...(input.channelId ? [channelRoom(input.channelId)] : []),
  ];

  realtime.emit(
    SocketEventNames.memberAlertFailed,
    {
      organizationId: input.organizationId,
      memberId: input.memberId,
      channelId: input.channelId,
      threadId: input.threadId,
      messageId: input.messageId,
      byMemberId: input.byMemberId,
      reason: input.reason,
      stage,
      runId,
      error,
      occurredAt: new Date().toISOString(),
    },
    rooms,
  );
}

/** Resolves when the woken run has ended. Returns the error when it failed or could not start. */
export async function wakeMemberWithFailureEvents(
  deps: WakeMemberDeps,
  input: WakeMemberInput,
): Promise<string | undefined> {
  let dispatch: Awaited<ReturnType<SpiritService['handleAlert']>>;
  try {
    dispatch = await deps.spirits.handleAlert({
      organizationId: input.organizationId,
      memberId: input.memberId,
      channelId: input.channelId,
      messageId: input.messageId,
      threadId: input.threadId,
      byMemberId: input.byMemberId,
      reason: input.reason,
      wakeReason: input.wakeReason,
    });
  } catch (error) {
    emitMemberAlertFailed(
      deps.realtime,
      input,
      'supervisor_dispatch',
      errMessage(error),
    );
    return errMessage(error);
  }

  // Emit a spirit-dispatch observability event regardless of kind so
  // `debounced` and `no-active-spirit` are no longer invisible.
  deps.realtime.emit(
    SocketEventNames.spiritDispatch,
    {
      organizationId: input.organizationId,
      memberId: input.memberId,
      kind: dispatch.kind,
      occurredAt: new Date().toISOString(),
    },
    [orgRoom(input.organizationId), memberRoom(input.memberId)],
  );

  if (dispatch.kind === 'debounced') {
    enqueuePendingThreadAlert(deps.repo, pendingMemberAlertWithCreatedAt(input, deps.repo));
    return undefined;
  }

  if (dispatch.kind !== 'no-active-spirit') {
    return undefined;
  }

  const createWakeRun = async (): Promise<string | undefined> => {
    const budgetError = agentTurnBudgetError(deps, input);
    if (budgetError) {
      emitMemberAlertFailed(deps.realtime, input, 'run_create', budgetError);
      return budgetError;
    }
    let run: Awaited<ReturnType<SpiritService['createRun']>>;
    try {
      run = await deps.runs.createRun({
        organizationId: input.organizationId,
        agentId: input.memberId,
        threadId: input.threadId,
        summary: `Wake (${input.wakeReason}) by ${input.byMemberId} on message ${input.messageId}`,
        wakeReason: input.wakeReason,
        sourceMessageId: input.messageId,
        byMemberId: input.byMemberId,
      });
    } catch (error) {
      emitMemberAlertFailed(deps.realtime, input, 'run_create', errMessage(error));
      return errMessage(error);
    }

    if (run.status === 'failed') {
      emitMemberAlertFailed(
        deps.realtime,
        input,
        'run_failed',
        run.summary || 'Run failed',
        run.id,
      );
      return run.summary || 'Run failed';
    }
    return undefined;
  };

  const sequencing = resolveWakeSequencing(input, deps.repo);
  if (sequencing === 'parallel') {
    // Human messages wake all agents concurrently, but the *same* agent
    // must not start two runs in one conversation — that's a duplicate wake.
    if (agentHasActiveRunInThread(deps.repo, input.organizationId, input.threadId, input.memberId)) {
      enqueuePendingThreadAlert(deps.repo, pendingMemberAlertWithCreatedAt(input, deps.repo));
      return undefined;
    }
    // Parallel runs for different agents in the same thread still go through
    // the mutex so the check/create window is closed across the whole thread.
    return createRunMutex.run(createRunMutexKey(input, sequencing), async () => {
      if (agentHasActiveRunInThread(deps.repo, input.organizationId, input.threadId, input.memberId)) {
        enqueuePendingThreadAlert(deps.repo, pendingMemberAlertWithCreatedAt(input, deps.repo));
        return undefined;
      }
      return createWakeRun();
    });
  }

  // Agent-originated turns speak one at a time — any active run in the
  // thread blocks the successor.
  if (threadHasActiveRun(deps.repo, input.organizationId, input.threadId)) {
    enqueuePendingThreadAlert(deps.repo, pendingMemberAlertWithCreatedAt(input, deps.repo));
    return undefined;
  }

  return createRunMutex.run(createRunMutexKey(input, sequencing), async () => {
    if (threadHasActiveRun(deps.repo, input.organizationId, input.threadId)) {
      enqueuePendingThreadAlert(deps.repo, pendingMemberAlertWithCreatedAt(input, deps.repo));
      return undefined;
    }
    return createWakeRun();
  });
}

interface DelegateRef {
  agentId: string;
  agentName: string;
  threadId: string;
  message: Message;
}

/** What is known now about a delegation. `dispatched` means it has no result yet. */
function readDelegateResult(repo: ApiRepository, ref: DelegateRef): AgentDelegateResult {
  const { organizationId, id } = ref.message;
  const index = delegateMetadata(ref.message)?.index;
  const base = {
    agent: ref.agentName,
    agent_id: ref.agentId,
    thread_id: ref.threadId,
    message_id: id,
    ...(index !== undefined ? { delegate_index: index } : {}),
  };
  const run = delegateRunForMessage(repo, organizationId, ref.threadId, id);
  if (run?.status === 'failed' || run?.status === 'cancelled') {
    return { ...base, status: 'delegate_failed', run_status: run.status, error: run.summary };
  }
  if (run && runIsWaitingOnHuman(run.status)) {
    return { ...base, status: run.status, run_status: run.status, error: run.summary };
  }
  // No run of its own: the agent was already at work in this thread and answers
  // the message from there, or the delegate has not started, or it could not.
  const activeRun = run ?? repo.findActiveRunForMemberThread(organizationId, ref.agentId, ref.threadId);
  if (activeRun && !runIsTerminal(activeRun.status)) {
    return { ...base, status: 'dispatched', run_status: activeRun.status };
  }
  const reply = latestDelegateReply(repo, organizationId, ref.threadId, ref.agentId, ref.message);
  if (reply) {
    return { ...base, status: 'completed', reply_id: reply.id, reply_content: reply.content };
  }
  if (run) return { ...base, status: 'no_reply' };
  const delegate = delegateMetadata(repo.getMessage(organizationId, id));
  return delegate?.status === 'delegate_failed'
    ? { ...base, status: 'delegate_failed', error: delegate.error }
    : { ...base, status: 'dispatched' };
}

/**
 * Read a delegation for the agent that started it. A result it has now seen is
 * marked `returned`, so the end of its run does not hand the result back again.
 */
function collectDelegateResult(
  repo: ApiRepository,
  conversations: Pick<ConversationService, 'sendMessage'>,
  ref: DelegateRef,
): AgentDelegateResult {
  const result = readDelegateResult(repo, ref);
  if (result.status === 'completed' || result.status === 'no_reply' || result.status === 'delegate_failed') {
    markDelegateReturned(repo, ref.message.organizationId, ref.message.id);
  }
  if (result.status === 'completed') {
    postDelegateDoneMarker(repo, conversations, ref.message.organizationId, ref.message.id, result.reply_content);
  }
  return result;
}

async function waitForAgentDelegateReply(
  repo: ApiRepository,
  conversations: Pick<ConversationService, 'sendMessage'>,
  ref: DelegateRef,
  timeoutMs = AGENT_DELEGATE_TIMEOUT_MS,
  pollIntervalMs = AGENT_DELEGATE_POLL_INTERVAL_MS,
): Promise<AgentDelegateResult> {
  const startedAt = Date.now();
  while (Date.now() - startedAt < timeoutMs) {
    const result = collectDelegateResult(repo, conversations, ref);
    if (result.status !== 'dispatched') return result;
    await new Promise((resolve) => setTimeout(resolve, pollIntervalMs));
  }
  const result = collectDelegateResult(repo, conversations, ref);
  return result.status === 'dispatched' ? { ...result, status: 'timed_out' } : result;
}

function isTempAgentRole(roleName: string): boolean {
  return roleName.startsWith('@delegate/');
}

function isTempAgentMember(member: Pick<Member, 'roleName' | 'name'> | null | undefined): boolean {
  return !!member && (isTempAgentRole(member.roleName) || member.name.startsWith('delegate:'));
}

function inferTempAgentDelegateKind(member: Pick<Member, 'name'> | null | undefined): DelegateKind | undefined {
  if (!member?.name.startsWith('delegate:explorer:')) return undefined;
  return 'explorer';
}

function retireTempAgent(repo: ApiRepository, organizationId: string, agentId: string): void {
  const agent = repo.getMember(organizationId, agentId);
  if (agent && isTempAgentMember(agent) && !agent.retiredAt) {
    repo.saveMember({ ...agent, retiredAt: new Date().toISOString() });
  }
}

export async function runAgentDelegateTurn(input: {
  repo: ApiRepository;
  conversations: ConversationService;
  wakeMember: WakeMember;
  organizationId: string;
  fromMemberId: string;
  to?: string;
  name?: string;
  message: string;
  kind?: DelegateKind;
  index?: number;
  runId: string;
  mode?: 'blocking' | 'non_blocking';
  timeoutMs?: number;
  pollIntervalMs?: number;
}): Promise<AgentDelegateResult> {
  const targetName = input.to?.trim();
  if (!targetName) throw new Error('Delegate target is required.');

  const target = input.repo
    .listMembers(input.organizationId)
    .filter((member) => member.kind === AGENT_KIND && !member.retiredAt)
    .find((member) => member.id === targetName || member.name === targetName);

  if (!target) throw new Error(`Delegate target "${targetName}" not found.`);

  if (target.id === input.fromMemberId) {
    throw new Error('Cannot delegate to yourself. Delegate to a different agent.');
  }

  const delegateKind = input.kind ?? inferTempAgentDelegateKind(target) ?? 'worker';

  // Decide where the delegation runs. When the delegator is working in a
  // shared channel, run the delegation as a channel-scoped thread
  // (Slack-style) so the work is visible and clickable from the channel
  // rather than buried in a private DM. Delegations initiated from a DM
  // (or a self channel) keep the legacy DM-thread behavior.
  const parentRun = input.repo.getRun(input.organizationId, input.runId);
  const parentThreadId = parentRun?.threadId;
  const parentChannelId = parentThreadId
    ? input.repo.getThread(input.organizationId, parentThreadId)?.channelId ?? parentThreadId
    : undefined;
  const parentChannel = parentChannelId
    ? input.repo.getChannel(input.organizationId, parentChannelId)
    : null;
  const useChannelThread =
    !!parentChannelId &&
    !!parentChannel &&
    parentChannel.kind !== 'dm' &&
    parentChannel.kind !== 'self';

  const threadId = useChannelThread
    ? `delegate:${randomUUID()}`
    : getDirectMessageThreadId(input.fromMemberId, target.id);
  const fromMember = input.repo.getMember(input.organizationId, input.fromMemberId);
  const fromName = fromMember?.name ?? input.fromMemberId;
  const shortTask = summarizeDelegateTask(input.message);

  let delegateMessage: Message;
  if (useChannelThread && parentChannelId) {
    // Register the delegation thread up front so it is scoped to the two
    // agents (drives the frontend's agent-only thread name + membership)
    // and tied to the parent channel for in-channel visibility.
    input.repo.ensureThread({
      id: threadId,
      organizationId: input.organizationId,
      channelId: parentChannelId,
      title: `${fromName} → ${target.name}: ${shortTask}`,
      memberIds: [input.fromMemberId, target.id],
      createdAt: new Date().toISOString(),
    });
    // No mentions on the seed message — the explicit wakeMember below
    // drives the delegate run with the right wake reason, so we don't
    // want publishMessage's mention fan-out to wake it a second time.
    delegateMessage = input.conversations.sendMessage({
      organizationId: input.organizationId,
      threadId,
      channelId: parentChannelId,
      senderId: input.fromMemberId,
      content: input.message,
      mentions: [],
      metadata: {
        runId: input.runId,
        delegate: {
          parentRunId: input.runId,
          parentChannelId,
          kind: delegateKind,
          ...(input.index !== undefined ? { index: input.index } : {}),
          status: 'queued',
        },
      },
    }) as Message;
  } else {
    delegateMessage = input.conversations.sendDirectMessage({
      organizationId: input.organizationId,
      senderId: input.fromMemberId,
      recipientId: target.id,
      content: input.message,
      ignore: true,
      metadata: {
        runId: input.runId,
        delegate: {
          parentRunId: input.runId,
          kind: delegateKind,
          ...(input.index !== undefined ? { index: input.index } : {}),
          status: 'queued',
        },
      },
    }) as Message;
  }
  delegateMessage = input.repo.updateMessage({
    ...delegateMessage,
    metadata: {
      ...delegateMessage.metadata,
      delegate: {
        ...(delegateMessage.metadata?.delegate as DelegateMetadata | undefined),
        id: delegateMessage.id,
        parentRunId: input.runId,
        kind: delegateKind,
        ...(input.index !== undefined ? { index: input.index } : {}),
        status: 'running',
      } as NonNullable<Message['metadata']>['delegate'],
    } as Message['metadata'],
  });

  // Clickable pointer in the main channel feed so the delegation is
  // visible without flooding the channel with the delegate's turns.
  if (useChannelThread && parentChannelId) {
    input.conversations.sendMessage({
      organizationId: input.organizationId,
      threadId: parentChannelId,
      channelId: parentChannelId,
      senderId: input.fromMemberId,
      content: `→ Delegated to ${target.name}: ${shortTask}`,
      mentions: [],
      metadata: {
        runId: input.runId,
        delegateMarker: {
          kind: 'start',
          delegationThreadId: threadId,
          to: target.id,
          agentName: target.name,
        },
      },
    });
  }

  startDelegate(input.repo, input.wakeMember, {
    organizationId: input.organizationId,
    memberId: target.id,
    threadId,
    channelId: useChannelThread && parentChannelId ? parentChannelId : threadId,
    messageId: delegateMessage.id,
    byMemberId: input.fromMemberId,
    reason: useChannelThread ? 'mention' : 'dm',
    wakeReason: useChannelThread ? 'mention' : 'dm',
  });

  const ref: DelegateRef = { agentId: target.id, agentName: target.name, threadId, message: delegateMessage };
  if (input.mode === 'non_blocking') {
    return {
      status: 'dispatched',
      agent: target.name,
      agent_id: target.id,
      thread_id: threadId,
      message_id: delegateMessage.id,
      ...(input.index !== undefined ? { delegate_index: input.index } : {}),
    };
  }

  const result = await waitForAgentDelegateReply(
    input.repo,
    input.conversations,
    ref,
    input.timeoutMs,
    input.pollIntervalMs,
  );
  updateDelegateMessageStatus(input.repo, input.organizationId, delegateMessage.id, result.status);
  return result;
}

export function createApiServices(context: ApiServicesContext): ApiServices {
  const retention = new ChannelRetentionService(
    context.repo,
    context.archiveRoot ?? process.env.UJIMA_HOME ?? process.cwd(),
  );

  const wakeMemberPort = new WirePort<
    Parameters<WakeMember>,
    ReturnType<WakeMember>
  >('wakeMember');
  const summarizeConversationPort = new WirePort<
    Parameters<NonNullable<ConversationServiceOptions['summarizeConversation']>>,
    ReturnType<NonNullable<ConversationServiceOptions['summarizeConversation']>>
  >('summarizeConversation');

  // eslint-disable-next-line prefer-const
  let handleMessagePublished: ((msg: Message) => void) | undefined;
  const conversations = new ConversationService(context.repo, context.realtime, {
    archiveStore: retention,
    onMemberAlerted: async (input) => {
      await wakeMemberPort.call(input);
    },
    onMessagePublished: (msg) => handleMessagePublished?.(msg),
    summarizeConversation: (...args) => summarizeConversationPort.call(...args),
    autoCompactConversations: true,
    contextWindowTokens: (organizationId, threadId) => {
      const thread = threadId ? context.repo.getThread(organizationId, threadId) : null;
      return conversationContextWindowTokens({
        team: context.teamStore.getTeam(organizationId),
        members: context.repo.listMembers(organizationId),
        threadMemberIds: thread?.memberIds ?? [],
      });
    },
  });

  const delegateAgentTurn = async (input: {
    organizationId: string;
    fromMemberId: string;
    to?: string;
    name?: string;
    message: string;
    kind?: DelegateKind;
    index?: number;
    runId: string;
    mode?: 'blocking' | 'non_blocking';
    timeoutMs?: number;
    pollIntervalMs?: number;
  }): Promise<AgentDelegateResult> =>
    runAgentDelegateTurn({
      repo: context.repo,
      conversations,
      wakeMember: (input) => wakeMemberPort.call(input),
      ...input,
    });

  const delegateRef = (orgId: string, delegateId: string): DelegateRef => {
    const ctx = resolveDelegateMessage(context.repo, orgId, delegateId);
    return { agentId: ctx.recipientId, agentName: ctx.agentName, threadId: ctx.threadId, message: ctx.msg };
  };

  const getDelegateStatus = async (orgId: string, delegateId: string): Promise<AgentDelegateResult> =>
    collectDelegateResult(context.repo, conversations, delegateRef(orgId, delegateId));

  const waitForDelegatesImpl = async (
    orgId: string,
    delegateIds: string[],
    timeoutMs?: number,
    pollIntervalMs?: number,
  ): Promise<AgentDelegateResult[]> =>
    Promise.all(
      delegateIds.map((delegateId) =>
        waitForAgentDelegateReply(
          context.repo,
          conversations,
          delegateRef(orgId, delegateId),
          timeoutMs,
          pollIntervalMs,
        ),
      ),
    );

  const stopDelegateImpl = async (
    orgId: string,
    delegateId: string,
  ): Promise<{ stopped: boolean; runId?: string }> => {
    const ctx = resolveDelegateMessage(context.repo, orgId, delegateId);
    // Older delegate threads may point at retired ephemeral members.
    retireTempAgent(context.repo, orgId, ctx.recipientId);
    const activeRun = context.repo.findActiveRunForMemberThread?.(
      orgId,
      ctx.recipientId,
      ctx.threadId,
    );
    if (!activeRun) return { stopped: false };
    const cancelledRun = context.repo.saveRun({
      ...activeRun,
      status: 'cancelled',
      summary: (activeRun.summary ?? '') + ' [cancelled by delegator]',
    });
    return { stopped: true, runId: cancelledRun.id };
  };

  const readDelegateThreadImpl = async (
    orgId: string,
    delegateId: string,
    limit?: number,
  ) => {
    const { threadId } = resolveDelegateMessage(context.repo, orgId, delegateId);
    const page = context.repo.listMessages(orgId, threadId, undefined, limit ?? 50);
    return page.data.map((message) => ({
      id: message.id,
      senderId: message.senderId,
      content: message.content,
      createdAt: message.createdAt,
      metadata: message.metadata,
    }));
  };

  const sendToDelegateImpl = async (
    orgId: string,
    delegateId: string,
    message: string,
    fromMemberId: string,
  ): Promise<{ sent: boolean; messageId: string }> => {
    const ctx = resolveDelegateMessage(context.repo, orgId, delegateId, fromMemberId);
    const existingDelegate = ctx.msg.metadata?.delegate as DelegateMetadata | undefined;
    const parentChannelId = existingDelegate?.parentChannelId;
    const followUpDelegateMeta = {
      parentRunId: existingDelegate?.parentRunId,
      ...(parentChannelId ? { parentChannelId } : {}),
      kind: getDelegateKind(ctx.msg),
      index: delegateIndex(ctx.msg),
      status: 'queued' as const,
    };
    // Channel-scoped delegations keep follow-ups inside the
    // `delegate:<uuid>` thread (ctx.threadId) tied to the parent channel,
    // matching the initial seed message — so the conversation stays in one
    // visible thread instead of peeling off into a private DM. DM
    // delegations (no parentChannelId) stay private via sendDirectMessage.
    const followUp = parentChannelId
      ? conversations.sendMessage({
          organizationId: orgId,
          threadId: ctx.threadId,
          channelId: parentChannelId,
          senderId: fromMemberId,
          content: message,
          mentions: [],
          metadata: { delegate: followUpDelegateMeta },
        })
      : conversations.sendDirectMessage({
          organizationId: orgId,
          senderId: fromMemberId,
          recipientId: ctx.recipientId,
          content: message,
          ignore: true,
          metadata: { delegate: followUpDelegateMeta },
        });
    context.repo.updateMessage({
      ...followUp,
      metadata: {
        ...followUp.metadata,
        delegate: {
          ...delegateMetadata(followUp),
          id: followUp.id,
          status: 'running',
        } as NonNullable<Message['metadata']>['delegate'],
      } as Message['metadata'],
    });
    startDelegate(context.repo, (alert) => wakeMemberPort.call(alert), {
      organizationId: orgId,
      memberId: ctx.recipientId,
      threadId: ctx.threadId,
      channelId: parentChannelId ?? ctx.threadId,
      messageId: followUp.id,
      byMemberId: fromMemberId,
      reason: parentChannelId ? 'mention' : 'dm',
      wakeReason: parentChannelId ? 'mention' : 'dm',
    });
    return { sent: true, messageId: followUp.id };
  };

  const delegateHandlers = {
    delegateAgentTurn,
    getDelegateStatus,
    waitForDelegates: waitForDelegatesImpl,
    stopDelegate: stopDelegateImpl,
    readDelegateThread: readDelegateThreadImpl,
    sendToDelegate: sendToDelegateImpl,
  };

  const resumeRunPort = new WirePort<
    [string, string, boolean | undefined, string | undefined],
    Promise<unknown> | unknown
  >('resumeRun');
  const resumeInputRunPort = new WirePort<
    [string, string, boolean | undefined],
    Promise<unknown> | unknown
  >('resumeInputRun');

  const approvalsImpl = new ApprovalService(
    context.repo,
    context.realtime,
    (orgId, runId, allowRun, approvalScope) =>
      resumeRunPort.call(orgId, runId, allowRun, approvalScope),
  );

  const approvalRequester: ApprovalRequester = {
    requestApproval: (input) => approvalsImpl.requestApproval(input),
  };

  const spiritModelResolver =
    context.spiritModelResolver ??
    createSpiritModelResolver(context.teamStore, context.repo);
  summarizeConversationPort.bind(async (messages, mode, runSteps, abortSignal) => {
    const agent = [...messages]
      .reverse()
      .map((message) => context.repo.getMember(message.organizationId, message.senderId))
      .find((member) => member?.kind === AGENT_KIND && !member.retiredAt)
      ?? context.repo
        .listMembers(messages[0]?.organizationId ?? '')
        .find((member) => member.kind === AGENT_KIND && !member.retiredAt);
    if (!agent || !messages[0]) {
      throw new Error('No active agent is available to summarize this conversation.');
    }
    return buildConversationSummaryViaLlm({
      messages,
      runSteps,
      mode,
      abortSignal,
      model: await spiritModelResolver({
        organizationId: messages[0].organizationId,
        memberId: agent.id,
        role: 'worker',
        reasoningEffort: 'none',
      }),
    });
  });
  const goals = new GoalSystemService(
    context.repo,
    (orgId, runId, allowRun) => resumeInputRunPort.call(orgId, runId, allowRun),
    conversations,
  );

  // storagePath column is canonical `agent-generated/<org>/<run>/<id>.<ext>`,
  // joined against attachmentStoreRoot by the web API + LRU sweeper.
  // Writers join the bare path against the agent-generated subroot.
  const ujimaHome = context.archiveRoot ?? process.env.UJIMA_HOME ?? process.cwd();
  const attachmentStoreRoot = join(ujimaHome, 'attachments');
  const agentAttachmentRoot = join(attachmentStoreRoot, 'agent-generated');

  const approvedRunScopes = new ApprovedRunScopeTracker();

  const innerTools = new ToolServiceImpl(
    context.teamStore,
    context.repo,
    approvalRequester,
    conversations,
    goals,
    context.realtime,
    delegateHandlers,
    approvedRunScopes,
    context.mcpPool,
    spiritModelResolver,
    undefined,
    agentAttachmentRoot,
    attachmentStoreRoot,
  );

  const tools = createPermissionGatedToolService(
    innerTools,
    context.permissions,
    context.buildPermissionContext,
    approvedRunScopes,
    approvalRequester.requestApproval,
    (invocation, approvalId) => {
      saveBlockedToolRunStep(
        context.repo,
        invocation,
        { status: 'waiting_for_approval', approvalId },
        'ok',
      );
    },
    (invocation, decision) => {
      saveBlockedToolRunStep(
        context.repo,
        invocation,
        {
          status: 'blocked',
          code: decision.code,
          error: decision.reason,
        },
        'blocked',
      );
    },
  );

  const mcpToolResolverPort = new WirePort<
    [Parameters<McpToolResolver>[0]],
    ReturnType<McpToolResolver>
  >('mcpToolResolver');
  const ai = new AiService(
    context.teamStore,
    context.repo,
    tools,
    (input) => mcpToolResolverPort.call(input),
  );

  // Phase 2.C.1 — single shared in-memory registry. SpiritService writes
  // (spawn/retire/complete) and reads on every alert.
  const activeSpirits = new ActiveSpiritRegistry();

  // Shared audit writer for agent-attachment events + the existing
  // attachment-request flow. Declared early so the capture closure
  // below can pass it in.
  const attachmentAuditWriter = createConnectorAuditWriter({ repo: context.repo });

  const attachmentCaptureClosure: AttachmentCaptureClosure = (input) => {
    const server = context.repo.getMcpServer(input.organizationId, input.serverId);
    const registryHint = server ? findRegistryMatch(server)?.capturesAttachments : undefined;
    return captureToolResultAttachments(
      {
        repo: context.repo,
        agentAttachmentRoot,
        attachmentStoreRoot,
        audit: attachmentAuditWriter,
      },
      {
        organizationId: input.organizationId,
        runId: input.runId,
        memberId: input.memberId,
        serverId: input.serverId,
        toolName: input.toolName,
        toolCallId: input.toolCallId,
        toolResult: input.toolResult,
        registryHint,
      },
    );
  };

  const spirits = new SpiritService(
    context.teamStore,
    context.repo,
    context.realtime,
    tools,
    {
      conversations,
      modelResolver: spiritModelResolver,
      registry: activeSpirits,
      mcpPool: context.mcpPool,
      // PR 11 — wire the §17.5.6 attachment-request surface so
      // request_attachment (registered in V2 spawn) can fire an
      // approval card via the active ApprovalService.
      attachmentApprovalRequester: (input) =>
        approvalsImpl.requestAttachmentApproval(input),
      attachmentCapture: attachmentCaptureClosure,
    },
  );

  // Plug SpiritService's MCP tool resolver into AiService now that
  // both exist. This is what gives the wake-run path (advanceRun ->
  // generateRunReply) access to MCP tools — without it, an agent with
  // a Playwright MCP attached wakes via @mention and answers "I don't
  // have a Playwright tool" because the AI-SDK palette and the system
  // prompt only ever saw the baseline channel tools.
  // Routes through the §3.5 rule 3 flag gate: dispatch-enabled orgs
  // get the V2 spawn (catalog + meta-tools + §12 audit emitters);
  // others get byte-for-byte legacy. Without this the wake-run path
  // bypassed the flag and DM → agent calls produced zero connector_*
  // events even when V2 was on.
  mcpToolResolverPort.bind((ctx) => spirits.buildMcpToolDefinitionsRouted(ctx));
  const runs = spirits;
  resumeRunPort.bind((orgId, runId, allowRun = true, approvalScope) =>
    spirits.resumeAfterApproval(orgId, runId, allowRun, approvalScope));
  resumeInputRunPort.bind((orgId, runId, allowRun = true) =>
    spirits.resumeAfterInput(orgId, runId, allowRun));
  // Hydrate the in-memory registry from persisted spirits BEFORE alert
  // handling begins. Without this, a daemon restart would see an empty
  // registry and fall through to regular wake runs for already-active work.
  spirits.bootstrapAll();

  // Workflows (SOP engine). The engine is pure + decoupled; the live adapter
  // binds its effect ports to Spirit runs / goals / conversations / FS. The
  // tool service is late-bound to the engine (it couldn't exist until now).
  const workflowEffects = new LiveWorkflowEffects({
    repo: context.repo,
    conversations,
    goals,
    spirits: { createRun: (runInput) => spirits.createRun(runInput) },
    getWorkspaceRoot: (orgId) => context.teamStore.getTeam(orgId)?.workspace.root,
    realtime: context.realtime,
  });
  const workflowEngine = new WorkflowEngineService(context.repo, workflowEffects);
  workflowEffects.setEngine(workflowEngine);
  innerTools.setWorkflowEngine(workflowEngine);

  const wakeMemberDeps = {
    spirits,
    runs: spirits,
    realtime: context.realtime,
    repo: context.repo,
    conversations,
  };

  // Wake routing — replaces the simple `runs.createRun` fan-out.
  // The dispatch result is a discriminated union; only
  // `no-active-spirit` falls through to the regular run loop. A
  // `debounced` result means the supervisor intentionally suppressed
  // the alert (second mention in a 2s burst) — falling through there
  // would spawn a duplicate run that defeats the debounce.
  wakeMemberPort.bind((input) => wakeMemberWithFailureEvents(wakeMemberDeps, input));

  const authDomain = createAuthDomain({
    repo: context.repo,
    teamStore: context.teamStore,
    workspaces: context.workspaces,
    archiveRoot: context.archiveRoot ?? process.env.UJIMA_HOME ?? process.cwd(),
  });
  const { auth, bootstrap, onboarding, workspaces, pluginRegistry, getOrganizationIdsForSweep } = authDomain;

  const schedulerDomain = createSchedulerDomain({
    repo: context.repo,
    teamStore: context.teamStore,
    realtime: context.realtime,
    conversations,
    wakeMember: (alert) => wakeMemberPort.call(alert),
    tools,
    ai,
    goals,
    workflowEngine,
    attachmentStoreRoot,
    getOrganizationIdsForSweep,
  });
  const { memoryReview, scheduler, trajectory } = schedulerDomain;
  const { notifications } = createNotificationsDomain({ repo: context.repo });
  handleMessagePublished = (msg) => {
    // `@workflow <name> <input>` from a human starts a workflow run in this
    // thread. Gated to real human messages so the engine's own system prompts
    // and agent replies can't re-trigger it.
    const trimmed = (msg.content ?? '').trim();
    // Accepts both "@workflow <name> <input>" and the composer's asset token
    // "@workflow:<name> <input>".
    const wfMatch = /^@workflow[:\s]+([^\s:]+)\s*([\s\S]*)$/i.exec(trimmed);
    let wfName = wfMatch?.[1];
    if (wfName) {
      try {
        wfName = decodeURIComponent(wfName);
      } catch {
        // keep raw name if it isn't valid percent-encoding
      }
    }
    if (wfName && msg.senderKind === 'human' && msg.senderId !== 'system' && msg.threadId) {
      const threadId = msg.threadId;
      const channelId = msg.channelId ?? threadId;
      void workflowEngine
        .startRun({
          organizationId: msg.organizationId,
          definitionName: wfName,
          input: (wfMatch?.[2] ?? '').trim(),
          initiatedBy: msg.senderId,
          channelId,
          threadId,
        })
        .catch((err) => {
          conversations.publishMessage(
            buildSystemMessage({
              organizationId: msg.organizationId,
              threadId,
              channelId: msg.channelId,
              content: `⚠️ Could not start workflow "${wfName}": ${err instanceof Error ? err.message : String(err)}`,
            }),
            [],
            undefined,
            { wakePolicy: 'never' },
          );
        });
      return;
    }
    if (msg.senderId !== '__ujima_scheduler__') {
      const id = msg.channelId ?? msg.threadId;
      if (!id) return;
      let channelName = id;
      if (id.startsWith('self:')) {
        const m = context.repo.getMember(msg.organizationId, id.slice(5));
        channelName = m ? `${m.name} (self)` : 'Self';
      } else if (id.startsWith('dm:')) {
        const parts = id.split(':');
        const other = parts[2] || parts[1] || '';
        const m = other ? context.repo.getMember(msg.organizationId, other) : null;
        channelName = m ? `DM with @${m.name}` : 'DM';
      } else {
        const ch = context.repo.getChannel(msg.organizationId, id);
        if (ch?.name) channelName = ch.name;
      }
      void notifications.notifyMessage({
        organizationId: msg.organizationId,
        channelName,
        senderName: context.repo.getMember(msg.organizationId, msg.senderId)?.name ?? msg.senderId,
        content: msg.content ?? '',
      });
    }
  };
  notifications.setApprovalResolver(async (orgId, approvalId, status) => {
    await approvalsImpl.resolveApproval({ organizationId: orgId, approvalId, status });
  });
  approvalsImpl.setOnApprovalRequested((input) => {
    void notifications.notifyApproval({
      organizationId: input.organizationId,
      requesterName:
        context.repo.getMember(input.organizationId, input.requestedBy)?.name ??
        input.requestedBy,
      resourceType: input.resourceType,
      action: input.action,
      resourcePath: input.resourcePath,
      approvalId: input.approvalId,
    });
  });
  const adminDomain = createAdminDomain({
    repo: context.repo,
    teamStore: context.teamStore,
    approvals: approvalsImpl,
    conversations,
    spirits,
  });
  const { settings, taskSessions, mcpRegistry, tierCuration, governance } = adminDomain;

  // PR 11 — wire the §17.5.6 attachment-request resolution handler.
  // On approve, write the attachment row (channel or per-agent) via
  // the same McpRegistryService surface the settings UI uses, so the
  // audit + UNIQUE-constraint shape stays identical. On reject, emit
  // the attachment_request_resolved audit row only.
  approvalsImpl.setAttachmentApprovalResolver((input) => {
    // PR 11 (bot fix) — search_catalog returns `registry:<entryId>`
    // synthetic ids for marketplace entries the org has never
    // instantiated. Those ids can't be passed to
    // mcpRegistry.attach{,ServerToChannel} because requireServer
    // would reject them — the attach surface needs a real
    // mcp_servers row. Materialise the registry entry into a real
    // org MCP first, then use the returned serverId for the
    // attachment.
    //
    // The instantiation is scope-discipline-conscious: we do it
    // ONLY when the attachment is being approved (input.approved
    // === true). A rejection should never spawn a server row, and
    // a previously-instantiated entry stays untouched.
    //
    // Failure paths: if the registry entry is missing (unknown id)
    // OR `create()` rejects (name clash, validation), the outer
    // try/catch logs a warning and the approval stays resolved
    // without an attachment row. The operator sees the resolved
    // approval in the activity feed without the connector — they
    // can retry the attach manually via the settings UI.
    // PR 11 (bot fix) — split attach vs audit handling. Earlier this
    // wrapped both in one try/catch and silently swallowed attach
    // failures (registry instantiation rejection, name clash,
    // duplicate row, transient repo error). The approval was already
    // resolved by then, so the run resumed but the operator had no
    // surfaced error and the attachment_request_resolved audit row
    // never landed. Now: attach runs in its own try; whether it
    // succeeded or threw, the audit row ALWAYS lands with a
    // resolution value that distinguishes the outcomes.
    let serverIdForAttach = input.payload.serverId;
    let attachOk = false;
    let attachError: Error | undefined;
    if (input.approved) {
      try {
        if (serverIdForAttach.startsWith('registry:')) {
          const registryId = serverIdForAttach.slice('registry:'.length);
          const entry = findRegistryEntry(registryId);
          if (!entry) {
            throw new Error(`Registry entry not found: ${registryId}`);
          }
          // Re-check by URL/command in case another path already
          // instantiated this entry between search_catalog and
          // resolve-approval. buildSearchCorpus dedupes at search
          // time but a parallel attach via the settings UI could
          // race in between.
          const existing = context.repo
            .listMcpServers(input.organizationId)
            .find((s) => findRegistryMatch(s)?.id === entry.id);
          if (existing) {
            serverIdForAttach = existing.id;
          } else {
            const created = mcpRegistry.create({
              organizationId: input.organizationId,
              name: entry.name,
              description: entry.description,
              category: entry.category,
              transport: entry.defaults.transport,
              command: entry.defaults.command,
              args: entry.defaults.args,
              url: entry.defaults.url,
              isolation: entry.defaults.isolation,
              createdBy: input.resolverMemberId ?? 'system:attachment_request',
            });
            serverIdForAttach = created.id;
            // Auto-test the freshly instantiated MCP so the tool cache
            // populates without forcing the operator into Settings →
            // MCPs → Test. For credential-less connectors (fetch,
            // memory, sequential-thinking, etc.) this just works — the
            // listTools call returns the inventory and saveMcpToolCache
            // writes it. For connectors that need secrets (GitHub PAT,
            // Slack OAuth, etc.) the listTools call will fail; we log
            // a warn and the operator still gets the attachment row
            // PLUS a settings-UI affordance to fill in creds. Without
            // this, the model attached the connector but immediately
            // told the operator to "run Test in Settings" — exactly
            // the failure mode the live test caught.
            //
            // Fire-and-forget: mcpRegistry.test is async but the
            // resolver callback is sync. .catch swallows the rejection
            // (already logged inside test()) so an unhandled rejection
            // doesn't blow up the resolver. The test result lands in
            // the cache before the agent's NEXT spawn that hits this
            // server, which is when get_connector_tools would consult
            // the cache.
            void mcpRegistry
              .test(input.organizationId, created.id)
              .catch((err) => {
                console.warn(
                  `[attachment-approval] auto-test failed for instantiated MCP "${entry.name}" — operator must complete setup via Settings → MCPs`,
                  err,
                );
              });
          }
        }
        if (input.payload.target === 'channel') {
          mcpRegistry.attachServerToChannel({
            organizationId: input.organizationId,
            channelId: input.payload.targetId,
            mcpServerId: serverIdForAttach,
          });
        } else {
          mcpRegistry.attach({
            organizationId: input.organizationId,
            memberId: input.payload.targetId,
            mcpServerId: serverIdForAttach,
          });
        }
        attachOk = true;
      } catch (err) {
        attachError = err instanceof Error ? err : new Error(String(err));
        console.warn(
          '[attachment-approval] attach failed; approval already resolved, audit will fire with resolution=attach_failed',
          attachError,
        );
      }
    }

    // Audit emit ALWAYS runs, in its own try. The connector-audit
    // writer is itself best-effort (PR 8) so the inner saveAuditEvent
    // can drop without throwing, but we still wrap defensively here
    // so a future writer-level throw can't take down the closure.
    try {
      attachmentAuditWriter.attachmentRequestResolved({
        organizationId: input.organizationId,
        resolverMemberId: input.resolverMemberId,
        approvalId: input.approvalId,
        ...(input.runId ? { runId: input.runId } : {}),
        // Audit carries the RESOLVED serverId (post-instantiation
        // for registry entries) so operators can grep their audit
        // log without translating registry:<id> synthetic ids
        // separately. On attach failure, this is the
        // partially-resolved id (the registry instantiation may
        // have succeeded before the actual attach threw).
        serverId: serverIdForAttach,
        target: input.payload.target,
        targetId: input.payload.targetId,
        resolution: !input.approved
          ? 'rejected'
          : attachOk
            // PR 11 ships single-grant approval — the action grant
            // defaults to "Allow once" and re-prompts at the
            // standard §5.2 card on the next invoke. PR 11.5 will
            // add the two-grant card variant; until then the audit
            // value is always `attached_allow_action` for
            // successful approvals.
            ? 'attached_allow_action'
            : 'attach_failed',
      });
    } catch (auditErr) {
      console.warn(
        '[attachment-approval] audit row emit failed; attach state preserved in attachment row',
        auditErr,
      );
    }
  });

  // tierCuration and governance are already constructed inside createAdminDomain.
  // pluginRegistry is already constructed above, near OnboardingService.

  // Bet 5 (Hermes review) — trajectory JSONL projection. One JSONL
  // line per completed run, gated by env var. Fire-and-forget, no
  // schema, no service dependencies: pure projection over runs +
  // run_steps + messages tables we already keep.
  // trajectory is already constructed inside createSchedulerDomain.

  /** Give results the delegating agent has not seen to it, once its own run is over. */
  const handBackDelegateResults = (parentRun: RunState, delegateIds: string[]): void => {
    if (!runIsTerminal(parentRun.status) || parentRun.status === 'cancelled') return;
    const { organizationId, threadId } = parentRun;
    const thread = threadId ? context.repo.getThread(organizationId, threadId) : null;
    if (!threadId || !thread) return;
    const results = delegateIds.flatMap((delegateId) => {
      const message = context.repo.getMessage(organizationId, delegateId);
      if (!message || delegateMetadata(message)?.returned) return [];
      const result = collectDelegateResult(context.repo, conversations, delegateRef(organizationId, delegateId));
      return ['completed', 'no_reply', 'delegate_failed'].includes(result.status) ? [result] : [];
    });
    const last = results.at(-1);
    if (!last) return;
    const handback = conversations.publishMessage(
      buildSystemMessage({
        organizationId,
        threadId,
        channelId: thread.channelId ?? undefined,
        content: results
          .map((result) => `Delegate result from ${result.agent}:\n${result.reply_content?.trim() || result.error?.trim() || 'No reply.'}`)
          .join('\n\n'),
        metadata: { runId: parentRun.id },
      }),
      [],
      undefined,
      { suppressDmAlerts: true, wakePolicy: 'never' },
    );
    // Not awaited: the wake settles only when the parent's next run has ended.
    void Promise.resolve(
      wakeMemberPort.call({
        organizationId,
        memberId: parentRun.agentId,
        threadId,
        channelId: thread.channelId ?? threadId,
        messageId: handback.id,
        byMemberId: last.agent_id,
        reason: 'delegate_complete',
        wakeReason: 'delegate_complete',
      }),
    ).catch((error) => console.error('[delegate] could not wake the delegating agent:', errMessage(error)));
  };

  // Late-bind the run-completed hook. The single hook routes to
  // the workflow engine (child-run → node-run correlation + completion
  // decisions), drain-pending-member-alert, memory-review's turn
  // counter, and the trajectory writer.
  spirits.setRunCompletedHook(async (run) => {
    // If this run backs a workflow node, the engine captures its envelope +
    // advances the graph. It ignores non-workflow runs and non-terminal
    // statuses itself (a run paused for tool approval / input re-fires this
    // hook when it resumes).
    await workflowEngine.handleAgentRunCompleted({
      organizationId: run.organizationId,
      runId: run.id,
      status: run.status,
    });

    const sourceMsg = run.sourceMessageId
      ? context.repo.getMessage(run.organizationId, run.sourceMessageId)
      : null;
    const delegate = delegateMetadata(sourceMsg);
    if (sourceMsg && delegate) {
      updateDelegateMessageStatus(
        context.repo,
        run.organizationId,
        sourceMsg.id,
        run.status === 'completed' || run.status === 'cancelled' || runIsWaitingOnHuman(run.status)
          ? run.status
          : 'delegate_failed',
      );
      // A run that waits for a person is not over: it goes on after the answer.
      if (runIsTerminal(run.status)) {
        retireTempAgent(context.repo, run.organizationId, run.agentId);
        const parentRun = delegate.parentRunId
          ? context.repo.getRun(run.organizationId, delegate.parentRunId)
          : null;
        if (parentRun && run.status !== 'cancelled') handBackDelegateResults(parentRun, [sourceMsg.id]);
      }
    }
    // Delegates that ended while this run was still at work and that it never asked about.
    handBackDelegateResults(run, startedDelegateIds(context.repo, run));
    await drainPendingThreadAlertAfterRun(context.repo, run, async (pending) => {
      await wakeMemberWithFailureEvents(wakeMemberDeps, pending);
    });
    try {
      const team = context.teamStore.getTeam(run.organizationId);
      const workspaceRoot = team?.workspace.root;
      if (workspaceRoot) {
        void trajectory.record({ run, repo: context.repo, workspaceRoot });
      }
    } catch {
      // best-effort
    }

    // Memory-review counter — only ticks for publishing terminators
    // so empty wakes and silent acks don't burn the nudge.
    const isPublishing =
      run.terminatingTool === 'channel.reply' ||
      run.terminatingTool === 'channel.post' ||
      run.terminatingTool === 'message';
    if (isPublishing && run.threadId) {
      const channelId = context.repo.getThread(run.organizationId, run.threadId)?.channelId;
      memoryReview.noteTurn({
        organizationId: run.organizationId,
        memberId: run.agentId,
        channelId,
        runId: run.id,
      });
    }
  });

  return {
    ai,
    tools,
    conversations,
    retention,
    runs,
    approvals: approvalsImpl,
    auth,
    bootstrap,
    teamStore: context.teamStore,
    onboarding,
    settings,
    workspaces,
    taskSessions,
    goals,
    spirits,
    scheduler,
    notifications,
    activeSpirits,
    mcpRegistry,
    tierCuration,
    governance,
    pluginRegistry,
    workflowEngine,
  };
}
