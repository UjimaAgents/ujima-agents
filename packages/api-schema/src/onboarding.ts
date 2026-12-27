import {
  ApprovalRequestSchema,
  AuthSessionSchema,
  AuthUserSchema,
  ChannelSchema,
  IdSchema,
  MemberSchema,
  OrganizationChartSchema,
  RunStateSchema,
  SkillInstallSchema,
} from '@ujima/shared';
import { z } from 'zod';
import { SessionAuthStateSchema } from './auth.js';
import { DeciderSchema, DiscoveredModelSchema } from './settings.js';

const WorkspaceRootSchema = z.string().trim().min(1);

const InlineTeamConfigSchema = z.object({
  name: z.string().optional(),
  agents: z.array(z.unknown()).optional(),
  roles: z.array(z.unknown()).optional(),
  channels: z.array(z.unknown()).optional(),
  providers: z.record(z.object({ models: z.array(z.unknown()).optional() }).passthrough()).optional(),
  fallbackProvider: z.unknown().optional(),
  organizationChart: OrganizationChartSchema.optional(),
  policies: z
    .object({
      requireApprovalForWrites: z.boolean(),
      requireApprovalForShell: z.boolean().optional(),
      shellApprovalMode: z.enum(['always_review', 'auto_review', 'allow_all']).optional(),
      decider: DeciderSchema.optional(),
      workspaceBoundaryMode: z.literal('hard'),
    })
    .optional(),
});
export type InlineTeamConfig = z.infer<typeof InlineTeamConfigSchema>;

export const OnboardingRequestSchema = z.object({
  attemptId: z.string().uuid().optional(),
  organizationName: z.string().trim().min(1),
  ownerName: z.string().trim().min(1),
  ownerEmail: z.string().trim().email(),
  ownerPassword: z.string().min(8),
  workspaceRoot: WorkspaceRootSchema,
  providerKeys: z.record(z.string().trim().min(1)).default({}),
  team: InlineTeamConfigSchema,
});
export type OnboardingRequest = z.infer<typeof OnboardingRequestSchema>;

export const TeamSummarySchema = z.object({
  name: z.string(),
  workspaceRoot: z.string(),
  roles: z.array(z.string()),
  agents: z.array(z.string()),
  channels: z.array(z.string()),
});
export type TeamSummary = z.infer<typeof TeamSummarySchema>;

export const OnboardingResponseSchema = z.object({
  organization: z.object({ id: IdSchema, name: z.string() }),
  members: z.array(MemberSchema),
  channels: z.array(ChannelSchema),
  team: TeamSummarySchema,
  auth: SessionAuthStateSchema.extend({
    authenticated: z.literal(true),
    user: AuthUserSchema,
    member: MemberSchema,
    session: AuthSessionSchema,
  }),
  sessionToken: z.string().min(1),
});
export type OnboardingResponse = z.infer<typeof OnboardingResponseSchema>;

export const BootstrapResponseSchema = z.object({
  serviceReady: z.literal(true),
  onboardingStatus: z.enum(['pending', 'ready']),
  organization: z.object({ id: IdSchema, name: z.string() }).nullable(),
  organizations: z.array(z.object({ id: IdSchema, name: z.string() })),
  team: TeamSummarySchema.extend({
    organizationChart: OrganizationChartSchema.optional(),
  })
    .partial({ organizationChart: true })
    .nullable(),
  providers: z.array(z.object({ name: z.string(), hasKey: z.boolean() })),
  members: z.array(MemberSchema),
  channels: z.array(ChannelSchema),
  pendingApprovals: z.array(ApprovalRequestSchema),
  activeRuns: z.array(RunStateSchema),
  skills: z.array(SkillInstallSchema),
  conversationUnreadCounts: z.record(z.number().int().nonnegative()),
  /** The start of the last message in your chat with each agent, by agent id. */
  lastMessages: z.record(z.object({ senderId: IdSchema, text: z.string() })).default({}),
  auth: SessionAuthStateSchema,
});
export type BootstrapResponse = z.infer<typeof BootstrapResponseSchema>;

/**
 * `POST /api/onboarding/test-provider` — live provider check for the web
 * wizard. Only allowed while no organization exists.
 */
export const OnboardingTestProviderRequestSchema = z.object({
  provider: z.string().trim().min(1),
  apiKey: z.string().optional(),
  baseUrl: z.string().optional(),
  model: z.string().optional(),
});
export type OnboardingTestProviderRequest = z.infer<typeof OnboardingTestProviderRequestSchema>;

export const ProviderTestFailureCodeSchema = z.enum([
  'auth',
  'unreachable',
  'no_credit',
  'rate_limited',
  'model_not_found',
  'unknown',
]);
export type ProviderTestFailureCode = z.infer<typeof ProviderTestFailureCodeSchema>;

export const OnboardingTestProviderResponseSchema = z.union([
  z.object({
    ok: z.literal(true),
    models: z.array(DiscoveredModelSchema).optional(),
  }),
  z.object({
    ok: z.literal(false),
    code: ProviderTestFailureCodeSchema,
    message: z.string(),
  }),
]);
export type OnboardingTestProviderResponse = z.infer<typeof OnboardingTestProviderResponseSchema>;
