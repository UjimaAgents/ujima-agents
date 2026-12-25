import type { SqliteDbHandle as DbHandle } from '@ujima/context-store';
import type { ApprovalRequest } from '@ujima/shared';
import { createInMemorySecretStore, type SecretStore } from '../secret-store.js';
import {
  deleteAgentAttachment, findAgentAttachmentByToolCall, getAgentAttachment,
  listAgentAttachmentsForRun, listExpiredUnpinnedAgentAttachments, pinAgentAttachmentToMessage,
  saveAgentAttachment, sumAgentAttachmentBytes,
} from './agent-attachments.js';
import {
  countAgentToolAttachments, deleteAgentToolAttachment, deleteAgentToolAttachmentsForAgent,
  listAgentToolAttachments, listAgentsForTool, saveAgentToolAttachment,
} from './agent-tool-attachments.js';
import {
  deleteApproval, getApproval, hasApprovalGrant, listPendingApprovals, saveApproval,
  resolveApproval as resolveApprovalRecord,
} from './approvals.js';
import {
  deleteAttachment, getAttachment, linkAttachmentsToMessage, listMessageAttachments,
  saveAttachment,
} from './attachments.js';
import { listAuditEvents, saveAuditEvent } from './audit.js';
import {
  findAuthUsersByEmail, getAuthSessionByTokenHash, getAuthUserById, getAuthUserByMember,
  getAuthUserCredentials, revokeAuthSession, revokeAuthSessionsForMember, saveAuthSession,
  saveAuthUser, touchAuthSession,
} from './auth.js';
import { getBootstrapSnapshot } from './bootstrap.js';
import {
  deleteChannelMcpAttachment, listChannelMcpAttachments, listChannelMcpAttachmentsForMember,
  saveChannelMcpAttachment, updateChannelAttachmentTier,
} from './channel-mcp-attachments.js';
import {
  deleteChannel, getChannel, getChannelMemberMode, listAllChannels, listChannelMemberModes,
  listChannelMemberModesForChannel, listChannels, removeChannelMemberMode, saveChannel,
  setChannelMemberMode, setChannelMembers,
} from './channels.js';
import {
  getConfigFieldOwnership, listConfigFieldOwnership, saveConfigFieldOwnership,
} from './config-ownership.js';
import {
  getConversationRead as readConversationRead, saveConversationRead as writeConversationRead,
} from './conversation-reads.js';
import {
  appendDecisionLogEntry, findDecisionBySourceMessage, listDecisionLogForChannel,
} from './decision-log.js';
import {
  deleteGoalTasks, getGoal, getGoalByChannel, getGoalTask, getInteractiveQuestion,
  listGoalTasks, listGoalTasksByOrganization, listGoals, listGoalsByChannel,
  listInteractiveQuestionsByRunId, listPendingInteractiveQuestions, saveGoal, saveGoalTask,
  saveInteractiveQuestion, setGoalTaskLastNudgedAt, updateGoalTaskStatus,
} from './goals.js';
import { getGovernancePolicyForOrg, saveGovernancePolicyForOrg } from './governance-policy-store.js';
import { deleteGovernanceRule, listGovernanceRules, saveGovernanceRule } from './governance-rules.js';
import {
  deleteAgentMcpAttachment, deleteMcpServer, getMcpServer, getMcpServerByName, getMcpToolCache,
  listAgentMcpAttachments, listAttachedServersForSpirit, listMcpServerAttachments,
  listMcpServers, saveAgentMcpAttachment, saveMcpServer, saveMcpToolCache, updateAttachmentTier,
} from './mcp-servers.js';
import {
  deleteMcpToolClassification, getMcpToolClassification, listMcpToolClassifications,
  seedInferredClassifications, upsertMcpToolClassification,
} from './mcp-tool-classifications.js';
import { getMember, listMembers, saveMember } from './members.js';
import {
  deleteExpiredMemoryEntries, deleteMemoryEntry, recallMemoryEntries, upsertMemoryEntry,
} from './memory-entries.js';
import { deleteMemory, getMemory, listMemories, listOrgMemories, saveMemory } from './memory.js';
import { listMessageMentions, replaceMessageMentions } from './message-mentions.js';
import {
  countMessagesSince, countUncompactedMessageChars, findMessageByClientId,
  getLatestHumanMessageInThread, getMessage, listChannelMessages, listMessages, saveMessage,
  searchChannelMessages, updateMessage,
} from './messages.js';
import {
  deleteNotificationChannel, getNotificationChannel, listNotificationChannels,
  saveNotificationChannel,
} from './notification-channels.js';
import {
  deleteOrganizationData, deleteWorkspaceSetting, findOrganizationIdByWorkspaceSetting,
  getLatestOrganization, getOrganization, getWorkspaceSetting, listOrganizations,
  listOrganizationsForUser, listOrganizationsWithSignIn, listProviderCredentials,
  organizationHasAuthUsers, saveOrganization, saveWorkspaceSetting,
  deleteProviderCredential as removeProviderCredential,
  getProviderCredential as readProviderCredential,
  saveProviderCredential as writeProviderCredential,
} from './organization.js';
import {
  appendProcedureRevision, listProcedureRevisions, listRunProceduresApplied,
  recordRunProceduresApplied,
} from './procedure-revisions.js';
import { listRunSteps, listRunStepsByRunIds, saveRunStep } from './run-steps.js';
import {
  findActiveRunForMemberThread, getRun, listActiveRuns, listRuns, listRunsByIds, listThreadRuns,
  saveRun,
} from './runs.js';
import {
  deleteScheduledJob, getScheduledJob, listDueJobsGlobally, listScheduledJobs, saveScheduledJob,
} from './scheduled-jobs.js';
import {
  deleteSelfImprovementReview, getSelfImprovementReview, listSelfImprovementReviews,
  listSelfImprovementReviewsByRun, saveSelfImprovementReview,
} from './self-improvement-reviews.js';
import {
  getSpirit, getSpiritByRunId, getSpiritByTriple, listActiveSpiritsForMember,
  listSpiritsForSession, saveSpirit,
} from './spirits.js';
import {
  findOpenTaskSessionForChannel, getTaskSession, getTaskSessionByChannel, getTaskSessionBySlug,
  listTaskSessions, saveTaskSession, updateTaskSessionStatus,
} from './task-sessions.js';
import { ensureThread, getThread, saveThread } from './threads.js';
import {
  listTierCurationSuggestions, saveTierCurationSuggestion, updateTierCurationSuggestionStatus,
} from './tier-curation.js';
import {
  clearPendingWakeIntents, enqueueWakeIntent, hasPendingWakeIntent, listPendingWakeIntents,
  markWakeIntentDispatched, markWakeIntentDropped,
} from './wake-intents.js';
import {
  deleteWorkflowDefinition, getWorkflowDefinition, getWorkflowDefinitionByName,
  getWorkflowNodeRun, getWorkflowNodeRunByChildRun, getWorkflowNodeRunByNode, getWorkflowRun,
  listWorkflowDefinitions, listWorkflowDefinitionsForChannel, listWorkflowNodeRuns,
  listWorkflowRuns, listWorkflowRunsByStatus, saveWorkflowDefinition, saveWorkflowNodeRun,
  saveWorkflowRun,
} from './workflow-store.js';
import { deleteWorkspaceFile, searchWorkspaceFiles, upsertWorkspaceFile } from './workspace-files.js';
import { getWorkspaceMember, listWorkspaceMembers, saveWorkspaceMember } from './workspace-members.js';
import { createPluginRepository, type PluginRepository } from './plugins.js';

export type { StoredAuthSession, StoredAuthUser } from './auth.js';
export type { BootstrapSnapshot } from './bootstrap.js';
export type { PaginatedChannels } from './channels.js';
export type { PaginatedMessages } from './messages.js';
export type { PaginatedRuns } from './runs.js';
export type { NotificationChannelRow } from './notification-channels.js';
export type { GovernanceRuleRow } from './governance-rules.js';

/**
 * The functions that Repository offers under the same name, without their
 * first argument, the database. To add a method, list its function here.
 */
const databaseFunctions = {
  // agent-attachments
  deleteAgentAttachment, findAgentAttachmentByToolCall, getAgentAttachment,
  listAgentAttachmentsForRun, listExpiredUnpinnedAgentAttachments, pinAgentAttachmentToMessage,
  saveAgentAttachment, sumAgentAttachmentBytes,
  // agent-tool-attachments
  countAgentToolAttachments, deleteAgentToolAttachment, deleteAgentToolAttachmentsForAgent,
  listAgentToolAttachments, listAgentsForTool, saveAgentToolAttachment,
  // approvals
  deleteApproval, getApproval, hasApprovalGrant, listPendingApprovals, saveApproval,
  // attachments
  deleteAttachment, getAttachment, linkAttachmentsToMessage, listMessageAttachments,
  saveAttachment,
  // audit
  listAuditEvents, saveAuditEvent,
  // auth
  findAuthUsersByEmail, getAuthSessionByTokenHash, getAuthUserById, getAuthUserByMember,
  getAuthUserCredentials, revokeAuthSession, revokeAuthSessionsForMember, saveAuthSession,
  saveAuthUser, touchAuthSession,
  // bootstrap
  getBootstrapSnapshot,
  // channel-mcp-attachments
  deleteChannelMcpAttachment, listChannelMcpAttachments, listChannelMcpAttachmentsForMember,
  saveChannelMcpAttachment, updateChannelAttachmentTier,
  // channels
  deleteChannel, deleteChannelMemberMode: removeChannelMemberMode, getChannel,
  getChannelMemberMode, listAllChannels, listChannelMemberModes,
  listChannelMemberModesForChannel, listChannels, saveChannel, setChannelMemberMode,
  setChannelMembers,
  // config-ownership
  getConfigFieldOwnership, listConfigFieldOwnership, saveConfigFieldOwnership,
  // decision-log
  appendDecisionLogEntry, findDecisionBySourceMessage, listDecisionLogForChannel,
  // goals
  deleteGoalTasks, getGoal, getGoalByChannel, getGoalTask, getInteractiveQuestion,
  listGoalTasks, listGoalTasksByOrganization, listGoals, listGoalsByChannel,
  listInteractiveQuestionsByRunId, listPendingInteractiveQuestions, saveGoal, saveGoalTask,
  saveInteractiveQuestion, setGoalTaskLastNudgedAt, updateGoalTaskStatus,
  // governance-policy-store
  getGovernancePolicy: getGovernancePolicyForOrg,
  saveGovernancePolicy: saveGovernancePolicyForOrg,
  // governance-rules
  deleteGovernanceRule, listGovernanceRules, saveGovernanceRule,
  // mcp-servers
  deleteAgentMcpAttachment, deleteMcpServer, getMcpServer, getMcpServerByName, getMcpToolCache,
  listAgentMcpAttachments, listAttachedServersForSpirit, listMcpServerAttachments,
  listMcpServers, saveAgentMcpAttachment, saveMcpServer, saveMcpToolCache, updateAttachmentTier,
  // mcp-tool-classifications
  deleteMcpToolClassification, getMcpToolClassification, listMcpToolClassifications,
  seedInferredClassifications, upsertMcpToolClassification,
  // members
  getMember, listMembers, saveMember,
  // memory-entries
  deleteExpiredMemoryEntries, deleteMemoryEntry, recallMemoryEntries, upsertMemoryEntry,
  // memory
  deleteMemory, getMemory, listMemories, listOrgMemories, saveMemory,
  // message-mentions
  listMessageMentions, replaceMessageMentions,
  // messages
  countMessagesSince, countUncompactedMessageChars, findMessageByClientId,
  getLatestHumanMessageInThread, getMessage, listChannelMessages, listMessages, saveMessage,
  searchChannelMessages, updateMessage,
  // notification-channels
  deleteNotificationChannel, getNotificationChannel, listNotificationChannels,
  saveNotificationChannel,
  // organization
  deleteOrganizationData, deleteWorkspaceSetting, findOrganizationIdByWorkspaceSetting,
  getLatestOrganization, getOrganization, getWorkspaceSetting, listOrganizations,
  listOrganizationsForUser, listOrganizationsWithSignIn, listProviderCredentials,
  organizationHasAuthUsers, saveOrganization, saveWorkspaceSetting,
  // procedure-revisions
  appendProcedureRevision, listProcedureRevisions, listRunProceduresApplied,
  recordProceduresApplied: recordRunProceduresApplied,
  // run-steps
  listRunSteps, listRunStepsByRunIds, saveRunStep,
  // runs
  findActiveRunForMemberThread, getRun, listActiveRuns, listRuns, listRunsByIds, listThreadRuns,
  saveRun,
  // scheduled-jobs
  deleteScheduledJob, getScheduledJob, listDueJobsGlobally, listScheduledJobs, saveScheduledJob,
  // self-improvement-reviews
  deleteSelfImprovementReview, getSelfImprovementReview, listSelfImprovementReviews,
  listSelfImprovementReviewsByRun, saveSelfImprovementReview,
  // spirits
  getSpirit, getSpiritByRunId, getSpiritByTriple, listActiveSpiritsForMember,
  listSpiritsForSession, saveSpirit,
  // task-sessions
  findOpenTaskSessionForChannel, getTaskSession, getTaskSessionByChannel, getTaskSessionBySlug,
  listTaskSessions, saveTaskSession, updateTaskSessionStatus,
  // threads
  ensureThread, getThread, saveThread,
  // tier-curation
  listTierCurationSuggestions, saveTierCurationSuggestion, updateTierCurationSuggestionStatus,
  // wake-intents
  clearPendingWakeIntents, enqueueWakeIntent, hasPendingWakeIntent, listPendingWakeIntents,
  markWakeIntentDispatched, markWakeIntentDropped,
  // workflow-store
  deleteWorkflowDefinition, getWorkflowDefinition, getWorkflowDefinitionByName,
  getWorkflowNodeRun, getWorkflowNodeRunByChildRun, getWorkflowNodeRunByNode, getWorkflowRun,
  listWorkflowDefinitions, listWorkflowDefinitionsForChannel, listWorkflowNodeRuns,
  listWorkflowRuns, listWorkflowRunsByStatus, saveWorkflowDefinition, saveWorkflowNodeRun,
  saveWorkflowRun,
  // workspace-files
  deleteWorkspaceFile, searchWorkspaceFiles, upsertWorkspaceFile,
  // workspace-members
  getWorkspaceMember, listWorkspaceMembers, saveWorkspaceMember,
};

type WithoutDatabase<Functions> = {
  [Name in keyof Functions]: Functions[Name] extends (db: DbHandle, ...args: infer Args) => infer Result
    ? (...args: Args) => Result
    : never;
};

function bindDatabase<Functions extends Record<string, (db: DbHandle, ...args: never[]) => unknown>>(
  db: DbHandle,
  functions: Functions,
): WithoutDatabase<Functions> {
  return Object.fromEntries(
    Object.entries(functions).map(([name, run]) => [name, run.bind(null, db)]),
  ) as WithoutDatabase<Functions>;
}

// eslint-disable-next-line @typescript-eslint/no-extraneous-class -- As a base class, it lets methods written out in Repository win over bound ones.
const DatabaseMethods = class {
  constructor(db: DbHandle) {
    Object.assign(this, bindDatabase(db, databaseFunctions), createPluginRepository(db));
  }
} as new (db: DbHandle) => WithoutDatabase<typeof databaseFunctions> & PluginRepository;

export class Repository extends DatabaseMethods {
  private readonly secrets: SecretStore;

  constructor(private readonly db: DbHandle, secrets?: SecretStore) {
    super(db);
    // Default to an in-memory secret store for tests / dev environments that
    // have not wired a file-backed store. Production callers (runtime/main.ts)
    // pass a createFileSecretStore() instance.
    this.secrets = secrets ?? createInMemorySecretStore();
  }

  saveProviderCredential = (
    organizationId: string,
    providerName: string,
    apiKey: string,
  ): void => {
    const previousKeyRef = readProviderCredential(this.db, organizationId, providerName);
    const keyRef = this.secrets.write(apiKey);
    writeProviderCredential(this.db, organizationId, providerName, keyRef);
    if (previousKeyRef) this.secrets.delete(previousKeyRef);
  };
  deleteProviderCredential = (organizationId: string, providerName: string): void => {
    const existing = readProviderCredential(this.db, organizationId, providerName);
    removeProviderCredential(this.db, organizationId, providerName);
    if (existing) this.secrets.delete(existing);
  };
  getProviderCredential = (organizationId: string, providerName: string): string | null => {
    const keyRef = readProviderCredential(this.db, organizationId, providerName);
    if (!keyRef) return null;
    return this.secrets.read(keyRef);
  };

  saveConversationRead = (
    organizationId: string,
    memberId: string,
    threadId: string,
    lastReadAt?: string,
  ): void => {
    void writeConversationRead(this.db, {
      organizationId,
      memberId,
      threadId,
      lastReadAt,
    });
  };
  getConversationRead = (
    organizationId: string,
    memberId: string,
    threadId: string,
  ): { organizationId: string; memberId: string; threadId: string; lastReadAt: string } | null => {
    const read = readConversationRead(this.db, organizationId, memberId, threadId);
    return read
      ? {
          organizationId: read.organization_id,
          memberId: read.member_id,
          threadId: read.thread_id,
          lastReadAt: read.last_read_at,
        }
      : null;
  };

  resolveApproval = (
    organizationId: string,
    approvalId: string,
    status: 'approved' | 'rejected',
    reason = '',
  ): ApprovalRequest | null =>
    resolveApprovalRecord(this.db, organizationId, approvalId, status, reason);

  /**
   * Execute `fn` inside a synchronous DB transaction. Commits on
   * normal return, rolls back on throw. The callback must run
   * synchronously — bun:sqlite / better-sqlite3 don't support async
   * statement queues so awaiting inside the transaction would either
   * suspend it (better-sqlite3) or escape it (bun:sqlite). Async work
   * (network, LLM calls, message publishing) belongs after the commit.
   *
   * Nested transactions are NOT supported — the SQLite drivers raise
   * "cannot start a transaction within a transaction". Callers should
   * compose the entire write at the top of the chain.
   */
  transaction = <T>(fn: () => T): T => {
    this.db.exec('BEGIN');
    try {
      const result = fn();
      this.db.exec('COMMIT');
      return result;
    } catch (err) {
      try {
        this.db.exec('ROLLBACK');
      } catch {
        // best-effort rollback — surface the original error
      }
      throw err;
    }
  };

  // Generic secret-store passthrough — used by the MCP registry (env
  // maps + auth headers) and any other component that needs to put
  // sensitive material in the file-backed store without going through
  // the provider-credential helper. Values are written / read as
  // opaque strings; the caller JSON-encodes structured payloads.
  writeSecret = (value: string): string => this.secrets.write(value);
  readSecret = (keyRef: string): string | null => this.secrets.read(keyRef);
  deleteSecret = (keyRef: string): void => this.secrets.delete(keyRef);
}
