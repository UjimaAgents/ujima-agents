import { randomUUID } from 'node:crypto';
import { AGENT_KIND, SocketEventNames, channelRoom, orgRoom, type ScheduledJob } from '@ujima/shared';
import type { ApiRepository } from './repository-reader.js';
import type { ConversationService } from './conversation.js';
import type { RealtimeService } from './context.js';

export function computeNextCronRun(cronExpression: string, after: Date = new Date()): Date | null {
  const matcher = parseCronExpression(cronExpression);
  if (!matcher) return null;
  const start = new Date(after);
  start.setSeconds(0, 0);
  start.setMinutes(start.getMinutes() + 1);
  return matcher(start);
}

export function resolveScheduledJobNextRunAt(
  existing: { cronExpression: string; status: string; nextRunAt?: string },
  patch: { cronExpression?: string; status?: string },
  now: Date = new Date(),
): string | undefined {
  const status = patch.status ?? existing.status;
  const cronExpression = patch.cronExpression ?? existing.cronExpression;
  const recompute =
    patch.cronExpression !== undefined ||
    (status === 'active' && existing.status !== 'active');

  if (status !== 'active' || !recompute) {
    return existing.nextRunAt;
  }

  return computeNextCronRun(cronExpression, now)?.toISOString();
}

export function createScheduledJobRecord(input: {
  organizationId: string;
  memberId: string;
  name: string;
  cronExpression: string;
  prompt: string;
  channelId?: string;
  type?: 'schedule' | 'heartbeat' | 'self_improvement';
  now?: Date;
}): ScheduledJob {
  const now = input.now ?? new Date();
  const nextRunAt = computeNextCronRun(input.cronExpression, now);
  if (!nextRunAt) {
    throw new Error('Invalid cron expression.');
  }

  return {
    id: randomUUID(),
    organizationId: input.organizationId,
    name: input.name,
    cronExpression: input.cronExpression,
    prompt: input.prompt,
    channelId: input.channelId,
    memberId: input.memberId,
    status: 'active',
    type: input.type ?? 'schedule',
    nextRunAt: nextRunAt.toISOString(),
    runCount: 0,
    createdAt: now.toISOString(),
    updatedAt: now.toISOString(),
  } as ScheduledJob;
}

export function scheduledJobContent(job: Pick<ScheduledJob, 'name' | 'prompt'>): string {
  return `**⏰ Scheduled: ${job.name}**\n\n${job.prompt}`;
}

/** Parse a 5-field cron expression and return the next Date at or after `from` that matches. */
export function parseCronExpression(expr: string): ((date: Date) => Date | null) | null {
  const parts = expr.trim().split(/\s+/);
  if (parts.length !== 5) return null;

  const fieldParsers = parts.map((part) => parseCronField(part));
  if (fieldParsers.length !== 5 || fieldParsers.some((p) => p === null)) return null;

  const [minParser, hourParser, domParser, monthParser, dowParser] = fieldParsers as [
    (value: number) => boolean,
    (value: number) => boolean,
    (value: number) => boolean,
    (value: number) => boolean,
    (value: number) => boolean,
  ];

  return (from: Date): Date | null => {
    const candidate = new Date(from);
    candidate.setSeconds(0, 0);

    for (let attempts = 0; attempts < 525600; attempts++) {
      const min = candidate.getMinutes();
      const hour = candidate.getHours();
      const dom = candidate.getDate();
      const month = candidate.getMonth() + 1;
      const dow = candidate.getDay();

      if (
        minParser(min) &&
        hourParser(hour) &&
        domParser(dom) &&
        monthParser(month) &&
        dowParser(dow)
      ) {
        return candidate;
      }

      candidate.setMinutes(candidate.getMinutes() + 1);
    }

    return null;
  };
}

/** A comma list of `*`, `n` and `a-b`. `*` and `a-b` take an optional `/step`. */
function parseCronField(field: string): ((value: number) => boolean) | null {
  const items: ((value: number) => boolean)[] = [];
  for (const item of field.split(',')) {
    const match = /^(?:(\*)|(\d+)-(\d+))(?:\/(\d+))?$|^(\d+)$/.exec(item);
    if (!match) return null;
    const [, wildcard, low, high, stepText, single] = match;
    if (single !== undefined) {
      items.push((value) => value === Number(single));
      continue;
    }
    const step = Number(stepText ?? 1);
    const from = wildcard ? 0 : Number(low);
    const to = wildcard ? Infinity : Number(high);
    if (step < 1 || from > to) return null;
    items.push((value) => value >= from && value <= to && (value - from) % step === 0);
  }
  return (value) => items.some((matches) => matches(value));
}

/** The job cannot work until a person changes it, so it is paused with this message. */
export class ScheduledJobSetupError extends Error {}

export interface SchedulerServiceOptions {
  /** How often to check for due jobs, in ms (default 30000). */
  pollIntervalMs?: number;
  // Fired at the end of every tick. Used by GoalSystemService to
  // sweep idle pending tasks on the same cadence as cron jobs
  // (avoids a second timer + lock).
  onTick?: () => Promise<void> | void;
  onHeartbeat?: (job: ScheduledJob) => Promise<void> | void;
  onSelfImprovement?: (job: ScheduledJob) => Promise<void> | void;
  /** A schedule that belongs to an agent wakes that agent. */
  onAgentSchedule?: (job: ScheduledJob) => Promise<void> | void;
}


export class SchedulerService {
  private timer: ReturnType<typeof setInterval> | null = null;
  private readonly pollIntervalMs: number;
  private readonly onTick?: () => Promise<void> | void;
  private readonly onHeartbeat?: (job: ScheduledJob) => Promise<void> | void;
  private readonly onSelfImprovement?: (job: ScheduledJob) => Promise<void> | void;
  private readonly onAgentSchedule?: (job: ScheduledJob) => Promise<void> | void;
  private readonly jobsInFlight = new Set<string>();
  private running = false;
  private tickInFlight = false;

  constructor(
    private readonly repo: ApiRepository,
    private readonly conversations: ConversationService,
    private readonly realtime: RealtimeService,
    options: SchedulerServiceOptions = {},
  ) {
    this.pollIntervalMs = options.pollIntervalMs ?? 30000;
    this.onTick = options.onTick;
    this.onHeartbeat = options.onHeartbeat;
    this.onSelfImprovement = options.onSelfImprovement;
    this.onAgentSchedule = options.onAgentSchedule;
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    this.timer = setInterval(() => void this.tick(), this.pollIntervalMs);
    setTimeout(() => void this.tick(), 0);
  }

  stop(): void {
    this.running = false;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  private async tick(): Promise<void> {
    if (!this.running) return;
    if (this.tickInFlight) return;
    this.tickInFlight = true;
    try {
      const now = new Date();
      for (const job of this.repo.listDueJobsGlobally()) {
        if (!this.running) break;
        this.startJob(job, now);
      }
    } catch {
      // Swallow tick-level errors so the loop continues
    } finally {
      try {
        await this.onTick?.();
      } catch {
        // onTick failures (e.g. GoalSystemService.sweepAllPendingTasks)
        // must never break the cron loop.
      }
      this.tickInFlight = false;
    }
  }

  /**
   * Saves the next slot before the job starts, so a crash does not repeat it, and
   * does not wait for it: a run can take hours and must not hold up other jobs.
   */
  private startJob(job: ScheduledJob, now: Date): void {
    const starts = Boolean(job.nextRunAt) && !this.jobsInFlight.has(job.id);
    this.repo.saveScheduledJob({
      ...job,
      nextRunAt: computeNextCronRun(job.cronExpression, now)?.toISOString(),
      updatedAt: now.toISOString(),
      ...(starts ? { lastRunAt: now.toISOString(), runCount: job.runCount + 1, lastError: undefined } : {}),
    });
    if (!starts) return;
    this.jobsInFlight.add(job.id);
    void this.executeJob(job)
      .catch((error) => this.recordFailure(job, error))
      .catch((error) => console.error(`[scheduler] could not record the failure of job ${job.id}:`, error))
      .finally(() => this.jobsInFlight.delete(job.id));
  }

  private recordFailure(job: ScheduledJob, error: unknown): void {
    // Read again: the job may have been edited, paused or deleted while it ran.
    const current = this.repo.getScheduledJob(job.organizationId, job.id);
    if (!current) return;
    this.repo.saveScheduledJob({
      ...current,
      status: error instanceof ScheduledJobSetupError ? 'paused' : current.status,
      lastError: error instanceof Error ? error.message : String(error),
      updatedAt: new Date().toISOString(),
    });
  }

  private async executeJob(job: ScheduledJob): Promise<void> {
    const jobType = job.type ?? 'schedule';
    if (jobType === 'heartbeat') {
      await this.onHeartbeat?.(job);
      this.emitJobExecuted(job, jobType);
      return;
    }
    if (jobType === 'self_improvement') {
      await this.onSelfImprovement?.(job);
      this.emitJobExecuted(job, jobType);
      return;
    }

    if (job.channelId) {
      const sender = this.repo.getMember(job.organizationId, job.memberId);
      if (!sender) {
        throw new ScheduledJobSetupError(`Scheduler sender not found: ${job.memberId}`);
      }
      if (sender.retiredAt) {
        throw new ScheduledJobSetupError(`Scheduler sender is retired: ${job.memberId}`);
      }

      const channel = this.repo.getChannel(job.organizationId, job.channelId);
      if (!channel) {
        throw new ScheduledJobSetupError(`Scheduler target channel not found: ${job.channelId}`);
      }

      // If the channel is private ('self' or 'dm') and the sender is not a member,
      // explicitly add them to the channel before calling sendMessage
      if (
        (channel.kind === 'self' || channel.kind === 'dm') &&
        !channel.memberIds.includes(job.memberId)
      ) {
        const nextMemberIds = [...channel.memberIds, job.memberId].sort();
        this.repo.setChannelMembers(job.organizationId, channel.id, nextMemberIds);
      }

      if (sender.kind === AGENT_KIND) {
        await this.onAgentSchedule?.(job);
      } else {
        await this.conversations.sendMessage({
          organizationId: job.organizationId,
          threadId: job.channelId,
          channelId: job.channelId,
          senderId: job.memberId,
          content: scheduledJobContent(job),
        });
      }
    }

    this.emitJobExecuted(job, jobType);
  }

  private emitJobExecuted(job: ScheduledJob, jobType: string): void {
    this.realtime.emit(SocketEventNames.scheduledJobExecuted, {
      organizationId: job.organizationId,
      jobName: job.name,
      channelId: job.channelId,
      prompt: job.prompt,
      jobType,
    }, [orgRoom(job.organizationId), ...(job.channelId ? [channelRoom(job.channelId)] : [])]);
  }
}
