import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import type { Repository } from '@ujima/runtime-core';
import {
  createScheduledJobRecord,
  resolveScheduledJobNextRunAt,
  type AuthService,
} from '@ujima/orchestrator';
import { AGENT_KIND, ScheduledJobSchema } from '@ujima/shared';
import {
  CreateHeartbeatRequestSchema,
  CreateScheduledJobResponseSchema,
  UpdateHeartbeatRequestSchema,
} from '@ujima/api-schema';
import { httpError } from './route-errors.js';
import { findJob, mayUseChannel } from './schedules.js';
import {
  registerRoute,
  type RouteSpec,
} from './route-registry.js';

interface HeartbeatRouteDeps {
  repo: Repository;
  auth: AuthService;
}

const HEARTBEAT_TYPE = 'heartbeat' as const;

function requireChannelId(channelId?: string): string {
  if (!channelId) {
    throw new Error('channelId is required');
  }
  return channelId;
}

function requireAgentId(repo: Repository, organizationId: string, memberId?: string): string {
  const member = memberId ? repo.getMember(organizationId, memberId) : null;
  if (member?.kind !== AGENT_KIND || member.retiredAt) {
    throw httpError(400, 'Choose an agent to run this heartbeat.');
  }
  return member.id;
}

export function registerHeartbeatRoutes(api: FastifyInstance, deps: HeartbeatRouteDeps): void {
  const app = api.withTypeProvider<ZodTypeProvider>();

  const register = (spec: RouteSpec) => registerRoute(app, spec, deps);

  register({
    method: 'post',
    path: '/heartbeats',
    auth: { kind: 'member' },
    schema: {
      description: 'Create a new heartbeat job',
      tags: ['Heartbeats'],
      body: CreateHeartbeatRequestSchema,
      response: { 201: CreateScheduledJobResponseSchema },
    },
    handler: async (req, { organizationId, memberId: personId, reply }) => {
      const memberId = requireAgentId(deps.repo, organizationId, req.body.memberId);
      if (!mayUseChannel(deps.repo, organizationId, req.body.channelId, personId)) {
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
          channelId: requireChannelId(req.body.channelId),
          type: HEARTBEAT_TYPE,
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
    path: '/heartbeats',
    auth: { kind: 'member' },
    schema: {
      description: 'List all heartbeat jobs',
      tags: ['Heartbeats'],
    },
    handler: async (_req, { organizationId, memberId }) => {
      const jobs = deps.repo
        .listScheduledJobs(organizationId)
        .filter(
          (job) =>
            job.type === HEARTBEAT_TYPE && mayUseChannel(deps.repo, organizationId, job.channelId, memberId),
        );
      return { jobs };
    },
  });

  register({
    method: 'get',
    path: '/heartbeats/:id',
    auth: { kind: 'member' },
    schema: {
      description: 'Get a single heartbeat job',
      tags: ['Heartbeats'],
    },
    handler: async (req, { organizationId, memberId }) => {
      const job = findJob(deps.repo, organizationId, req.params.id, memberId);
      if (!job || job.type !== HEARTBEAT_TYPE) {
        throw httpError(404, 'Heartbeat job not found');
      }
      return { job };
    },
  });

  register({
    method: 'patch',
    path: '/heartbeats/:id',
    auth: { kind: 'member' },
    schema: {
      description: 'Update a heartbeat job',
      tags: ['Heartbeats'],
      body: UpdateHeartbeatRequestSchema,
    },
    handler: async (req, { organizationId, memberId, reply }) => {
      const existing = findJob(deps.repo, organizationId, req.params.id, memberId);
      if (!existing || existing.type !== HEARTBEAT_TYPE) {
        throw httpError(404, 'Heartbeat job not found');
      }
      if (!mayUseChannel(deps.repo, organizationId, req.body.channelId, memberId)) {
        throw httpError(403, 'Forbidden: you do not have access to this conversation');
      }
      const now = new Date();
      const nextRunAt = resolveScheduledJobNextRunAt(existing, req.body, now);
      const cronChanged = req.body.cronExpression !== undefined;
      const activating = (req.body.status ?? existing.status) === 'active' && existing.status !== 'active';
      const newAgent = req.body.memberId !== undefined;
      if (newAgent || activating) {
        requireAgentId(deps.repo, organizationId, req.body.memberId ?? existing.memberId);
      }
      let channelId: string;
      try {
        channelId = requireChannelId(req.body.channelId ?? existing.channelId);
      } catch (error) {
        return reply.status(400).send({
          code: 'ERR_BAD_REQUEST',
          message: error instanceof Error ? error.message : 'channelId is required',
        });
      }
      if ((cronChanged || activating) && !nextRunAt) {
        return reply.status(400).send({
          code: 'ERR_BAD_REQUEST',
          message: 'Invalid cron expression.',
        });
      }
      const updated = ScheduledJobSchema.parse({
        ...existing,
        ...req.body,
        channelId,
        type: HEARTBEAT_TYPE,
        nextRunAt,
        // The reason it was paused no longer holds.
        lastError: newAgent || activating ? undefined : existing.lastError,
        updatedAt: now.toISOString(),
      });
      deps.repo.saveScheduledJob(updated);
      return { job: updated };
    },
  });

  register({
    method: 'delete',
    path: '/heartbeats/:id',
    auth: { kind: 'member' },
    schema: {
      description: 'Delete a heartbeat job',
      tags: ['Heartbeats'],
    },
    successStatus: 204,
    handler: async (req, { organizationId, memberId }) => {
      const existing = findJob(deps.repo, organizationId, req.params.id, memberId);
      if (!existing || existing.type !== HEARTBEAT_TYPE) {
        throw httpError(404, 'Heartbeat job not found');
      }
      deps.repo.deleteScheduledJob(organizationId, req.params.id);
    },
  });
}
