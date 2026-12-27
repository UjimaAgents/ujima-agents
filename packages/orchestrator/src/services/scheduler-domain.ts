import { MemoryReviewService } from './memory-review.js';
import { AGENT_KIND, isOneToOneThread, type ScheduledJob, type WakeReason } from '@ujima/shared';
import { latestMessages, quote, type Decisions } from './decisions.js';
import { buildSystemMessage } from './message-factory.js';
import type { PendingThreadAlert } from './pending-member-alerts.js';
import { ScheduledJobSetupError, SchedulerService, scheduledJobContent } from './scheduler.js';
import type { ApiRepository } from './repository-reader.js';
import type { ConversationService } from './conversation.js';
import type { GoalSystemService } from './goal-system.js';
import type { WorkflowEngineService } from './workflow-engine.js';
import type { TeamStore } from './team-store.js';
import type { ToolService } from './tool-service.js';
import type { AiService } from '../ai-service.js';
import { cleanupExpiredAgentAttachments } from './agent-attachment-capture.js';
import { TrajectoryService } from './trajectory.js';

export interface SchedulerDomainInput {
  repo: ApiRepository;
  teamStore: TeamStore;
  conversations: ConversationService;
  /** Resolves with the error when the run failed or could not start. */
  wakeMember: (alert: PendingThreadAlert) => Promise<string | undefined>;
  tools: ToolService;
  ai: AiService;
  decisions: Decisions;
  goals: GoalSystemService;
  workflowEngine: WorkflowEngineService;
  attachmentStoreRoot: string;
  getOrganizationIdsForSweep: () => string[];
}

export interface SchedulerDomainOutput {
  memoryReview: MemoryReviewService;
  scheduler: SchedulerService;
  trajectory: TrajectoryService;
}

const COULD_FIND_SOMETHING =
  'An agent wakes on a timer to do `task`. Since it last looked, nobody wrote in its chat and it has no open tasks. ' +
  'Can there still be something for it to do or to report now? Yes when the task looks at anything outside `messages`, ' +
  'such as files, code, websites, mail or other chats, when it must happen every time, such as a reminder or a report, ' +
  'or when the time that passed can matter. No only when the task just watches this chat.';

/** True when a heartbeat has clearly nothing to do. Anything new since the last one wakes the agent without a model. */
async function nothingIsOpen({ repo, decisions }: SchedulerDomainInput, job: ScheduledJob, channelId: string) {
  const { organizationId, memberId, lastRunAt, lastError } = job;
  if (!lastRunAt || lastError) return false;
  const messages = latestMessages(repo, organizationId, channelId);
  if (messages.some(({ createdAt }) => createdAt > lastRunAt)) return false;
  const open = repo
    .listGoalTasksByOrganization(organizationId)
    .some(({ assigneeId, status }) => assigneeId === memberId && status !== 'completed' && status !== 'cancelled');
  if (open) return false;
  const state = {
    task: `${job.name}: ${job.prompt}`,
    now: new Date().toISOString(),
    last_look: lastRunAt,
    messages: quote(repo, messages.filter(({ metadata }) => !metadata?.runProgress).slice(-6)),
  };
  return decisions.isClearlyNo(organizationId, `heartbeat:${job.id}`, state, COULD_FIND_SOMETHING);
}

export function createSchedulerDomain(input: SchedulerDomainInput): SchedulerDomainOutput {
  const memoryReview = new MemoryReviewService(
    input.teamStore,
    input.repo,
    input.tools,
    input.ai,
    { decisions: input.decisions },
  );

  /** Post `content` in the job's channel and wake its agent with it as the source message. */
  const wakeAgent = async (
    job: ScheduledJob & { channelId: string },
    wakeReason: WakeReason,
    content: string,
    metadata?: Parameters<typeof buildSystemMessage>[0]['metadata'],
  ): Promise<void> => {
    const message = input.conversations.publishMessage(
      buildSystemMessage({
        organizationId: job.organizationId,
        threadId: job.channelId,
        channelId: job.channelId,
        content,
        mentions: wakeReason === 'mention' ? [job.memberId] : [],
        metadata,
      }),
      undefined,
      undefined,
      { wakePolicy: 'never' },
    );
    const error = await input.wakeMember({
      organizationId: job.organizationId,
      memberId: job.memberId,
      threadId: job.channelId,
      channelId: job.channelId,
      messageId: message.id,
      byMemberId: message.senderId,
      reason: wakeReason,
      wakeReason,
    });
    if (error) throw new Error(error);
  };

  const scheduler = new SchedulerService(input.repo, input.conversations, {
    onHeartbeat: async (job) => {
      const { channelId } = job;
      const agent = input.repo.getMember(job.organizationId, job.memberId);
      if (agent?.kind !== AGENT_KIND || agent.retiredAt) {
        throw new ScheduledJobSetupError('Choose an agent to run this heartbeat, then resume it.');
      }
      if (!channelId || !input.repo.getChannel(job.organizationId, channelId)) {
        throw new ScheduledJobSetupError('Choose a channel for this heartbeat, then resume it.');
      }
      // Already at work here: skip this beat instead of queueing beats behind the run.
      if (input.repo.findActiveRunForMemberThread(job.organizationId, job.memberId, channelId)) return;
      if (await nothingIsOpen(input, job, channelId)) return;
      // Hidden: a heartbeat is visible only when the agent has something to report.
      await wakeAgent({ ...job, channelId }, 'heartbeat', `Heartbeat: ${job.name}`, {
        traceOnly: true,
        workflowContext: { systemPromptSuffix: `## Heartbeat task\n\n${job.prompt}` },
      });
    },
    onAgentSchedule: async (job) => {
      const { channelId } = job;
      if (!channelId) return;
      await wakeAgent({ ...job, channelId }, isOneToOneThread(channelId) ? 'dm' : 'mention', scheduledJobContent(job));
    },
    onSelfImprovement: async (job) => {
      if (!job.channelId) return;
      await memoryReview?.runManual({
        organizationId: job.organizationId,
        memberId: job.memberId,
        channelId: job.channelId,
        triggerType: 'manual',
      });
    },
    onTick: async () => {
      await input.goals.sweepAllPendingTasks();
      // Workflow safety sweep: recover stalled runs + remind on stuck gates.
      for (const orgId of input.getOrganizationIdsForSweep()) {
        try {
          await input.workflowEngine.sweep(orgId);
        } catch (err) {
          console.warn('[workflow-sweep] failed for org', orgId, err);
        }
      }
      cleanupExpiredAgentAttachments({
        repo: input.repo,
        attachmentStoreRoot: input.attachmentStoreRoot,
        organizationIds: input.getOrganizationIdsForSweep(),
      });
    },
  });

  const trajectory = new TrajectoryService();

  return { memoryReview, scheduler, trajectory };
}
