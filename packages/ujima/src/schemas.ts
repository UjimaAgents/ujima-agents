import { z } from 'zod';
import {
  ChannelSchema,
  MemberKindSchema,
  OrganizationChartSchema,
  PROVIDER_AUTH_MODES,
  PROVIDER_KINDS,
  RoleScopesSchema,
  ShellApprovalModeSchema,
  ToolCapabilitySchema,
  WithheldToolsSchema,
  WorkspaceConfigSchema,
  normalizeOrgShellApprovalMode,
} from '@ujima/shared';

export const ProviderKindSchema = z.enum(PROVIDER_KINDS);
export type ProviderKind = (typeof PROVIDER_KINDS)[number];

export const ProviderConfigSchema = z.object({
  kind: ProviderKindSchema,
  authMode: z.enum(PROVIDER_AUTH_MODES).optional(),
  defaultModel: z.string().min(1).optional(),
  /** Optional base URL override — used for `openrouter` and self-hosted `ollama`. */
  baseUrl: z.string().min(1).optional(),
  models: z.array(z.string().min(1)).default([]),
});
export type ProviderConfig = z.infer<typeof ProviderConfigSchema>;

const ProviderModelSchema = z.object({
  /** Name of an entry in `providers`. */
  provider: z.string().min(1),
  model: z.string().min(1),
});

/** Takes over a run whose own provider is down or limits requests. */
export const FallbackProviderSchema = ProviderModelSchema;
export type FallbackProvider = z.infer<typeof FallbackProviderSchema>;
export type Decider = z.infer<typeof ProviderModelSchema>;

const PolicySchemaBase = z.object({
  requireApprovalForWrites: z.boolean().default(false),
  requireApprovalForShell: z.boolean().optional(),
  shellApprovalMode: ShellApprovalModeSchema.optional(),
  /** The model for small yes or no decisions, such as which agents answer a message. Without one Ujima chooses. */
  decider: ProviderModelSchema.optional(),
  /** The voice model for calls. Without one Ujima chooses. */
  voiceModel: ProviderModelSchema.optional(),
  /** The voice of an agent by its member id. The others get one by themselves. */
  voices: z.record(z.string(), z.string().min(1)).optional(),
  workspaceBoundaryMode: z.enum(['hard']).default('hard'),
});

export const PolicySchema = PolicySchemaBase.transform((policies) => ({
  ...policies,
  shellApprovalMode: normalizeOrgShellApprovalMode(policies),
}));
export type PolicyConfig = z.infer<typeof PolicySchemaBase> & {
  shellApprovalMode: z.infer<typeof ShellApprovalModeSchema>;
};

export const PersonalityPresetSchema = z.object({
  name: z.string().min(1),
  title: z.string().min(1),
  description: z.string().min(1),
  instructions: z.string().min(1),
});
export type PersonalityPreset = z.infer<typeof PersonalityPresetSchema>;

export const RolePresetSchema = z.object({
  name: z.string().min(1),
  title: z.string().min(1),
  description: z.string().min(1),
  instructions: z.string().min(1),
  workspaceScopes: z.array(z.string().min(1)).default([]),
  tools: z.array(z.string().min(1)).default([]),
  channels: z.array(z.string().min(1)).default(['general']),
  skills: z.array(z.string().min(1)).default([]),
});
export type RolePreset = z.infer<typeof RolePresetSchema>;

export const RoleConfigSchema = z.object({
  id: z.string().min(1).optional(),
  name: z.string().min(1),
  title: z.string().min(1),
  description: z.string().default(''),
  instructions: z.string().min(1),
  kind: MemberKindSchema.default('agent'),
  provider: z.string().min(1).optional(),
  model: z.string().min(1).optional(),
  workspaceScopes: z.array(z.string().min(1)).default([]),
  tools: z.array(z.string().min(1)).default([]),
  /** Optional, not empty by default: a save that leaves it out must keep what is stored. */
  withheldTools: WithheldToolsSchema.optional(),
  channels: z.array(z.string().min(1)).default(['general']),
  skills: z.array(z.string().min(1)).default([]),
});
export type RoleConfig = z.infer<typeof RoleConfigSchema>;

export const AgentConfigSchema = z.object({
  name: z.string().min(1),
  roleName: z.string().min(1),
  personalityName: z.string().min(1).default('direct'),
  kind: MemberKindSchema.default('agent'),
});
export type AgentConfig = z.infer<typeof AgentConfigSchema>;

export const ChannelConfigSchema = ChannelSchema.extend({
  id: z.string().min(1).optional(),
});
export type ChannelConfig = z.infer<typeof ChannelConfigSchema>;

export const AgentTeamConfigSchema = z.object({
  name: z.string().min(1).default('Ujima Team'),
  workspace: WorkspaceConfigSchema.default({ root: '.', roleScopes: {} }),
  organizationChart: OrganizationChartSchema.default({ reportsTo: {} }),
  configVersion: z.number().int().positive().default(1),
  agents: z.array(AgentConfigSchema).default([]),
  providers: z.record(ProviderConfigSchema).default({}),
  fallbackProvider: FallbackProviderSchema.optional(),
  roles: z.array(RoleConfigSchema).min(1),
  channels: z.array(ChannelConfigSchema).default([]),
  tools: z.record(ToolCapabilitySchema).default({}),
  policies: PolicySchema.default({
    requireApprovalForWrites: false,
    shellApprovalMode: 'always_review',
    workspaceBoundaryMode: 'hard',
  }),
});
export type AgentTeamConfig = z.infer<typeof AgentTeamConfigSchema>;

export type AgentTeamConfigInput = z.input<typeof AgentTeamConfigSchema>;

// RoleScopesSchema re-used in normalization paths via @ujima/shared
export { RoleScopesSchema };
