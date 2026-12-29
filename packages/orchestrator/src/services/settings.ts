import { randomUUID } from 'node:crypto';
import {
  AGENT_KIND,
  APPROVAL_GRANT_FAMILY_PREFIX,
  ChannelSchema,
  MemberSchema,
  MemberShellApprovalModeSchema,
  PROVIDER_KINDS,
  isKeylessProviderKind,
  canonicalizeApprovalFamilyScope,
  parseApprovalReasonValue,
  parseComputerScope,
  parseConnectorScope,
  parseFilesystemScope,
  parseShellScope,
  shellInvocationDisplayLine,
  shellApprovalModeFromLegacyRequireShell,
  type Organization,
  type Member,
  type Channel,
  type MemberShellApprovalMode,
  type ShellApprovalMode,
  type ToolPolicyState,
  resolveChannelMemberIds,
  isRouterKind,
} from '@ujima/shared';
import { AgentTeam, createAgent, defineRole, loadAgentTeam, normalizeProviderKey, type Decider, type RoleConfig } from '@ujima/framework';
import type { ProviderKind } from '@ujima/llm';
import { defaultModelForProvider, type DiscoveredModel, type ProviderAuthMode } from '@ujima/shared';
import { automaticDecider, currentDecider, decisionModels } from './decision-models.js';
import { askDecisions, decideAnswers } from './decisions.js';
import type { ApiRepository } from './repository-reader.js';
import type { TeamStore } from './team-store.js';
import { listProviderStatuses, type ProviderStatus } from './team.js';
import {
  addMemberToDefaultChannels,
  ensureChannelThread,
  ensureMemberSelfChannel,
} from './member-channels.js';
import {
  assertWorkspaceRootPathExists,
  normalizeProjectFolderPath,
  upsertWorkspaceMemberScopes,
} from './workspace-root.js';
import { assertProjectFolderAvailable } from './workspace-path-claim.js';
import {
  deleteDashboardTeamOverride,
  stripAgentFromPersistedTeamConfig,
  upsertDashboardTeamOverride,
} from './dashboard-team-overrides.js';
import { ConfigSyncService, persistTeamConfig } from './config-sync.js';
import { CODEX_SESSION_MARKER } from '../utils/codex-auth.js';
import { requireTeam } from '../utils/require-team.js';
import { requireOrganization } from '../utils/require-organization.js';
import { visiblePublicChannels } from './channel-visibility.js';
import type { ApprovalResolveInput } from './approval.js';
import { resolveAgentMemberId } from './member-id.js';
import { collectCursorPages } from '../utils/cursor-pages.js';
import { publicModels, reasoningModes, withReleases } from './model-releases.js';
import { publicRouterModels, probeProviderConnection, testClaudeCode } from './provider-probe.js';

function activeMembers(repo: ApiRepository, organizationId: string): Member[] {
  return repo.listMembers(organizationId).filter((member) => !member.retiredAt);
}

function parseShellApprovalMode(value: MemberShellApprovalMode | undefined, fallback: MemberShellApprovalMode | undefined): MemberShellApprovalMode | undefined {
  return value !== undefined ? MemberShellApprovalModeSchema.parse(value) : fallback;
}

export interface TeamSettingsResponse {
  name: string;
  workspace: { root: string; roleScopes: Record<string, string[]> };
  organizationChart: { reportsTo: Record<string, string> };
  agents: unknown[];
  roles: unknown[];
  channels: unknown[];
  tools: Record<string, unknown>;
  policies: unknown;
}

export interface OrganizationSettingsResponse {
  organization: Organization;
  members: Member[];
  channels: Channel[];
}

export interface UpdateOrganizationInput {
  organizationId: string;
  organizationName?: string;
  workspaceRoot?: string;
  organizationChart?: { reportsTo: Record<string, string> };
}

export interface AddMemberInput {
  organizationId: string;
  name: string;
  kind: 'human' | 'agent';
  roleName: string;
  channelIds?: string[];
  llm?: string;
  model?: string;
  shellApprovalMode?: MemberShellApprovalMode;
  personalityName?: string;
  role?: RoleConfig;
}

export interface UpdateMemberInput {
  organizationId: string;
  memberId: string;
  name: string;
  roleName: string;
  channelIds?: string[];
  llm?: string;
  model?: string;
  shellApprovalMode?: MemberShellApprovalMode;
  personalityName: string;
  role: RoleConfig;
}

export interface PatchMemberPreferencesInput {
  organizationId: string;
  memberId: string;
  shellApprovalMode?: MemberShellApprovalMode;
  llm?: string;
  model?: string;
}

export interface CreateChannelInput {
  organizationId: string;
  name: string;
  topic?: string;
}

export interface UpdatePoliciesInput {
  organizationId: string;
  requireApprovalForWrites?: boolean;
  requireApprovalForShell?: boolean;
  shellApprovalMode?: ShellApprovalMode;
  /** Null turns decisions off. */
  decider?: Decider | null;
  voiceModel?: Decider;
  /** Adds to the voices that are saved. */
  voices?: Record<string, string>;
}

export interface UpdateChannelInput {
  organizationId: string;
  channelId: string;
  name?: string;
  topic?: string;
  volunteers?: boolean;
  memberIds?: string[];
}

export interface PolicyAllowRuleRecord {
  agentId: string;
  mcpId: string;
  toolName: string;
  state: ToolPolicyState;
  reason?: string;
  updatedAt?: string;
  updatedBy?: string;
}

export interface ProviderTestResult {
  provider: string;
  ok: boolean;
  message: string;
  /** Failure code (`auth`, `unreachable`, `rate_limited`, `unknown`) when `ok` is false. */
  code?: string;
}

async function testProviderEndpoint(
  kind: ProviderKind,
  configuredBaseUrl: string | undefined,
  apiKey: string,
): Promise<{ ok: boolean; message: string; code?: string }> {
  const result = await probeProviderConnection({ provider: kind, apiKey, baseUrl: configuredBaseUrl });
  return result.ok
    ? { ok: true, message: result.message }
    : { ok: false, message: result.message, code: result.code };
}

function validateOrganizationChart(
  reportsTo: Record<string, string>,
  memberIds: Set<string>,
  agentIds: Set<string>,
  ownerId: string,
): void {
  for (const [childId, parentId] of Object.entries(reportsTo)) {
    if (!memberIds.has(childId)) {
      throw new Error(`Organization chart references unknown member "${childId}"`);
    }
    if (!memberIds.has(parentId)) {
      throw new Error(`Organization chart references unknown manager "${parentId}"`);
    }
    if (childId === parentId) {
      throw new Error(`Member "${childId}" cannot report to itself`);
    }
  }

  const visiting = new Set<string>();
  const visited = new Set<string>();
  const walk = (memberId: string): void => {
    if (visited.has(memberId)) return;
    if (visiting.has(memberId)) {
      throw new Error(`Organization chart contains a cycle at member "${memberId}"`);
    }
    visiting.add(memberId);
    const parentId = reportsTo[memberId];
    if (parentId) walk(parentId);
    visiting.delete(memberId);
    visited.add(memberId);
  };
  for (const memberId of Object.keys(reportsTo)) walk(memberId);

  const getChainRoot = (memberId: string): string => {
    const parentId = reportsTo[memberId];
    return parentId ? getChainRoot(parentId) : memberId;
  };

  for (const agentId of agentIds) {
    const root = getChainRoot(agentId);
    if (root !== ownerId) {
      if (!reportsTo[agentId]) {
        throw new Error(
          `Agent "${agentId}" must report to the owner or a manager. Add an entry pointing to "${ownerId}".`,
        );
      }
      throw new Error(
        `Agent "${agentId}" reporting chain does not reach owner "${ownerId}". Ends at "${root}".`,
      );
    }
  }
}

export class SettingsService {
  /** Tokens by model id, for each organization and provider. */
  private readonly contextLengths = new Map<string, Map<string, number>>();

  constructor(
    private readonly repo: ApiRepository,
    private readonly teamStore: TeamStore,
    private readonly approvals?: {
      resolveApproval(input: ApprovalResolveInput): Promise<unknown> | unknown;
    },
  ) {}

  private loadTeamForOrganization(organizationId: string) {
    new ConfigSyncService(this.repo, this.teamStore).loadFromStoredConfig(organizationId);
    return requireTeam(this.teamStore, organizationId);
  }

  getTeamSettings(organizationId: string): TeamSettingsResponse {
    const team = this.loadTeamForOrganization(organizationId);
    const organization = requireOrganization(this.repo, organizationId);
    return {
      name: team.config.name,
      workspace: team.workspace,
      organizationChart: organization.organizationChart,
      agents: team.agents,
      roles: team.roles,
      channels: team.channels,
      tools: team.tools,
      policies: team.config.policies,
    };
  }

  listProviders(organizationId: string): ProviderStatus[] {
    const team = this.loadTeamForOrganization(organizationId);
    requireOrganization(this.repo, organizationId);
    return listProviderStatuses(team, this.repo.listProviderCredentials(organizationId));
  }

  upsertProviders(
    organizationId: string,
    providerKeys: Record<string, string>,
    providerAuthModes: Record<string, ProviderAuthMode> = {},
    providerBaseUrls: Record<string, string> = {},
    /** A model makes the provider the fallback; an empty one stops that. */
    providerFallbackModels: Record<string, string> = {},
  ): ProviderStatus[] {
    const team = this.loadTeamForOrganization(organizationId);
    requireOrganization(this.repo, organizationId);
    const normalizedProviderKeys = Object.fromEntries(
      Object.entries(providerKeys).map(([name, apiKey]) => [normalizeProviderKey(name), apiKey]),
    );
    const normalizedProviderAuthModes = Object.fromEntries(
      Object.entries(providerAuthModes).map(([name, authMode]) => [normalizeProviderKey(name), authMode]),
    ) as Record<string, ProviderAuthMode>;
    const normalizedProviderBaseUrls = Object.fromEntries(
      Object.entries(providerBaseUrls).map(([name, baseUrl]) => [normalizeProviderKey(name), baseUrl.trim()]),
    );
    const normalizedFallbackModels = Object.fromEntries(
      Object.entries(providerFallbackModels).map(([name, model]) => [normalizeProviderKey(name), model.trim()]),
    );

    const knownProviderSet = new Set(PROVIDER_KINDS);

    const unknownProviders: string[] = [];
    const needsRegistration: string[] = [];
    for (const providerName of new Set([
      ...Object.keys(normalizedProviderKeys),
      ...Object.keys(normalizedProviderAuthModes),
      ...Object.keys(normalizedProviderBaseUrls),
      ...Object.keys(normalizedFallbackModels),
    ])) {
      if (!team.providers[providerName]) {
        if (knownProviderSet.has(providerName as typeof PROVIDER_KINDS[number])) {
          needsRegistration.push(providerName);
        } else {
          unknownProviders.push(providerName);
        }
      }
    }
    if (unknownProviders.length > 0) {
      throw new Error(`Unknown provider keys: ${unknownProviders.join(', ')}`);
    }

    const settings = [normalizedProviderAuthModes, normalizedProviderBaseUrls, normalizedFallbackModels];
    if (needsRegistration.length > 0 || settings.some((entries) => Object.keys(entries).length > 0)) {
      const config = team.toJSON();
      const providerConfig = (name: string) =>
        (config.providers[name] ??= { kind: name as typeof PROVIDER_KINDS[number], models: [] });
      needsRegistration.forEach(providerConfig);
      for (const [name, authMode] of Object.entries(normalizedProviderAuthModes)) {
        providerConfig(name).authMode = authMode;
      }
      for (const [name, baseUrl] of Object.entries(normalizedProviderBaseUrls)) {
        providerConfig(name).baseUrl = baseUrl || undefined;
      }
      for (const [provider, model] of Object.entries(normalizedFallbackModels)) {
        if (model) config.fallbackProvider = { provider, model };
        else if (config.fallbackProvider?.provider === provider) config.fallbackProvider = undefined;
      }
      const updated = AgentTeam(config);
      this.teamStore.setTeam(updated, organizationId);
      persistTeamConfig(this.repo, organizationId, updated);
    }

    for (const [providerName, authMode] of Object.entries(normalizedProviderAuthModes)) {
      if (authMode === 'chatgpt') {
        this.repo.deleteProviderCredential(organizationId, providerName);
      }
    }

    for (const [providerName, apiKey] of Object.entries(normalizedProviderKeys)) {
      const authMode = normalizedProviderAuthModes[providerName];
      if (authMode === 'chatgpt') {
        continue;
      }
      this.repo.saveProviderCredential(organizationId, providerName, apiKey);
    }

    const providers = this.listProviders(organizationId);
    const connected = providers.find(({ name, hasKey }) => hasKey && (name in normalizedProviderKeys || name in normalizedProviderAuthModes));
    if (connected) this.giveProviderToAgentsWithout(organizationId, connected.name);
    return providers;
  }

  /** A team can be there before its first provider. Its agents then start with the one that comes, without more steps. */
  private giveProviderToAgentsWithout(organizationId: string, provider: string): void {
    const team = this.loadTeamForOrganization(organizationId);
    const config = team.providers[provider];
    const model = config?.defaultModel ?? defaultModelForProvider(config?.kind ?? provider);
    if (!model) return;
    for (const member of this.repo.listMembers(organizationId)) {
      if (member.kind !== AGENT_KIND || member.retiredAt || member.llm || team.getRole(member.roleName)?.provider) continue;
      this.repo.saveMember({ ...member, llm: provider, model: member.model ?? model });
    }
  }

  deleteProvider(organizationId: string, providerName: string): ProviderStatus[] {
    const team = this.loadTeamForOrganization(organizationId);
    requireOrganization(this.repo, organizationId);
    const normalizedName = normalizeProviderKey(providerName);
    const config = team.toJSON();
    if (config.providers[normalizedName]) {
      const { [normalizedName]: _removed, ...restProviders } = config.providers;
      config.providers = restProviders;
      if (config.fallbackProvider?.provider === normalizedName) config.fallbackProvider = undefined;
      const updated = AgentTeam(config);
      this.teamStore.setTeam(updated, organizationId);
      persistTeamConfig(this.repo, organizationId, updated);
    }
    this.repo.deleteProviderCredential(organizationId, normalizedName);
    return this.listProviders(organizationId);
  }

  async testProvider(organizationId: string, providerName: string): Promise<ProviderTestResult> {
    const team = this.loadTeamForOrganization(organizationId);
    requireOrganization(this.repo, organizationId);
    const providerKey = normalizeProviderKey(providerName);
    const authMode = team.getProvider(providerKey)?.authMode ?? (
      providerKey === 'openai-codex' ? 'chatgpt' : providerKey === 'anthropic-claude-code' ? 'claude-code' : undefined
    );

    if (!team.providers[providerKey]) {
      return { provider: providerKey, ok: false, message: `Unknown provider "${providerKey}"` };
    }

    if (authMode === 'chatgpt') {
      const { kind, baseUrl } = team.providers[providerKey];
      const address = kind === 'openai-codex' ? baseUrl : undefined;
      return { provider: providerKey, ...(await testProviderEndpoint('openai-codex', address, '')) };
    }

    if (authMode === 'claude-code') {
      return { provider: providerKey, ...(await testClaudeCode()) };
    }

    const provider = team.providers[providerKey];
    const key = this.repo.getProviderCredential(organizationId, providerKey) ?? '';
    // Ollama is keyless; every other API-key provider needs a saved key.
    if (key.trim() === '' && !isKeylessProviderKind(provider.kind)) {
      return {
        provider: providerKey,
        ok: false,
        message: providerKey === 'openai-codex' ? 'No Codex login configured' : providerKey === 'anthropic-claude-code' ? 'No Claude Code login configured' : 'No API key configured',
      };
    }

    const result = await testProviderEndpoint(provider.kind as ProviderKind, provider.baseUrl, key.trim());
    return { provider: providerKey, ...result };
  }

  /** Who decides now, and the models that can decide at one provider (its own by default), the best choice first. */
  async decisionModels(organizationId: string, chosenProvider?: string) {
    requireOrganization(this.repo, organizationId);
    const team = this.loadTeamForOrganization(organizationId);
    const decider = await currentDecider(this.repo, team, organizationId);
    const providerName = chosenProvider ?? decider?.provider;
    if (!providerName) return { models: [] };
    const name = normalizeProviderKey(providerName);
    const { kind = name, baseUrl } = team.providers[name] ?? {};
    const listChat = () => this.discoverModels(organizationId, name).catch(() => []);
    return { decider, models: await decisionModels(kind, listChat, baseUrl) };
  }

  /** Asks the model who would answer the last message of a person. Fails when the model cannot decide. */
  async tryDecider(organizationId: string, decider: Decider): Promise<{ memberIds: string[]; text: string }> {
    requireOrganization(this.repo, organizationId);
    const team = this.loadTeamForOrganization(organizationId);
    const agentIds = this.repo
      .listMembers(organizationId)
      .filter(({ kind, retiredAt }) => kind === AGENT_KIND && !retiredAt)
      .map(({ id }) => id);
    if (agentIds.length === 0) throw new Error('Add an agent first.');
    const general = this.repo.listAllChannels(organizationId).find(({ kind }) => kind === 'general');
    const threadId = general?.id ?? 'general';
    const last = this.repo.getLatestHumanMessageInThread(organizationId, threadId);
    const message = last ?? {
      id: 'decision-model-try', organizationId, threadId, senderId: 'owner', senderKind: 'human' as const, kind: 'human' as const,
      content: 'Hello team. What should we do first?', mentions: [], toolCalls: [], attachments: [], createdAt: new Date().toISOString(),
    };
    const memberIds = await decideAnswers(
      this.repo,
      team,
      (...question) => askDecisions(this.repo, team, organizationId, decider, ...question),
      message,
      agentIds,
    );
    return { memberIds: memberIds ?? [], text: message.content };
  }

  /** The modes of the model that an agent runs on. */
  async reasoningModes(organizationId: string, providerName: string, modelId: string) {
    requireOrganization(this.repo, organizationId);
    const name = normalizeProviderKey(providerName);
    const provider = this.loadTeamForOrganization(organizationId).providers[name];
    const key = this.repo.getProviderCredential(organizationId, name);
    // Without a key of their own, these two run on the subscription.
    const login = name === 'openai' ? 'openai-codex' : name === 'anthropic' ? 'anthropic-claude-code' : undefined;
    const onLogin = login && (!key || key === CODEX_SESSION_MARKER || provider?.authMode === 'chatgpt');
    return reasoningModes(onLogin ? login : provider?.kind ?? name, modelId);
  }

  async modelPicker(organizationId: string, providerName: string) {
    const name = normalizeProviderKey(providerName);
    requireOrganization(this.repo, organizationId);
    const provider = this.loadTeamForOrganization(organizationId).providers[name];
    if (provider) return { models: await this.discoverModels(organizationId, name) };
    if (!(PROVIDER_KINDS as readonly string[]).includes(name)) throw new Error('Unknown provider');
    const listed = isRouterKind(name) ? await publicRouterModels(name) : [];
    return { models: listed.length ? listed : await publicModels(name), needsConnection: true };
  }

  /** The models that a configured provider lists. Empty when the provider has no list. */
  async discoverModels(organizationId: string, providerName: string): Promise<DiscoveredModel[]> {
    const team = this.loadTeamForOrganization(organizationId);
    requireOrganization(this.repo, organizationId);
    const name = normalizeProviderKey(providerName);
    const provider = team.providers[name];
    if (!provider) {
      throw new Error(`No API key configured for ${providerName}. Models from static catalog shown.`);
    }
    const result = await probeProviderConnection({
      includeReleaseDates: true,
      provider: provider.kind,
      apiKey: this.repo.getProviderCredential(organizationId, name) ?? undefined,
      baseUrl: provider.baseUrl,
    });
    // Without a connection, the list that Codex sent last still helps.
    const known = !result.ok && result.code === 'unreachable' && provider.kind === 'openai-codex';
    const models = (result.ok ? result.models : known ? await withReleases(provider.kind, []) : undefined) ?? [];
    if (!result.ok && !models.length) throw new Error(`Discovery failed: ${result.message}`);
    this.contextLengths.set(
      `${organizationId}:${name}`,
      new Map(models.flatMap(({ id, contextLength }) => (contextLength ? [[id, contextLength]] : []))),
    );
    return models;
  }

  /** The context length that a provider lists for a model. Reads the list in the background when it is not known yet. */
  discoveredContextLength(organizationId: string, providerName: string, modelId: string): number | undefined {
    const key = `${organizationId}:${normalizeProviderKey(providerName)}`;
    const known = this.contextLengths.get(key);
    if (!known) {
      // One attempt per provider: this runs on every message.
      this.contextLengths.set(key, new Map());
      this.discoverModels(organizationId, providerName).catch(() => undefined);
    }
    return known?.get(modelId);
  }

  addMember(input: AddMemberInput): Member {
    requireOrganization(this.repo, input.organizationId);
    const team = this.loadTeamForOrganization(input.organizationId);
    const existingRole = team.getRole(input.roleName);
    if (input.kind === AGENT_KIND && !input.role && !existingRole) {
      throw new Error(`Role "${input.roleName}" not found`);
    }
    const role = input.role || existingRole
      ? defineRole({
          ...existingRole,
          ...input.role,
          name: input.roleName,
          id: input.role?.id ?? existingRole?.id ?? input.roleName,
          provider: input.role?.provider ?? existingRole?.provider,
          model: input.role?.model ?? existingRole?.model,
        })
      : undefined;
    const memberId =
      input.kind === AGENT_KIND
        ? resolveAgentMemberId(this.repo, input.organizationId, input.name)
        : randomUUID();
    const existingMember =
      input.kind === AGENT_KIND ? this.repo.getMember(input.organizationId, memberId) : null;
    const member = MemberSchema.parse({
      id: memberId,
      organizationId: input.organizationId,
      name: input.name,
      kind: input.kind,
      roleName: input.roleName,
      llm: input.llm ? normalizeProviderKey(input.llm) : undefined,
      model: input.model,
      shellApprovalMode: parseShellApprovalMode(input.shellApprovalMode, existingMember?.shellApprovalMode),
      createdAt: existingMember?.createdAt,
      retiredAt: undefined,
    });
    const saved = this.repo.saveMember(member);
    if (input.kind === AGENT_KIND) {
      upsertDashboardTeamOverride(this.repo, input.organizationId, this.teamStore, {
        role,
        agent: createAgent(saved.id, saved.roleName, input.personalityName ?? 'direct'),
      });
    }
    upsertWorkspaceMemberScopes(
      this.repo,
      input.organizationId,
      saved.id,
      role?.workspaceScopes ?? [],
    );
    ensureMemberSelfChannel(this.repo, input.organizationId, saved);
    addMemberToDefaultChannels(this.repo, team, input.organizationId, saved);
    for (const channelId of input.channelIds ?? []) {
      const channel = this.repo.getChannel(input.organizationId, channelId);
      if (!channel) continue;
      const memberIds = new Set(channel.memberIds);
      memberIds.add(saved.id);
      this.repo.setChannelMembers(input.organizationId, channelId, [...memberIds].sort());
    }
    return saved;
  }

  updateMember(input: UpdateMemberInput): Member {
    requireOrganization(this.repo, input.organizationId);
    const team = this.loadTeamForOrganization(input.organizationId);
    const member = this.repo.getMember(input.organizationId, input.memberId);
    if (!member) {
      throw new Error(`Member not found: ${input.memberId}`);
    }
    if (member.kind !== AGENT_KIND) {
      throw new Error('Only agents can be edited here');
    }

    // An agent that moves to another role must not bring its old settings into that role.
    const existingRole = team.roles.find((role) => role.name === input.roleName) ?? team.getRole(member.roleName);
    const nextRole = defineRole({
      ...existingRole,
      ...input.role,
      id: input.role.id ?? existingRole?.id ?? input.roleName,
      name: input.roleName,
      kind: AGENT_KIND,
      provider: input.role.provider ?? existingRole?.provider,
      model: input.role.model ?? existingRole?.model,
    });

    const saved = this.repo.saveMember(
      MemberSchema.parse({
        ...member,
        name: input.name,
        roleName: input.roleName,
        llm: input.llm !== undefined ? normalizeProviderKey(input.llm) : member.llm,
        model: input.model !== undefined ? input.model : member.model,
        shellApprovalMode: parseShellApprovalMode(input.shellApprovalMode, member.shellApprovalMode),
      }),
    );

    upsertDashboardTeamOverride(
      this.repo,
      input.organizationId,
      this.teamStore,
      {
        role: nextRole,
        agent: createAgent(saved.id, saved.roleName, input.personalityName),
      },
      {
        previousAgentName: member.id,
        previousRoleName: this.repo.listMembers(input.organizationId).some(
          (item) => item.kind === AGENT_KIND && item.id !== member.id && item.roleName === member.roleName,
        )
          ? undefined
          : member.roleName,
      },
    );

    upsertWorkspaceMemberScopes(
      this.repo,
      input.organizationId,
      saved.id,
      nextRole.workspaceScopes ?? [],
    );

    ensureMemberSelfChannel(this.repo, input.organizationId, saved);
    if (input.channelIds !== undefined) {
      const visibleChannels = visibleChannelsFromRepo(this.repo, input.organizationId);
      const channelIds = new Set(input.channelIds);
      for (const channel of visibleChannels) {
        const memberIds = new Set(channel.memberIds);
        if (channelIds.has(channel.id)) {
          memberIds.add(saved.id);
        } else {
          memberIds.delete(saved.id);
        }
        this.repo.setChannelMembers(input.organizationId, channel.id, [...memberIds].sort());
      }
    }

    return saved;
  }

  patchMemberPreferences(input: PatchMemberPreferencesInput): Member {
    requireOrganization(this.repo, input.organizationId);
    const member = this.repo.getMember(input.organizationId, input.memberId);
    if (!member) {
      throw new Error(`Member not found: ${input.memberId}`);
    }
    if (member.kind !== AGENT_KIND) {
      throw new Error('Only agents can be edited here');
    }
    if (
      input.shellApprovalMode === undefined &&
      input.llm === undefined &&
      input.model === undefined
    ) {
      throw new Error('At least one preference field is required');
    }

    return this.repo.saveMember(
      MemberSchema.parse({
        ...member,
        llm: input.llm !== undefined ? normalizeProviderKey(input.llm) : member.llm,
        model: input.model !== undefined ? input.model : member.model,
        shellApprovalMode: parseShellApprovalMode(input.shellApprovalMode, member.shellApprovalMode),
      }),
    );
  }

  deleteMember(organizationId: string, memberId: string): void {
    requireOrganization(this.repo, organizationId);
    const member = this.repo.getMember(organizationId, memberId);
    if (!member) {
      throw new Error(`Member not found: ${memberId}`);
    }
    if (member.kind !== AGENT_KIND) {
      throw new Error('Only agents can be deleted');
    }

    const now = new Date().toISOString();
    this.repo.saveMember({
      ...member,
      retiredAt: now,
    });

    const otherAgentsUseRole = this.repo.listMembers(organizationId).some(
      (item) =>
        item.kind === AGENT_KIND &&
        item.id !== memberId &&
        !item.retiredAt &&
        item.roleName === member.roleName,
    );

    stripAgentFromPersistedTeamConfig(
      this.repo,
      organizationId,
      memberId,
      member.roleName,
      otherAgentsUseRole,
    );

    deleteDashboardTeamOverride(
      this.repo,
      organizationId,
      this.teamStore,
      memberId,
      member.roleName,
    );

    // Remove the retired member from all channel memberships
    const allChannels = this.repo.listAllChannels(organizationId);
    for (const channel of allChannels) {
      if (channel.memberIds.includes(memberId)) {
        const nextMemberIds = channel.memberIds.filter((id) => id !== memberId);
        this.repo.setChannelMembers(organizationId, channel.id, nextMemberIds);
      }
    }

    // Delete all scheduled jobs owned by the retired member
    const allJobs = this.repo.listScheduledJobs(organizationId);
    for (const job of allJobs) {
      if (job.memberId === memberId) {
        this.repo.deleteScheduledJob(organizationId, job.id);
      }
    }
  }

  addChannel(input: CreateChannelInput): Channel {
    requireOrganization(this.repo, input.organizationId);
    const channel = this.repo.saveChannel(
      ChannelSchema.parse({
        id: randomUUID(),
        organizationId: input.organizationId,
        name: input.name,
        kind: 'group',
        topic: input.topic ?? '',
        memberIds: [],
      }),
    );
    ensureChannelThread(this.repo, input.organizationId, channel);
    return channel;
  }

  async updatePolicies(input: UpdatePoliciesInput): Promise<OrganizationSettingsResponse> {
    requireOrganization(this.repo, input.organizationId);
    // Saves only a model that really decides, so the first message does not find out.
    if (input.decider) await this.tryDecider(input.organizationId, input.decider);
    const team = this.loadTeamForOrganization(input.organizationId);
    const previousRequireApprovalForWrites = team.config.policies.requireApprovalForWrites;
    const previousRequireApprovalForShell = team.config.policies.requireApprovalForShell;
    const previousShellApprovalMode = team.config.policies.shellApprovalMode;

    if (input.decider !== undefined) {
      const automatic = await automaticDecider(this.repo, team, input.organizationId);
      const { provider, model } = input.decider ?? {};
      // The automatic choice stays automatic, so it moves on with newer models.
      const same = provider === automatic?.provider && model === automatic?.model;
      team.config.policies.decider = same ? undefined : (input.decider ?? undefined);
    }
    const { policies } = team.config;
    if (input.voiceModel) policies.voiceModel = input.voiceModel;
    if (input.voices) policies.voices = { ...policies.voices, ...input.voices };
    if (input.requireApprovalForWrites !== undefined) {
      team.config.policies.requireApprovalForWrites = input.requireApprovalForWrites;
    }
    if (input.shellApprovalMode !== undefined) {
      team.config.policies.shellApprovalMode = input.shellApprovalMode;
      team.config.policies.requireApprovalForShell =
        input.shellApprovalMode !== 'allow_all';
    } else if (input.requireApprovalForShell !== undefined) {
      team.config.policies.requireApprovalForShell = input.requireApprovalForShell;
      team.config.policies.shellApprovalMode = shellApprovalModeFromLegacyRequireShell(
        input.requireApprovalForShell,
      );
    }

    persistTeamConfig(this.repo, input.organizationId, team);

    const effectiveRequireApprovalForWrites = team.config.policies.requireApprovalForWrites;
    const effectiveRequireApprovalForShell = team.config.policies.requireApprovalForShell;
    const effectiveShellApprovalMode = team.config.policies.shellApprovalMode;
    const writesApprovalTurnedOff =
      previousRequireApprovalForWrites !== false &&
      effectiveRequireApprovalForWrites === false;
    const shellApprovalTurnedOff =
      (previousRequireApprovalForShell !== false || previousShellApprovalMode !== 'allow_all') &&
      (effectiveRequireApprovalForShell === false || effectiveShellApprovalMode === 'allow_all');

    if (writesApprovalTurnedOff || shellApprovalTurnedOff) {
      await this.autoApprovePendingByPolicy(input.organizationId, {
        writes: writesApprovalTurnedOff,
        shell: shellApprovalTurnedOff,
      });
    }

    return this.getOrganizationSettings(input.organizationId);
  }

  private async autoApprovePendingByPolicy(
    organizationId: string,
    options: { writes: boolean; shell: boolean },
  ): Promise<void> {
    if (!this.approvals) return;

    const pending = this.repo.listPendingApprovals(organizationId);
    const toApprove = pending.filter((approval) => {
      if (options.shell && approval.resourceType === 'shell' && approval.action === 'execute') {
        return true;
      }
      if (options.writes && approval.action === 'write') {
        return true;
      }
      return false;
    });

    for (const approval of toApprove) {
      await this.approvals.resolveApproval({
        organizationId,
        approvalId: approval.id,
        status: 'approved',
        resolution: 'allow_once',
        reason: 'Auto-approved because policy was disabled.',
      });
    }
  }

  updateChannel(input: UpdateChannelInput): Channel {
    requireOrganization(this.repo, input.organizationId);
    const existing = this.repo.getChannel(input.organizationId, input.channelId);
    if (!existing) {
      throw new Error(`Channel not found: ${input.channelId}`);
    }

    this.repo.saveChannel(
      ChannelSchema.parse({
        ...existing,
        name: input.name ?? existing.name,
        topic: input.topic !== undefined ? input.topic : existing.topic,
        volunteers: input.volunteers ?? existing.volunteers,
      }),
    );
    if (input.memberIds !== undefined) {
      const activeMemberIds = new Set(
        this.repo
          .listMembers(input.organizationId)
          .filter((member) => !member.retiredAt)
          .map((member) => member.id),
      );
      this.repo.setChannelMembers(
        input.organizationId,
        existing.id,
        resolveChannelMemberIds(input.memberIds, activeMemberIds),
      );
    }

    return this.repo.getChannel(input.organizationId, existing.id) ?? existing;
  }

  deleteChannel(organizationId: string, channelId: string): void {
    requireOrganization(this.repo, organizationId);
    const existing = this.repo.getChannel(organizationId, channelId);
    if (!existing) {
      throw new Error(`Channel not found: ${channelId}`);
    }
    this.repo.deleteChannel(organizationId, channelId);
  }

  getOrganizationSettings(organizationId: string): OrganizationSettingsResponse {
    requireOrganization(this.repo, organizationId);
    const organization = this.repo.getOrganization(organizationId);
    if (!organization) {
      throw new Error(`Organization not found: ${organizationId}`);
    }
    return {
      organization,
      members: this.repo.listMembers(organizationId),
      channels: visiblePublicChannels(visibleChannelsFromRepo(this.repo, organizationId)),
    };
  }

  updateOrganizationSettings(input: UpdateOrganizationInput): OrganizationSettingsResponse {
    const organization = this.repo.getOrganization(input.organizationId);
    if (!organization) {
      throw new Error(`Organization not found: ${input.organizationId}`);
    }

    if (
      input.organizationName !== undefined &&
      this.isConfigOwnedField(input.organizationId, 'organization', input.organizationId, 'name')
    ) {
      throw new Error('Organization name is managed by config and cannot be edited here');
    }

    if (input.workspaceRoot !== undefined) {
      if (
        this.isConfigOwnedField(
          input.organizationId,
          'organization',
          input.organizationId,
          'workspace.root',
        )
      ) {
        throw new Error('Project folder is managed by config and cannot be edited here');
      }
    }

    if (input.organizationChart) {
      if (
        this.isConfigOwnedField(
          input.organizationId,
          'organization',
          input.organizationId,
          'organizationChart',
        )
      ) {
        throw new Error('Organization chart is managed by config and cannot be edited here');
      }

      const members = this.repo.listMembers(input.organizationId);
      const owner = members.find((m) => m.kind === 'human' && m.roleName === 'owner');
      if (!owner) {
        throw new Error(
          'Cannot update organization chart: no owner found. Complete onboarding first.',
        );
      }
      const memberIds = new Set(members.map((m) => m.id));
      const agentIds = new Set(members.filter((m) => m.kind === AGENT_KIND).map((m) => m.id));
      validateOrganizationChart(input.organizationChart.reportsTo, memberIds, agentIds, owner.id);
    }

    const nextName = input.organizationName ?? organization.name;
    let nextRoot = organization.workspace.root;
    if (input.workspaceRoot !== undefined) {
      nextRoot = assertWorkspaceRootPathExists(input.workspaceRoot);
      const normalizedRoot = normalizeProjectFolderPath(nextRoot);
      if (normalizedRoot !== normalizeProjectFolderPath(organization.workspace.root)) {
        assertProjectFolderAvailable(
          this.repo,
          this.repo.listOrganizations(),
          normalizedRoot,
          input.organizationId,
        );
      }
    }
    const updated = this.repo.saveOrganization({
      ...organization,
      name: nextName,
      workspace: {
        ...organization.workspace,
        root: nextRoot,
      },
      organizationChart: input.organizationChart ?? organization.organizationChart,
    });

    if (input.organizationName !== undefined || input.workspaceRoot !== undefined) {
      const team = this.loadTeamForOrganization(input.organizationId);
      const config = team.toJSON() as Record<string, unknown>;
      const workspace =
        typeof config.workspace === 'object' && config.workspace
          ? (config.workspace as Record<string, unknown>)
          : {};
      const updatedTeam = loadAgentTeam({
        ...config,
        name: nextName,
        workspace: {
          ...workspace,
          root: nextRoot,
        },
      });
      this.teamStore.setTeam(updatedTeam, input.organizationId);
      persistTeamConfig(this.repo, input.organizationId, updatedTeam);
    }

    return {
      organization: updated,
      members: activeMembers(this.repo, input.organizationId),
      channels: visiblePublicChannels(visibleChannelsFromRepo(this.repo, input.organizationId)),
    };
  }

  private isConfigOwnedField(
    organizationId: string,
    entityType: Parameters<ApiRepository['getConfigFieldOwnership']>[1],
    entityId: string,
    fieldName: string,
  ): boolean {
    const ownership = this.repo.getConfigFieldOwnership(
      organizationId,
      entityType,
      entityId,
      fieldName,
    );
    return ownership?.owner === 'config' && !ownership.allowDashboardOverride;
  }

  /** Everything a person chose to "always allow", newest first, one record for each thing. */
  listAllowRules(organizationId: string): PolicyAllowRuleRecord[] {
    const rules = new Map<string, PolicyAllowRuleRecord>();
    for (const grant of this.repo.listApprovalGrants(organizationId)) {
      const label = describeGrant(grant);
      const key = JSON.stringify(label);
      if (rules.has(key)) continue;
      rules.set(key, {
        ...label,
        agentId: grant.requestedBy,
        state: 'allow',
        reason: parseApprovalReasonValue(grant.reason, 'note') ?? undefined,
        updatedAt: grant.resolvedAt,
      });
    }
    return [...rules.values()];
  }

  /**
   * Makes the next matching call ask again. A grant covers every agent, so this removes
   * all grants shown under the same label, whichever agent asked for them.
   */
  revokeAllowRule(organizationId: string, mcpId: string, toolName: string): void {
    for (const grant of this.repo.listApprovalGrants(organizationId)) {
      const label = describeGrant(grant);
      if (label.mcpId === mcpId && label.toolName === toolName) {
        this.repo.revokeApprovalGrant(organizationId, grant.id);
      }
    }
  }
}

/** Where a grant applies (folder, file or connector) and what it allows there. */
function describeGrant(
  grant: ReturnType<ApiRepository['listApprovalGrants']>[number],
): Pick<PolicyAllowRuleRecord, 'mcpId' | 'toolName'> {
  const { scope } = grant;
  const computer = parseComputerScope(scope);
  if (computer) return { mcpId: `computer:${computer.memberId}:${computer.bundleId}`, toolName: computer.name };
  const isFamily =
    grant.reason.startsWith(APPROVAL_GRANT_FAMILY_PREFIX) ||
    canonicalizeApprovalFamilyScope(scope) === scope;
  const shell = parseShellScope(scope);
  if (shell) {
    return {
      mcpId: shell.cwd,
      toolName: isFamily ? `any ${shell.command} command` : shellInvocationDisplayLine(shell),
    };
  }
  const file = parseFilesystemScope(scope);
  if (file) {
    return { mcpId: file.resourcePath, toolName: isFamily ? `any ${file.action}` : `one exact ${file.action}` };
  }
  const connector = parseConnectorScope(scope);
  if (connector) {
    return { mcpId: connector.serverId, toolName: `${connector.toolName} with the same arguments` };
  }
  return { mcpId: grant.resourceType, toolName: scope };
}

export function visibleChannelsFromRepo(repo: ApiRepository, organizationId: string): Channel[] {
  return collectCursorPages((cursor) =>
    repo.listChannels(organizationId, cursor, 500, ['self', 'dm']),
  );
}
