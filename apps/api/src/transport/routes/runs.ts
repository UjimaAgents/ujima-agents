import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import type { Repository } from '@ujima/runtime-core';
import { ApprovalRequestSchema, MessageSchema, RunStateSchema, RunStepSchema, createPaginatedSchema, IdSchema } from '@ujima/shared';
import {
  ApprovalListQuerySchema,
  ApprovalResolveSchema,
  ApiErrorSchema,
  RunCancelSchema,
  RunCreateSchema,
  RunListQuerySchema,
  ShellJobDetailSchema,
  ShellJobDetailQuerySchema,
  ShellJobSchema,
  RunJobTerminateSchema,
} from '@ujima/api-schema';
import type { ApprovalService, AuthService, SpiritService } from '@ujima/orchestrator';
import { canReadThread, computerAccess, computerScreens, listBackgroundJobs, pauseComputer, peekBackgroundJob, terminateBackgroundJob } from '@ujima/orchestrator';
import { z } from 'zod';
import { httpError } from './route-errors.js';
import {
  registerRoute,
  type RouteContext,
  type RouteSpec,
} from './route-registry.js';

const RunIdParamsSchema = z.object({ runId: IdSchema });
const ThreadIdParamsSchema = z.object({ threadId: IdSchema });
const ApprovalIdParamsSchema = z.object({ approvalId: IdSchema });
const JobIdParamsSchema = z.object({ runId: IdSchema, jobId: z.string() });
const RunDetailQuerySchema = z.object({ organizationId: IdSchema });
const RunTraceListQuerySchema = z.object({
  organizationId: IdSchema,
  cursor: z.string().optional(),
  limit: z.coerce.number().int().positive().max(20).optional(),
});
const RunTraceListResponseSchema = createPaginatedSchema(
  z.object({
    run: RunStateSchema,
    steps: z.array(RunStepSchema),
    message: MessageSchema.optional(),
  }),
);
const ComputerScreensSchema = z.object({
  screens: z.array(
    z.object({
      app: z.string(),
      image: z.string(),
      width: z.number(),
      height: z.number(),
      pointer: z
        .object({
          x: z.number(),
          y: z.number(),
          act: z.enum(['look', 'press', 'double', 'hover', 'type', 'drag', 'scroll']),
          count: z.number(),
        })
        .optional(),
    }),
  ),
});
const RunListResponseSchema = createPaginatedSchema(RunStateSchema);

export interface RunRoutesOptions {
  repo: Repository;
  runs: SpiritService;
  approvals: ApprovalService;
  auth: AuthService;
}

export function registerRunRoutes(
  _app: FastifyInstance,
  options: RunRoutesOptions,
): void {
  const { repo, runs, approvals, auth } = options;
  const app = _app.withTypeProvider<ZodTypeProvider>();

  const register = (spec: RouteSpec) => registerRoute(app, spec, { auth, repo });

  const orgQuery = (req: FastifyRequest) => (req.query as { organizationId: string }).organizationId;
  const orgBody = (req: FastifyRequest) => (req.body as { organizationId: string }).organizationId;

  const mayRead =
    ({ organizationId, memberId }: RouteContext) =>
    ({ threadId }: { threadId?: string }) =>
      canReadThread(repo, organizationId, threadId, memberId);
  /** A run in somebody else's private conversation looks like a run that does not exist. */
  const requireRun = (ctx: RouteContext, runId: string) => {
    const run = runs.getRun(ctx.organizationId, runId);
    if (!run || !mayRead(ctx)(run)) throw httpError(404, `Run not found: ${runId}`);
    return run;
  };

  register({
    method: 'get',
    path: '/runs',
    auth: { kind: 'org-session', organizationId: orgQuery },
    schema: {
      description: 'List runs for an organization',
      tags: ['Runs'],
      querystring: RunListQuerySchema,
      response: {
        200: RunListResponseSchema,
        400: ApiErrorSchema,
        401: ApiErrorSchema,
        403: ApiErrorSchema,
      },
    },
    error: { fallback: 400 },
    handler: async (req, ctx) => {
      const page = runs.listRuns(ctx.organizationId, req.query.cursor, req.query.limit);
      return { ...page, data: page.data.filter(mayRead(ctx)) };
    },
  });

  register({
    method: 'get',
    path: '/runs/:runId',
    auth: { kind: 'org-session', organizationId: orgQuery },
    schema: {
      description: 'Get a run by ID',
      tags: ['Runs'],
      params: RunIdParamsSchema,
      querystring: RunDetailQuerySchema,
      response: {
        200: RunStateSchema,
        400: ApiErrorSchema,
        401: ApiErrorSchema,
        403: ApiErrorSchema,
        404: ApiErrorSchema,
      },
    },
    error: { fallback: 400 },
    handler: async (req, ctx) => requireRun(ctx, req.params.runId),
  });

  register({
    method: 'get',
    path: '/threads/:threadId/traces',
    auth: { kind: 'org-session', organizationId: orgQuery },
    schema: {
      description: 'List run traces for a thread',
      tags: ['Runs'],
      params: ThreadIdParamsSchema,
      querystring: RunTraceListQuerySchema,
      response: {
        200: RunTraceListResponseSchema,
        400: ApiErrorSchema,
        401: ApiErrorSchema,
        403: ApiErrorSchema,
        404: ApiErrorSchema,
      },
    },
    error: { fallback: 404 },
    handler: async (req, ctx) => {
      if (!mayRead(ctx)(req.params)) {
        throw httpError(403, 'Forbidden: you do not have access to this thread');
      }
      return runs.listThreadTraces(
        ctx.organizationId,
        req.params.threadId,
        req.query.cursor,
        req.query.limit,
      );
    },
  });

  register({
    method: 'post',
    path: '/runs',
    auth: { kind: 'org-session', organizationId: orgBody },
    workspaceRoot: true,
    schema: {
      description: 'Create a run for an agent',
      tags: ['Runs'],
      body: RunCreateSchema,
      response: {
        200: RunStateSchema,
        400: ApiErrorSchema,
        401: ApiErrorSchema,
        403: ApiErrorSchema,
        409: ApiErrorSchema,
        404: ApiErrorSchema,
        503: ApiErrorSchema,
      },
    },
    error: {
      workspaceRoot: true,
      byPrefix: { 'Member not found': 404, 'Organization not found': 404 },
      fallback: 503,
    },
    handler: async (req) => runs.createRun(req.body),
  });

  register({
    method: 'post',
    path: '/runs/:runId/cancel',
    auth: { kind: 'org-session', organizationId: orgBody },
    workspaceRoot: true,
    schema: {
      description: 'Cancel an in-flight or queued run',
      tags: ['Runs'],
      params: RunIdParamsSchema,
      body: RunCancelSchema,
      response: {
        200: RunStateSchema,
        400: ApiErrorSchema,
        401: ApiErrorSchema,
        403: ApiErrorSchema,
        404: ApiErrorSchema,
        503: ApiErrorSchema,
      },
    },
    error: {
      workspaceRoot: true,
      byPrefix: { 'Run not found': 404 },
      fallback: 400,
    },
    handler: async (req, ctx) => {
      requireRun(ctx, req.params.runId);
      return runs.cancelRun(ctx.organizationId, req.params.runId);
    },
  });

  register({
    method: 'post',
    path: '/runs/:runId/pause',
    auth: { kind: 'org-session', organizationId: orgBody },
    workspaceRoot: true,
    schema: {
      description: 'Stop what the agent does in an app of this Mac. It asks before it goes on',
      tags: ['Runs'],
      params: RunIdParamsSchema,
      body: RunCancelSchema,
      response: { 200: z.object({ paused: z.boolean() }), 400: ApiErrorSchema, 401: ApiErrorSchema, 403: ApiErrorSchema, 404: ApiErrorSchema },
    },
    error: { workspaceRoot: true, byPrefix: { 'Run not found': 404 }, fallback: 400 },
    handler: async (req, ctx) => {
      requireRun(ctx, req.params.runId);
      return { paused: pauseComputer(req.params.runId) };
    },
  });

  register({
    method: 'get',
    path: '/runs/:runId/screens',
    auth: { kind: 'org-session', organizationId: orgQuery },
    schema: {
      description: 'Live pictures of the apps that the agent uses now, with the place of its mouse',
      tags: ['Runs'],
      params: RunIdParamsSchema,
      querystring: RunDetailQuerySchema,
      response: { 200: ComputerScreensSchema, 400: ApiErrorSchema, 401: ApiErrorSchema, 403: ApiErrorSchema, 404: ApiErrorSchema },
    },
    error: { fallback: 400 },
    handler: async (req, ctx) => {
      requireRun(ctx, req.params.runId);
      return { screens: await computerScreens(req.params.runId) };
    },
  });

  const ComputerAccessSchema = z.object({ available: z.boolean(), granted: z.boolean(), pictures: z.boolean() });
  register({
    method: 'get',
    path: '/computer/access',
    auth: { kind: 'org-session', organizationId: orgQuery },
    schema: {
      description: 'Whether macOS lets agents use apps on this Mac',
      tags: ['Runs'],
      querystring: ApprovalListQuerySchema,
      response: { 200: ComputerAccessSchema, 400: ApiErrorSchema, 401: ApiErrorSchema, 403: ApiErrorSchema },
    },
    error: { fallback: 400 },
    handler: async () => computerAccess(),
  });

  register({
    method: 'post',
    path: '/computer/access',
    auth: { kind: 'org-session', organizationId: orgBody },
    schema: {
      description: 'Open the list in System Settings where a person switches Ujima on',
      tags: ['Runs'],
      body: RunCancelSchema.extend({ what: z.enum(['apps', 'pictures']) }),
      response: { 200: ComputerAccessSchema, 400: ApiErrorSchema, 401: ApiErrorSchema, 403: ApiErrorSchema },
    },
    error: { fallback: 400 },
    handler: async (req) => computerAccess(req.body.what),
  });

  register({
    method: 'get',
    path: '/approvals',
    auth: { kind: 'org-session', organizationId: orgQuery },
    schema: {
      description: 'List pending approvals',
      tags: ['Runs'],
      querystring: ApprovalListQuerySchema,
      response: {
        200: z.array(ApprovalRequestSchema),
        400: ApiErrorSchema,
        401: ApiErrorSchema,
        403: ApiErrorSchema,
      },
    },
    error: { fallback: 400 },
    handler: async (_req, ctx) => approvals.listPending(ctx.organizationId).filter(mayRead(ctx)),
  });

  register({
    method: 'post',
    path: '/approvals/:approvalId/resolve',
    auth: { kind: 'org-session', organizationId: orgBody },
    workspaceRoot: true,
    schema: {
      description: 'Resolve a pending approval',
      tags: ['Runs'],
      params: ApprovalIdParamsSchema,
      body: ApprovalResolveSchema,
      response: {
        200: ApprovalRequestSchema,
        400: ApiErrorSchema,
        401: ApiErrorSchema,
        403: ApiErrorSchema,
        409: ApiErrorSchema,
        404: ApiErrorSchema,
      },
    },
    error: {
      workspaceRoot: true,
      byPrefix: { 'Approval not found': 404 },
      fallback: 400,
    },
    handler: async (req, ctx) => {
      const approval = repo.getApproval(ctx.organizationId, req.params.approvalId);
      if (approval && !mayRead(ctx)(approval)) {
        throw httpError(404, `Approval not found: ${req.params.approvalId}`);
      }
      const status = req.body.resolution === 'reject' ? 'rejected' : 'approved';
      return await approvals.resolveApproval({
        organizationId: req.body.organizationId,
        approvalId: req.params.approvalId,
        status,
        resolution: req.body.resolution,
        reason: req.body.reason,
        resolverMemberId: ctx.memberId,
      });
    },
  });

  register({
    method: 'get',
    path: '/runs/:runId/jobs',
    auth: { kind: 'org-session', organizationId: orgQuery },
    schema: {
      description: 'Get background shell jobs for a run',
      tags: ['Runs'],
      params: RunIdParamsSchema,
      querystring: RunDetailQuerySchema,
      response: {
        200: z.array(ShellJobSchema),
        400: ApiErrorSchema,
        403: ApiErrorSchema,
        404: ApiErrorSchema,
      },
    },
    error: { fallback: 400 },
    handler: async (req, ctx) => {
      requireRun(ctx, req.params.runId);
      return listBackgroundJobs(req.params.runId);
    },
  });

  register({
    method: 'get',
    path: '/runs/:runId/jobs/:jobId',
    auth: { kind: 'org-session', organizationId: orgQuery },
    schema: {
      description: 'Peek live stdout/stderr for a background shell job (non-destructive)',
      tags: ['Runs'],
      params: JobIdParamsSchema,
      querystring: ShellJobDetailQuerySchema,
      response: {
        200: ShellJobDetailSchema,
        400: ApiErrorSchema,
        403: ApiErrorSchema,
        404: ApiErrorSchema,
      },
    },
    error: { fallback: 400 },
    handler: async (req, ctx) => {
      requireRun(ctx, req.params.runId);
      const snapshot = peekBackgroundJob(req.params.runId, req.params.jobId);
      if (!snapshot) {
        throw httpError(404, 'Background job not found');
      }
      return snapshot;
    },
  });

  register({
    method: 'post',
    path: '/runs/:runId/jobs/:jobId/terminate',
    auth: { kind: 'org-session', organizationId: orgBody },
    schema: {
      description: 'Terminate a background shell job',
      tags: ['Runs'],
      params: JobIdParamsSchema,
      body: RunJobTerminateSchema,
      response: {
        200: z.object({ success: z.boolean() }),
        400: ApiErrorSchema,
        403: ApiErrorSchema,
        404: ApiErrorSchema,
      },
    },
    error: { fallback: 400 },
    handler: async (req, ctx) => {
      requireRun(ctx, req.params.runId);
      const success = terminateBackgroundJob(req.params.runId, req.params.jobId);
      return { success };
    },
  });
}