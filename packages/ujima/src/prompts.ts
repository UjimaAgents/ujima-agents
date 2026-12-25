import { readFileSync, readdirSync, type Dirent } from 'node:fs';
import { basename, join } from 'node:path';
import type { Channel, Member, OrganizationChart, SkillInstall } from '@ujima/shared';
import {
  COLLABORATION_PROTOCOL,
  SHARED_AGENT_SYSTEM_PROMPT,
  buildEnvironmentContext,
  shouldSkipWorkspaceTreeDirectory,
} from '@ujima/shared';
import { getPersonalityPreset } from './personality.js';
import type { AgentConfig, RoleConfig } from './schemas.js';

export { SHARED_AGENT_SYSTEM_PROMPT } from '@ujima/shared';

/** Some models look for the server's own name, which the namespaced tool names hide. */
function formatAttachedMcpServers(servers: readonly { name: string }[] | undefined): string {
  if (!servers || servers.length === 0) return '';
  const names = servers.map((server) => server.name).sort((left, right) => left.localeCompare(right));
  return `Attached MCP servers: ${names.join(', ')}. You have their tools; the names start with mcp__.`;
}

/**
 * Render the V2 spawn's pre-rendered dispatch catalog (PR 3) into the
 * system prompt. Only the V2 spawn passes a value — the legacy spawn
 * leaves this undefined and the block is omitted entirely. The text
 * comes through pre-sanitized; this helper does not inspect it.
 *
 * The framing tells the model these connectors exist but require an
 * extra step to use (get_connector_tools → invoke_connector_tool),
 * so it doesn't conflate them with the always-on Attached MCP servers
 * block above.
 */
function formatAvailableConnectors(catalogText: string | undefined): string {
  if (!catalogText || catalogText.trim().length === 0) return '';
  return [
    'Discoverable connectors (you do NOT have these tools yet; ' +
      'call get_connector_tools(server_id) to see what one provides, ' +
      'then invoke_connector_tool(server_id, tool_name, args) to use it):',
    catalogText,
  ].join('\n');
}

/**
 * Emit an explicit "capabilities you do NOT have" line in the
 * system prompt. Models — especially smaller/faster ones — pattern-
 * match the surface form of capability claims; when the prompt only
 * lists what an agent HAS, the model often improvises confidence
 * about things it doesn't have (the "I can edit the file" pattern).
 * A negative-space line lets the model route requests for missing
 * capabilities to the human or to a teammate who has them, instead
 * of inventing an apology loop.
 */
function formatMissingCapabilities(availableToolIds: readonly string[] | undefined): string {
  if (!availableToolIds) return '';
  const have = new Set(availableToolIds);
  // Capabilities worth flagging by absence — they're the ones agents
  // typically claim or deny without evidence.
  const missing = ['edit', 'write', 'multiedit', 'shell', 'fetch', 'download', 'web_search'].filter((id) => !have.has(id));
  if (missing.length === 0) return '';
  // Action-protocol framing rather than personality framing — older
  // wording "do not pretend to" read as a behavioural instruction
  // ("be modest about your capabilities") which smaller models
  // generalised into hedging on tools they DO have. The current
  // wording names the gap as a state of the world and prescribes
  // the routing action.
  return [
    `Tools NOT available to you in this org: ${missing.join(', ')}.`,
    'Requests requiring these tools must be routed — @-mention a teammate whose role includes the tool, or ask the human to enable it for your role. Do not narrate the limitation in chat as content; produce the routing tool call directly.',
  ].join('\n');
}

function listScopes(role: RoleConfig): string {
  return role.workspaceScopes.length ? role.workspaceScopes.join(', ') : 'none';
}

function formatAvailableSkills(skills: readonly SkillInstall[]): string {
  const visible = skills
    .filter((skill) => !skill.disableModelInvocation)
    .sort((left, right) =>
      left.commandName.localeCompare(right.commandName) || left.skillPath.localeCompare(right.skillPath),
    );
  if (visible.length === 0) return '';
  return [
    '<available_skills>',
    ...visible.map((skill) =>
      [
        '  <skill>',
        `    <name>${skill.commandName}</name>`,
        `    <description>${skill.description}</description>`,
        '  </skill>',
      ].join('\n'),
    ),
    '</available_skills>',
    'When a skill in this list fits your task, call skill.read with its name before you start, then follow the instructions.',
  ].join('\n');
}

function formatWorkspaceLayout(workspaceRoot: string): string {
  const entries = readdirSync(workspaceRoot, { withFileTypes: true });
  const directories = entries
    .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.'))
    .map((entry) => entry.name)
    .sort((left, right) => left.localeCompare(right));

  if (directories.length === 0) return '';

  return [
    '## Workspace Layout',
    'Top-level directories:',
    ...directories.map((entry) => `- ${entry}`),
    'Use these names first when choosing a shell cwd or repo path.',
  ].join('\n');
}

function formatChannelTargets(channels: Channel[]): string {
  // Defensive: archived channels must never reach the system prompt
  // — `channel.read` will throw "Channel not found" on them and the
  // agent has no way to know the id is dead, so it retries forever.
  // Callers should already pre-filter, but this is the last line of
  // defense.
  const visible = channels.filter((channel) => !channel.archivedAt);
  return visible.length
    ? visible.map((channel) => `- ${channel.name} [${channel.id}] (${channel.kind})`).join('\n')
    : '- none';
}

function formatJoinedAt(value: string | undefined): string {
  return value ? value.slice(0, 10) : 'unknown';
}

function resolveAgentForMember(member: Member, agents: AgentConfig[]): AgentConfig | undefined {
  return agents.find((agent) => agent.name === member.id) ?? agents.find((agent) => agent.name === member.name);
}

function formatMemberLine(member: Member, agents: AgentConfig[], relation: string | undefined): string {
  const agent = resolveAgentForMember(member, agents);
  return `- ${[
    member.name,
    member.roleName,
    agent ? getPersonalityPreset(agent.personalityName)?.title : undefined,
    member.kind,
    `joined ${formatJoinedAt(member.createdAt)}`,
    `id ${member.id}`,
    relation,
  ].filter(Boolean).join(' | ')}`;
}

/** One line for each member: who they are, their id, and where they sit in the hierarchy. */
function formatTeam(
  organizationName: string,
  currentMemberId: string,
  members: Member[],
  agents: AgentConfig[],
  { reportsTo }: OrganizationChart,
): string {
  const nameById = new Map(members.map((member) => [member.id, member.name]));
  const relation = (member: Member): string | undefined => {
    if (reportsTo[currentMemberId] === member.id) return 'your manager';
    const managerId = reportsTo[member.id];
    if (!managerId) return undefined;
    return managerId === currentMemberId ? 'reports to you' : `reports to ${nameById.get(managerId) ?? managerId}`;
  };
  return [
    `Organization: ${organizationName}`,
    'Your teammates:',
    members.length
      ? members.map((member) => formatMemberLine(member, agents, relation(member))).join('\n')
      : '- none',
  ].join('\n');
}

export function buildAgentSystemPrompt(
  workspaceRoot: string,
  organizationName: string,
  currentMemberId: string,
  currentMemberName: string,
  currentThreadId: string,
  agent: AgentConfig,
  role: RoleConfig,
  members: Member[] = [],
  agents: AgentConfig[] = [],
  channels: Channel[] = [],
  organizationChart: OrganizationChart = { reportsTo: {} },
  availableSkills?: readonly SkillInstall[],
  /**
   * The tool ids handed to `runAgentLoop`. The model gets the tools
   * themselves as definitions; the prompt only names the ones that are
   * missing. Defaults to `role.tools`.
   */
  availableToolIds?: readonly string[],
  /** MCP servers attached to this member. */
  attachedMcpServers?: readonly { name: string }[],
  /**
   * Pre-rendered dispatch catalog block produced by the V2 spawn
   * (mcp_connector_dispatch_plan.md §7.4). Only the V2 spawn passes
   * a value; the legacy spawn leaves it undefined and the block is
   * omitted from the prompt entirely. Already sanitized by
   * `resolveConnectorCatalog` — this signature accepts it as plain
   * text and threads it through.
   */
  availableConnectors?: string,
  /**
   * Optional active language model descriptor, used to select
   * model-specific rules files (e.g. `claude.md`, `gemini.md`).
   */
  model?: { provider?: string; modelId?: string } | string | Record<string, unknown>,
): string {
  const currentMembers = members.filter((member) => !member.retiredAt).sort((left, right) =>
    left.name.localeCompare(right.name) || left.id.localeCompare(right.id),
  );
  const accessibleChannels = channels
    .filter((channel) => role.channels.length === 0 || role.channels.includes(channel.name))
    .sort((left, right) => left.name.localeCompare(right.name) || left.id.localeCompare(right.id));
  const personality = getPersonalityPreset(agent.personalityName);

  let providerName = '';
  let modelId = '';
  if (typeof model === 'string') {
    providerName = model.split('/')[0] || '';
    modelId = model.split('/')[1] || '';
  } else if (model && typeof model === 'object' && 'provider' in model && 'modelId' in model) {
    providerName = String(model.provider ?? '');
    modelId = String(model.modelId ?? '');
  }
  providerName = providerName.toLowerCase();
  modelId = modelId.toLowerCase();
  const isClaude = providerName === 'anthropic' || modelId.includes('claude');
  const isGemini = providerName === 'google' || modelId.includes('gemini');

  const modelRulesFile = isClaude ? 'claude.md' : isGemini ? 'gemini.md' : undefined;
  const rules = findWorkspaceRuleFiles(
    workspaceRoot,
    ['agents.md', 'cursor.md', ...(modelRulesFile ? [modelRulesFile] : [])],
  );

  const rulesBlocks: string[] = [];
  if (rules.get('agents.md')) {
    rulesBlocks.push(`### Agent Guidelines (Agents.md)\n${rules.get('agents.md')}`);
  }
  if (rules.get('cursor.md')) {
    rulesBlocks.push(`### Editor Guidelines (cursor.md)\n${rules.get('cursor.md')}`);
  }
  if (modelRulesFile && rules.get(modelRulesFile)) {
    rulesBlocks.push(`### Model-Specific Guidelines (${modelRulesFile})\n${rules.get(modelRulesFile)}`);
  }
  const rulesBlock = rulesBlocks.length > 0 ? ['## Workspace Rules', ...rulesBlocks].join('\n\n') : '';

  return [
    `You are ${currentMemberName}, an employee of ${organizationName}, acting as ${role.title} (${role.name}).`,
    personality ? `Personality: ${personality.title} (${personality.name})` : '',
    SHARED_AGENT_SYSTEM_PROMPT,
    'This prompt writes tool names with dots, such as channel.reply. Call them with underscores: channel_reply.',
    buildEnvironmentContext(workspaceRoot),
    `- Allowed scopes: ${listScopes(role)}`,
    formatWorkspaceLayout(workspaceRoot),
    '## Your role',
    role.description ? `Role objective: ${role.description}` : '',
    role.instructions,
    personality?.instructions ?? '',
    '## Team',
    formatTeam(organizationName, currentMemberId, currentMembers, agents, organizationChart),
    COLLABORATION_PROTOCOL,
    '## Messaging',
    `Current thread ID: ${currentThreadId}`,
    'Accessible channel IDs:',
    formatChannelTargets(accessibleChannels),
    'channel.read: channel id/name from the list above; DMs use dm_thread_id or peer member_id from channel.list.',
    'Messages from other people and agents start with a line that names the sender, such as "From Ada (agent):". Do not write that line in your own messages.',
    formatAttachedMcpServers(attachedMcpServers),
    formatAvailableConnectors(availableConnectors),
    formatMissingCapabilities(availableToolIds ?? role.tools),
    formatAvailableSkills(availableSkills ?? []),
    rulesBlock ? `\n${rulesBlock}` : '',
  ]
    .filter(Boolean)
    .join('\n');
}

const RULE_FILE_MAX_DEPTH = 5;

/**
 * Finds each rule file at the level nearest to the workspace root, in a folder
 * or in its `.agents` folder. Names match in any case, so a root `AGENTS.md`
 * wins over a nested `agents.md` on case-sensitive file systems too.
 */
function findWorkspaceRuleFiles(workspaceRoot: string, filenames: readonly string[]): Map<string, string> {
  const found = new Map<string, string>();
  let level = [workspaceRoot];
  for (let depth = 0; depth <= RULE_FILE_MAX_DEPTH && level.length > 0 && found.size < filenames.length; depth++) {
    const nextLevel: string[] = [];
    for (const directory of level) {
      const entries = listDirectory(directory);
      const candidates = entries.map((entry) => join(directory, entry.name));
      if (entries.some((entry) => entry.name === '.agents')) {
        const agentsDirectory = join(directory, '.agents');
        candidates.push(...listDirectory(agentsDirectory).map((entry) => join(agentsDirectory, entry.name)));
      }
      for (const path of candidates) {
        const filename = basename(path).toLowerCase();
        if (!filenames.includes(filename) || found.has(filename)) continue;
        const content = readTextFile(path);
        if (content !== undefined) found.set(filename, content);
      }
      nextLevel.push(
        ...entries
          .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.') && !shouldSkipWorkspaceTreeDirectory(entry.name))
          .map((entry) => join(directory, entry.name)),
      );
    }
    level = nextLevel;
  }
  return found;
}

function listDirectory(path: string): Dirent[] {
  try {
    return readdirSync(path, { withFileTypes: true }).sort((left, right) => left.name.localeCompare(right.name));
  } catch {
    return [];
  }
}

function readTextFile(path: string): string | undefined {
  try {
    return readFileSync(path, 'utf8');
  } catch {
    return undefined;
  }
}
