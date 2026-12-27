import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import type { Repository } from '@ujima/runtime-core';
import {
  canReadThread,
  createScheduledJobRecord,
  resolveScheduledJobNextRunAt,
  type AuthService,
} from '@ujima/orchestrator';
import { ScheduledJobSchema, type ScheduledJob } from '@ujima/shared';
import { z } from 'zod';
import {
  CreateScheduledJobRequestSchema,
  CreateScheduledJobResponseSchema,
  ListScheduledJobsResponseSchema,
  GetScheduledJobResponseSchema,
  UpdateScheduledJobRequestSchema,
  UpdateScheduledJobResponseSchema,
} from '@ujima/api-schema';
import { httpError } from './route-errors.js';
import {
  registerRoute,
  type RouteSpec,
} from './route-registry.js';

interface ScheduleRouteDeps {
  repo: Repository;
  auth: AuthService;
}

/** A job that posts in a direct message belongs to the people in it. */
export function mayUseChannel(
  repo: Repository,
  organizationId: string,
  channelId: string | undefined,
  memberId: string,
): boolean {
  // A job outlives its channel; somebody must still be able to delete it.
  if (!channelId || !repo.getChannel(organizationId, channelId)) return true;
  return canReadThread(repo, organizationId, channelId, memberId);
}

export function findJob(
  repo: Repository,
  organizationId: string,
  jobId: string,
  memberId: string,
): ScheduledJob | null {
  const job = repo.getScheduledJob(organizationId, jobId);
  return job && mayUseChannel(repo, organizationId, job.channelId, memberId) ? job : null;
}

export function registerScheduleRoutes(api: FastifyInstance, deps: ScheduleRouteDeps): void {
  const app = api.withTypeProvider<ZodTypeProvider>();

  const register = (spec: RouteSpec) => registerRoute(app, spec, deps);

  register({
    method: 'post',
    path: '/schedules',
    auth: { kind: 'member' },
    schema: {
      description: 'Create a new scheduled job',
      tags: ['Schedules'],
      body: CreateScheduledJobRequestSchema,
      response: { 201: CreateScheduledJobResponseSchema },
    },
    handler: async (req, { organizationId, memberId, reply }) => {
      if (!mayUseChannel(deps.repo, organizationId, req.body.channelId, memberId)) {
        throw httpError(403, 'Forbidden: you do not have access to this conversation');
      }
      let job;
      try {
        job = createScheduledJobRecord({
          organizationId,
          memberId,
          name: req.body.name,
          cronExpression: req.body.cronExpression,
          prompt: req.body.prompt,
          channelId: req.body.channelId,
        });
      } catch (error) {
        return reply.status(400).send({
          code: 'ERR_BAD_REQUEST',
          message: error instanceof Error ? error.message : 'Invalid cron expression.',
        });
      }
      deps.repo.saveScheduledJob(job);
      return reply.status(201).send({ job });
    },
  });

  register({
    method: 'get',
    path: '/schedules',
    auth: { kind: 'member' },
    schema: {
      description: 'List all scheduled jobs',
      tags: ['Schedules'],
      response: { 200: ListScheduledJobsResponseSchema },
    },
    handler: async (_req, { organizationId, memberId }) => {
      const jobs = deps.repo
        .listScheduledJobs(organizationId)
        .filter((job) => mayUseChannel(deps.repo, organizationId, job.channelId, memberId));
      return { jobs };
    },
  });

  register({
    method: 'get',
    path: '/schedules/:id',
    auth: { kind: 'member' },
    schema: {
      description: 'Get a single scheduled job',
      tags: ['Schedules'],
      response: { 200: GetScheduledJobResponseSchema },
    },
    handler: async (req, { organizationId, memberId }) => {
      const job = findJob(deps.repo, organizationId, req.params.id, memberId);
      if (!job) {
        throw httpError(404, 'Scheduled job not found');
      }
      return { job };
    },
  });

  register({
    method: 'patch',
    path: '/schedules/:id',
    auth: { kind: 'member' },
    schema: {
      description: 'Update a scheduled job',
      tags: ['Schedules'],
      body: UpdateScheduledJobRequestSchema,
      response: { 200: UpdateScheduledJobResponseSchema },
    },
    handler: async (req, { organizationId, memberId, reply }) => {
      const existing = findJob(deps.repo, organizationId, req.params.id, memberId);
      if (!existing) {
        throw httpError(404, 'Scheduled job not found');
      }
      if (!mayUseChannel(deps.repo, organizationId, req.body.channelId, memberId)) {
        throw httpError(403, 'Forbidden: you do not have access to this conversation');
      }
      const now = new Date();
      const nextRunAt = resolveScheduledJobNextRunAt(existing, req.body, now);
      const cronChanged = req.body.cronExpression !== undefined;
      const activating = (req.body.status ?? existing.status) === 'active' && existing.status !== 'active';
      if ((cronChanged || activating) && !nextRunAt) {
        return reply.status(400).send({
          code: 'ERR_BAD_REQUEST',
          message: 'Invalid cron expression.',
        });
      }
      const updated = ScheduledJobSchema.parse({
        ...existing,
        ...req.body,
        nextRunAt,
        updatedAt: now.toISOString(),
      });
      deps.repo.saveScheduledJob(updated);
      return { job: updated };
    },
  });

  register({
    method: 'delete',
    path: '/schedules/:id',
    auth: { kind: 'member' },
    schema: {
      description: 'Delete a scheduled job',
      tags: ['Schedules'],
      response: { 204: z.null() },
    },
    successStatus: 204,
    handler: async (req, { organizationId, memberId }) => {
      const job = findJob(deps.repo, organizationId, req.params.id, memberId);
      if (job) deps.repo.deleteScheduledJob(organizationId, job.id);
    },
  });
}
