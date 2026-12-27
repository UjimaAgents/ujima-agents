import { createHash } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import {
  OnboardingRequestSchema,
  OnboardingResponseSchema,
  OnboardingTestProviderRequestSchema,
  OnboardingTestProviderResponseSchema,
  BootstrapResponseSchema,
  DecisionModelsResponseSchema,
  ApiErrorSchema,
} from '@ujima/api-schema';
import type { OnboardingResponse } from '@ujima/api-schema';
import type {
  ApiRepository,
  AuthService,
  BootstrapService,
  OnboardingService,
  TeamStore,
} from '@ujima/orchestrator';
import { probeProviderConnection, publicDecisionModels } from '@ujima/orchestrator';
import { readSessionToken } from '../session-token.js';
import { apiError, errorMessage } from './route-errors.js';
import { OnboardingAttemptLifecycle } from '../onboarding-attempt-cache.js';

// Shown when onboarding is attempted against an already-set-up daemon.
// Deliberately does not echo the owner's email.
export const ORGANIZATION_EXISTS_MESSAGE =
  'This Ujima already has an organization. Sign in at /login. Forgot the password? Run: ujima reset-password --email <owner email>';
const ONBOARDING_IN_PROGRESS_MESSAGE = 'Onboarding is already in progress. Wait a moment, then reload.';

export interface OnboardingRoutesOptions {
  auth: AuthService;
  bootstrap: BootstrapService;
  onboarding: OnboardingService;
  repo: ApiRepository;
  teamStore: TeamStore;
}

export function registerOnboardingRoutes(
  _app: FastifyInstance,
  options: OnboardingRoutesOptions,
): void {
  const { auth, bootstrap, onboarding, repo, teamStore } = options;
  const app = _app.withTypeProvider<ZodTypeProvider>();
  const onboardingLifecycle = new OnboardingAttemptLifecycle<OnboardingResponse>();

  app.get('/bootstrap', {
    schema: {
      description: 'Retrieve current system bootstrap state',
      tags: ['Onboarding'],
      response: {
        200: BootstrapResponseSchema,
      },
    },
  }, async (req) => {
    const snapshot = bootstrap.getBootstrap({ sessionToken: readSessionToken(req) });
    if (snapshot.auth.authenticated) return snapshot;
    // Setup and sign-in happen before a session exists and need only the
    // onboarding status and the organization names.
    return {
      ...snapshot,
      team: null,
      providers: [],
      members: [],
      channels: [],
      pendingApprovals: [],
      activeRuns: [],
      skills: [],
    };
  });

  app.post('/onboarding/test-provider', {
    schema: {
      description:
        'Live provider connection check for the onboarding wizard. Only available while no organization exists.',
      tags: ['Onboarding'],
      body: OnboardingTestProviderRequestSchema,
      response: {
        200: OnboardingTestProviderResponseSchema,
        409: ApiErrorSchema,
      },
    },
  }, async (req, reply) => {
    if (repo.listOrganizations().length > 0) {
      return apiError(reply, 409, ORGANIZATION_EXISTS_MESSAGE);
    }
    const result = await probeProviderConnection({ ...req.body, includeReleaseDates: true, onboarding: true });
    return result.ok
      ? { ok: true as const, ...(result.models ? { models: result.models } : {}) }
      : { ok: false as const, code: result.code, message: result.message };
  });

  app.get('/onboarding/decision-models', {
    schema: {
      description: 'List the models of a provider that can decide who answers a message, the best choice first',
      tags: ['Onboarding'],
      querystring: z.object({ provider: z.string().min(1) }),
      response: { 200: DecisionModelsResponseSchema },
    },
  }, async (req) => ({ models: await publicDecisionModels(req.query.provider) }));

  app.post('/onboarding', {
    schema: {
      description: 'Initial system onboarding and organization setup',
      tags: ['Onboarding'],
      body: OnboardingRequestSchema,
      response: {
        200: OnboardingResponseSchema,
        400: ApiErrorSchema,
        409: ApiErrorSchema,
      },
    },
  }, async (req, reply) => {
    const requestKey = createHash('sha256').update(JSON.stringify(req.body)).digest('hex');
    if (req.body.attemptId) {
      const cached = onboardingLifecycle.getCompleted(req.body.attemptId, requestKey);
      if (cached) return cached;
    }
    if (!onboardingLifecycle.begin()) {
      return apiError(reply, 409, ONBOARDING_IN_PROGRESS_MESSAGE);
    }
    if (
      repo.listOrganizations().length > 0 ||
      auth.getAuthState(readSessionToken(req)).authenticated
    ) {
      onboardingLifecycle.release();
      return apiError(reply, 409, ORGANIZATION_EXISTS_MESSAGE);
    }
    let organizationId: string | undefined;
    try {
      const result = await onboarding.onboard({
        ...req.body,
        team: {
          ...req.body.team,
          organizationChart: req.body.team.organizationChart ?? { reportsTo: {} },
        },
      });
      organizationId = result.organization.id;
      const owner = result.members.find(
        (member) => member.kind === 'human' && member.roleName === 'owner',
      );
      if (!owner) {
        throw new Error('onboarding did not create an owner member');
      }
      const session = auth.registerOwnerAccount({
        organizationId: result.organization.id,
        memberId: owner.id,
        email: req.body.ownerEmail,
        password: req.body.ownerPassword,
      });
      const response = {
        ...result,
        auth: {
          authenticated: true as const,
          user: session.user,
          member: session.member,
          session: session.session,
        },
        sessionToken: session.sessionToken,
      };
      if (req.body.attemptId) {
        onboardingLifecycle.complete(req.body.attemptId, requestKey, response);
      }
      return response;
    } catch (err) {
      if (organizationId) {
        try {
          repo.deleteOrganizationData(organizationId);
          teamStore.clearTeam(organizationId);
        } catch {
          // Best-effort rollback so a failed sign-up does not strand a login-less org.
        }
      }
      return apiError(reply, 400, safeOnboardingError(err));
    } finally {
      onboardingLifecycle.release();
    }
  });
}

function safeOnboardingError(error: unknown): string {
  const message = errorMessage(error);
  const redacted = message.replace(/(?:[A-Za-z]:[\\/]|\/)[^\s'"`]+/g, '[path]');
  return redacted.length <= 240 ? redacted : 'Unable to complete onboarding right now.';
}
