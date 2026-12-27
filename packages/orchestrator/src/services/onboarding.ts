import { randomUUID } from 'node:crypto';
import { normalizeProviderKey } from '@ujima/framework';
import {
  AGENT_KIND,
  PROVIDER_KINDS,
  defaultModelForProvider,
  ChannelSchema,
  MemberSchema,
  OrganizationSchema,
  type Channel,
  type Member,
  type Organization,
} from '@ujima/shared';
import { loadAgentTeam, type AgentTeamHandle } from '@ujima/framework';
import type { ApiRepository } from './repository-reader.js';
import type { TeamStore } from './team-store.js';
import { summarizeTeam, validateProviderKeys, type TeamSummary } from './team.js';
import { addMemberToDefaultChannels, ensureDirectMessageConversation, ensureMemberSelfChannel } from './member-channels.js';
import {
  assertWorkspaceRootPathExists,
  normalizeProjectFolderPath,
  upsertWorkspaceMemberScopes,
} from './workspace-root.js';
import { COMPUTER_SKILL_URL, isSkillUsable } from './built-in-skills.js';
import { reclaimOrphanOrganizationsAtPath } from './workspace-path-claim.js';
import { persistTeamConfig } from './config-sync.js';
import { visibleChannelsFromRepo } from './settings.js';
import { visiblePublicChannels } from './channel-visibility.js';
import type { PluginRegistryService } from './plugin-registry.js';

/**
 * Skills to install automatically for every new organisation.
 * These are best-effort: a network error or invalid URL is logged and
 * skipped rather than failing the onboarding request.
 */
const DEFAULT_SKILL_URLS: readonly string[] = [
  COMPUTER_SKILL_URL,
  'https://github.com/openai/skills/tree/main/skills/.curated/define-goal',
  'https://github.com/Vincent-presh/whats-next',
];
const SEEDED_SKILLS_KEY = 'seeded_default_skills';

export interface OnboardingInlineTeam {
  name?: string;
  agents?: unknown[];
  roles?: unknown[];
  channels?: unknown[];
  providers?: Record<string, unknown>;
  fallbackProvider?: unknown;
  organizationChart?: { reportsTo: Record<string, string> };
  policies?: unknown;
}

export interface OnboardingInput {
  organizationName: string;
  ownerName: string;
  workspaceRoot: string;
  providerKeys: Record<string, string>;
  team: OnboardingInlineTeam;
}

export interface OnboardingResult {
  organization: Organization;
  members: Member[];
  channels: Channel[];
  team: TeamSummary;
}

function channelId(channel: { id?: string; name: string }): string {
  return channel.id ?? channel.name;
}

function buildInitialOrganizationChart(
  ownerId: string,
  agents: { name: string; roleName: string }[],
): { reportsTo: Record<string, string> } {
  const reportsTo: Record<string, string> = {};
  const byRole = new Map<string, string[]>();

  for (const agent of agents) {
    const current = byRole.get(agent.roleName) ?? [];
    current.push(agent.name);
    byRole.set(agent.roleName, current);
  }

  const engineeringManagerId = byRole.get('engineering-manager')?.[0] ?? ownerId;

  for (const agent of agents) {
    if (agent.roleName === 'engineering-manager' || agent.roleName === 'pm') {
      reportsTo[agent.name] = ownerId;
      continue;
    }
    if (
      agent.roleName === 'frontend-engineer' ||
      agent.roleName === 'backend-engineer' ||
      agent.roleName === 'qa-engineer' ||
      agent.roleName === 'code-reviewer'
    ) {
      reportsTo[agent.name] = engineeringManagerId;
    }
  }

  return { reportsTo };
}

/** Starter role/agent seeded when onboarding arrives without a team config. */
export const STARTER_ROLE_NAME = 'senior-engineer';
export const STARTER_AGENT_NAME = 'Senior Engineer';
const STARTER_ROLE_TITLE = 'Software Engineer';
const STARTER_ROLE_INSTRUCTIONS = 'Lead architecture, code quality, and complex implementation.';
const STARTER_CHANNEL = {
  id: 'channel-general',
  name: 'general',
  kind: 'general',
  topic: 'General discussions and updates',
  memberIds: [] as string[],
};

const PROVIDER_AUTH_MODE_BY_KIND: Record<string, 'chatgpt' | 'claude-code'> = {
  'openai-codex': 'chatgpt',
  'anthropic-claude-code': 'claude-code',
};

function hasRoles(team: OnboardingInlineTeam): boolean {
  return Array.isArray(team.roles) && team.roles.length > 0;
}

/**
 * Mirror of the web wizard's `buildStarterDraft()` → `buildOnboardingRequest()`
 * payload: one `senior-engineer` role, one "Senior Engineer" agent in
 * #general reporting to the owner, on the first supplied provider. With no
 * provider the role is left provider-less; the agent is still created and
 * its first run fails with the friendly "no model provider" copy until a
 * provider is added in Settings.
 */
export function buildStarterTeam(
  team: OnboardingInlineTeam,
  providerKeys: Record<string, string>,
): OnboardingInlineTeam {
  const providerNames = [
    ...Object.keys(providerKeys).map((name) => normalizeProviderKey(name)),
    ...Object.keys(team.providers ?? {}).map((name) => normalizeProviderKey(name)),
  ];
  const provider = providerNames[0];
  const providers: Record<string, unknown> = { ...(team.providers ?? {}) };
  for (const name of new Set(Object.keys(providerKeys).map((key) => normalizeProviderKey(key)))) {
    if (providers[name]) continue;
    if (!(PROVIDER_KINDS as readonly string[]).includes(name)) {
      throw new Error(`Unknown provider keys: ${name}`);
    }
    providers[name] = {
      kind: name,
      ...(PROVIDER_AUTH_MODE_BY_KIND[name] ? { authMode: PROVIDER_AUTH_MODE_BY_KIND[name] } : {}),
      models: [],
    };
  }
  const model = provider ? defaultModelForProvider(provider) || undefined : undefined;
  return {
    ...team,
    roles: [
      {
        kind: AGENT_KIND,
        name: STARTER_ROLE_NAME,
        title: STARTER_ROLE_TITLE,
        description: STARTER_ROLE_TITLE,
        instructions: STARTER_ROLE_INSTRUCTIONS,
        ...(provider ? { provider } : {}),
        ...(model ? { model } : {}),
        workspaceScopes: [],
        tools: [],
        channels: [STARTER_CHANNEL.name],
        skills: [],
      },
    ],
    agents: [
      {
        kind: AGENT_KIND,
        name: STARTER_AGENT_NAME,
        roleName: STARTER_ROLE_NAME,
        personalityName: 'direct',
      },
    ],
    channels: team.channels?.length ? team.channels : [{ ...STARTER_CHANNEL }],
    providers,
    organizationChart: { reportsTo: { [STARTER_AGENT_NAME]: '@owner' } },
  };
}

export class OnboardingService {
  constructor(
    private readonly repo: ApiRepository,
    private readonly teamStore: TeamStore,
    private readonly pluginRegistry?: PluginRegistryService,
  ) {}

  async onboard(input: OnboardingInput): Promise<OnboardingResult> {
    // The org-chart can reference the owner as a manager via either the
    // owner's display name or the literal "Owner"/"owner" sentinels (used
    // by the web seed draft). The framework's `createOrganizationChart`
    // only resolves agent refs and would throw on an owner ref, so we
    // pre-allocate `ownerId`, split owner-targeting entries off, hand
    // only agent-only edges to `loadAgentTeam`, then merge owner edges
    // back in with the value resolved to `ownerId`.
    const ownerId = randomUUID();
    const ownerNameTrimmed = input.ownerName.trim();
    const organizationName = input.organizationName.trim();
    if (!organizationName || !ownerNameTrimmed) {
      throw new Error('Organization and owner names are required');
    }
    // Accepted owner-manager refs in the inbound chart, in priority order:
    //   * `@owner`             — the stable sentinel emitted by the web
    //                            onboarding form. Survives owner renames.
    //   * `<input.ownerName>`  — legacy form (display-name string).
    //   * `Owner` / `owner`    — legacy seed-draft labels.
    // All resolve to the owner member's id below.
    const isOwnerRef = (ref: string): boolean => {
      if (!ref) return false;
      if (ref === '@owner') return true;
      if (ownerNameTrimmed && ref === ownerNameTrimmed) return true;
      return ref === 'Owner' || ref === 'owner';
    };

    // `ujima init` without a ujima.config.ts sends `team: {}`. Seed the same
    // one-agent starter team the web wizard creates instead of failing the
    // framework's `roles.min(1)` check.
    const teamInput = hasRoles(input.team)
      ? input.team
      : buildStarterTeam(input.team, input.providerKeys);

    const inboundReports = teamInput.organizationChart?.reportsTo ?? {};
    const agentOnlyReports: Record<string, string> = {};
    const ownerTargetingReports: Record<string, string> = {};
    // `teamInput.agents` is typed `unknown[]` on this loose API surface;
    // narrow inline before reading `name`.
    const agentNames = new Set(
      ((teamInput.agents ?? []) as { name?: unknown }[])
        .map((agent) => (typeof agent?.name === 'string' ? agent.name : ''))
        .filter((name) => name.length > 0),
    );
    for (const [child, parent] of Object.entries(inboundReports)) {
      // Agent name on the manager side wins over an owner-label collision —
      // role names are first-class refs; the owner sentinel is the fallback.
      if (agentNames.has(parent)) {
        agentOnlyReports[child] = parent;
      } else if (isOwnerRef(parent)) {
        ownerTargetingReports[child] = ownerId;
      } else {
        // Unknown ref — let the framework throw the descriptive error
        // it already produces for unresolved agent refs.
        agentOnlyReports[child] = parent;
      }
    }

    const workspaceRoot = assertWorkspaceRootPathExists(input.workspaceRoot);
    const normalizedNewRoot = normalizeProjectFolderPath(workspaceRoot);

    const existingOrgs = this.repo.listOrganizationsWithSignIn();
    for (const org of existingOrgs) {
      if (!org.workspace?.root) continue;
      if (normalizeProjectFolderPath(org.workspace.root) === normalizedNewRoot) {
        throw new Error(`A workspace with the project folder "${org.workspace.root}" already exists.`);
      }
    }

    const team: AgentTeamHandle = loadAgentTeam({
      name: teamInput.name?.trim() || organizationName,
      workspace: { root: workspaceRoot },
      agents: teamInput.agents ?? [],
      roles: teamInput.roles ?? [],
      channels: teamInput.channels ?? [],
      providers: teamInput.providers ?? {},
      fallbackProvider: teamInput.fallbackProvider,
      organizationChart: { reportsTo: agentOnlyReports },
      policies: teamInput.policies,
    } as Record<string, unknown>);

    const normalizedProviderKeys = Object.fromEntries(
      Object.entries(input.providerKeys).map(([name, apiKey]) => [
        normalizeProviderKey(name),
        apiKey.trim(),
      ]),
    );
    const { unknownProviders, missingProviders } = validateProviderKeys(
      team,
      normalizedProviderKeys,
    );
    if (unknownProviders.length > 0) {
      throw new Error(`Unknown provider keys: ${unknownProviders.join(', ')}`);
    }
    if (missingProviders.length > 0) {
      throw new Error(`Missing provider keys: ${missingProviders.join(', ')}`);
    }

    const emptyCatalog = { get: () => undefined };
    reclaimOrphanOrganizationsAtPath(this.repo, emptyCatalog, normalizedNewRoot);

    const organizationId = randomUUID();
    // Owner-targeting edges win over the framework's normalised set —
    // they are what the user explicitly configured. Fall back to the
    // built-in chart only when the user supplied nothing at all.
    const mergedReportsTo = {
      ...team.organizationChart.reportsTo,
      ...ownerTargetingReports,
    };
    const organizationChart =
      Object.keys(mergedReportsTo).length > 0
        ? { reportsTo: mergedReportsTo }
        : buildInitialOrganizationChart(ownerId, team.agents);

    const organization = OrganizationSchema.parse({
      id: organizationId,
      name: organizationName,
      workspace: team.workspace,
      organizationChart,
    });

    const owner = MemberSchema.parse({
      id: ownerId,
      organizationId,
      name: ownerNameTrimmed,
      kind: 'human',
      roleName: 'owner',
      presence: 'offline',
      createdAt: new Date().toISOString(),
    });

    const members: Member[] = [
      owner,
      ...team.agents.map((agent) =>
        MemberSchema.parse({
          id: agent.name,
          organizationId,
          name: agent.name,
          kind: AGENT_KIND,
          roleName: agent.roleName,
          presence: 'offline',
          createdAt: new Date().toISOString(),
        }),
      ),
    ];

    const channels: Channel[] = team.channels.map((config) =>
      ChannelSchema.parse({
        id: channelId(config),
        organizationId,
        name: config.name,
        kind: config.kind,
        topic: config.topic,
        memberIds: config.memberIds ?? [],
      }),
    );

    const channelsByName = new Map(channels.map((channel) => [channel.name, channel]));
    const channelMemberships = new Map<string, Set<string>>(
      channels.map((channel) => [channel.id, new Set(channel.memberIds)]),
    );
    const memberIdsByRole = new Map<string, string[]>();

    for (const member of members) {
      if (member.kind !== AGENT_KIND) continue;
      const ids = memberIdsByRole.get(member.roleName) ?? [];
      ids.push(member.id);
      memberIdsByRole.set(member.roleName, ids);
    }

    for (const agent of team.agents) {
      const role = team.getRole(agent.roleName);
      if (!role) continue;
      const agentIds = memberIdsByRole.get(agent.roleName) ?? [];
      for (const channelName of role.channels) {
        const channel = channelsByName.get(channelName);
        if (!channel) continue;
        for (const memberId of agentIds) {
          channelMemberships.get(channel.id)?.add(memberId);
        }
      }
    }

    const result = this.repo.transaction(() => {
      this.repo.saveOrganization(organization);
      for (const [providerName, apiKey] of Object.entries(normalizedProviderKeys)) {
        this.repo.saveProviderCredential(organizationId, providerName, apiKey);
      }
      for (const member of members) {
        this.repo.saveMember(member);
        const role = team.getRole(member.roleName);
        upsertWorkspaceMemberScopes(
          this.repo,
          organizationId,
          member.id,
          role?.workspaceScopes ?? [],
        );
        ensureMemberSelfChannel(this.repo, organizationId, member);
      }

      const starterAgent = members.find((member) => member.kind === AGENT_KIND);
      if (starterAgent) {
        ensureDirectMessageConversation(this.repo, organizationId, owner, starterAgent);
      }
      for (const channel of channels) this.repo.saveChannel(channel);
      for (const [id, ids] of channelMemberships) {
        this.repo.setChannelMembers(organizationId, id, [...ids]);
      }
      for (const member of members) {
        addMemberToDefaultChannels(this.repo, team, organizationId, member);
      }
      persistTeamConfig(this.repo, organizationId, team);

      return {
        organization,
        members,
        channels: visiblePublicChannels(visibleChannelsFromRepo(this.repo, organizationId)),
        team: summarizeTeam(team),
      };
    });

    this.teamStore.setTeam(team, organizationId);

    // Seed default skills — best-effort, async so network errors
    // never block or fail the onboarding response.
    void this.seedDefaultSkills(organizationId, ownerId);

    return result;
  }

  /**
   * Installs each default skill once per organization, so that a skill which a person removed stays removed.
   * One that failed is tried again at the next start.
   */
  async seedDefaultSkills(
    organizationId: string,
    createdBy: string,
  ): Promise<void> {
    if (!this.pluginRegistry) return;
    for (const url of DEFAULT_SKILL_URLS.filter(isSkillUsable)) {
      try {
        // Read inside the try: the daemon can stop, and close the database, during a download.
        const seeded = JSON.parse(this.repo.getWorkspaceSetting(organizationId, SEEDED_SKILLS_KEY) ?? '[]') as string[];
        if (seeded.includes(url)) continue;
        if (!this.repo.getPluginInstallBySourceUrl(organizationId, url)) {
          await this.pluginRegistry.installFromUrl({ organizationId, createdBy, sourceUrl: url });
        }
        this.repo.saveWorkspaceSetting(organizationId, SEEDED_SKILLS_KEY, JSON.stringify([...seeded, url]));
      } catch (err) {
        // best-effort: log and continue — a bad URL or network hiccup
        // should never break org creation or the migration sweep.
        console.warn(
          `[onboarding] failed to seed default skill from ${url}: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
  }
}
