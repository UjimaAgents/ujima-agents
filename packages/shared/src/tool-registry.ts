/**
 * Single source of truth for every tool in the system.
 *
 * ADDING A TOOL:    add one entry below. All derived lists update automatically.
 * REMOVING A TOOL:  flip its `status` to `'removed'`. The migration/runtime
 *                   filtering pick it up mechanically — zero file hunting.
 * RENAMING A TOOL:  add the new entry as `'active'`, flip the old entry to
 *                   `'deprecated'` with `alias` pointing to the new id.
 *
 * Never edit the derived exports — they are pure computations over TOOL_REGISTRY.
 */
// ---------------------------------------------------------------------------

import { z } from 'zod';

export interface ToolEntry {
  /** Canonical tool id as used in ORCHESTRATOR_TOOLS and role.tools arrays. */
  id: string;
  /** `active` = usable. `deprecated` = aliased to another tool. `removed` = stripped. */
  status: 'active' | 'deprecated' | 'removed';
  /** When status is `deprecated`, the replacement tool id. */
  alias?: string;
  /** Included in ALWAYS_AVAILABLE_AGENT_TOOLS (baseline palette). */
  alwaysAvailable?: boolean;
  /** Available to explorer delegates (read-only sub-agents). */
  explorerDelegate?: boolean;
  /** Blocked for worker delegates (sub-agents can't post/handoff). */
  workerBlocked?: boolean;
}

// ── Registry ──────────────────────────────────────────────────────

export const TOOL_REGISTRY: Record<string, ToolEntry> = {
  // ── Procedure ─────────────────────────────────────────────
  procedure: {
    id: 'procedure',
    status: 'active',
    alwaysAvailable: true,
    explorerDelegate: true,
  },
  'self.procedure.add':   { id: 'self.procedure.add',   status: 'deprecated', alias: 'procedure' },
  'self.procedure.remove':{ id: 'self.procedure.remove',status: 'deprecated', alias: 'procedure' },
  'self.procedure.list':  { id: 'self.procedure.list',  status: 'deprecated', alias: 'procedure' },
  'self.procedure.view':  { id: 'self.procedure.view',  status: 'deprecated', alias: 'procedure' },
  'procedure.list':       { id: 'procedure.list',       status: 'deprecated', alias: 'procedure' },
  'procedure.view':       { id: 'procedure.view',       status: 'deprecated', alias: 'procedure' },

  // ── Channel ───────────────────────────────────────────────
  'message.react': {
    id: 'message.react', status: 'active', alwaysAvailable: true, workerBlocked: true,
  },
  'channel.close': { id: 'channel.close', status: 'removed' },
  'channel.pass': { id: 'channel.pass', status: 'removed' },
  'channel.ack': { id: 'channel.ack', status: 'removed' },
  'channel.reply': {
    id: 'channel.reply', status: 'active', alwaysAvailable: true, workerBlocked: true,
  },
  'channel.post': { id: 'channel.post', status: 'removed' },
  'channel.dm': { id: 'channel.dm', status: 'removed' },
  'channel.recall': {
    id: 'channel.recall', status: 'active', alwaysAvailable: true, explorerDelegate: true,
  },
  'channel.read': {
    id: 'channel.read', status: 'active', alwaysAvailable: true, explorerDelegate: true,
  },
  'channel.list': {
    id: 'channel.list', status: 'active', alwaysAvailable: true, explorerDelegate: true,
  },
  'channel.handoff': { id: 'channel.handoff', status: 'removed' },
  'channel.set_member_mode': {
    id: 'channel.set_member_mode', status: 'active', alwaysAvailable: true,
  },

  // ── Workspace — read ──────────────────────────────────────
  view: { id: 'view', status: 'active', alwaysAvailable: true, explorerDelegate: true },
  ls:   { id: 'ls',   status: 'active', alwaysAvailable: true, explorerDelegate: true },
  glob: { id: 'glob', status: 'active', alwaysAvailable: true, explorerDelegate: true },
  grep: { id: 'grep', status: 'active', alwaysAvailable: true, explorerDelegate: true },

  // ── Workspace — write ─────────────────────────────────────
  write:     { id: 'write',     status: 'active', alwaysAvailable: true },
  edit:      { id: 'edit',      status: 'active', alwaysAvailable: true },
  multiedit: { id: 'multiedit', status: 'active', alwaysAvailable: true },
  shell:     { id: 'shell',     status: 'active', alwaysAvailable: true },
  download:  { id: 'download',  status: 'active', alwaysAvailable: true },
  computer:  { id: 'computer',  status: 'active', alwaysAvailable: true },

  // ── Web / fetch ───────────────────────────────────────────
  fetch:      { id: 'fetch',      status: 'active', alwaysAvailable: true, explorerDelegate: true },
  web_search: { id: 'web_search', status: 'active', alwaysAvailable: true, explorerDelegate: true },

  // ── Goals / questions ─────────────────────────────────────
  'goal.mode':        { id: 'goal.mode',        status: 'active', alwaysAvailable: true },
  'goal.start':       { id: 'goal.start',       status: 'active', alwaysAvailable: true },
  'goal.task.update': { id: 'goal.task.update', status: 'active', alwaysAvailable: true },
  'question.ask':    { id: 'question.ask',    status: 'active', alwaysAvailable: true },

  // ── Memory ────────────────────────────────────────────────
  'memory.write':  { id: 'memory.write',  status: 'active', alwaysAvailable: true },
  'memory.recall': { id: 'memory.recall', status: 'active', alwaysAvailable: true, explorerDelegate: true },
  'memory.forget': { id: 'memory.forget', status: 'active', alwaysAvailable: true },
  'memory.save':   { id: 'memory.save',   status: 'deprecated', alias: 'memory.write' },

  // ── Scheduling / delegation ───────────────────────────────
  schedule:         { id: 'schedule',         status: 'active', alwaysAvailable: true },
  'agent.delegate': { id: 'agent.delegate',   status: 'active', alwaysAvailable: true, workerBlocked: true },
  'agent.manage':   { id: 'agent.manage',     status: 'active', alwaysAvailable: true },

  // ── Skills ────────────────────────────────────────────────
  'skill.read': { id: 'skill.read', status: 'active', alwaysAvailable: true },

  // ── Workflows (SOP engine) ────────────────────────────────
  'workflow.run':        { id: 'workflow.run',        status: 'active', alwaysAvailable: true },
  'workflow.list':       { id: 'workflow.list',       status: 'active', alwaysAvailable: true },
  'workflow.view':       { id: 'workflow.view',       status: 'active', alwaysAvailable: true },
  'workflow.advance':    { id: 'workflow.advance',    status: 'active', alwaysAvailable: true },
  'workflow.transition': { id: 'workflow.transition', status: 'active', alwaysAvailable: true },

  // ── MCP ───────────────────────────────────────────────────
  mcp: { id: 'mcp', status: 'active', alwaysAvailable: true },

  // ── Removed ───────────────────────────────────────────────
  message:    { id: 'message',    status: 'removed' },
  'self.note':{ id: 'self.note',  status: 'removed' },
  filesystem: { id: 'filesystem', status: 'removed' },
  job_output: { id: 'job_output', status: 'removed' },
  job_kill:   { id: 'job_kill',   status: 'removed' },
} as const;

// ── Derived exports — compute, never edit ─────────────────────────

const R: Record<string, ToolEntry> = TOOL_REGISTRY;

export const DEPRECATED_TOOL_ALIASES: Record<string, string> = Object.freeze(
  Object.fromEntries(
    Object.entries(R)
      .filter(
        (entry): entry is [string, ToolEntry & { status: 'deprecated'; alias: string }] =>
          entry[1].status === 'deprecated' && !!entry[1].alias,
      )
      .map(([id, entry]) => [id, entry.alias]),
  ),
) as Record<string, string>;

export const REMOVED_TOOL_IDS: ReadonlySet<string> = new Set(
  Object.values(R)
    .filter((entry) => entry.status === 'removed')
    .map((entry) => entry.id),
);

export const ALWAYS_AVAILABLE_AGENT_TOOLS: readonly string[] = Object.freeze(
  Object.values(R)
    .filter((entry) => entry.alwaysAvailable)
    .map((entry) => entry.id),
);

export const EXPLORER_DELEGATE_TOOL_IDS: ReadonlySet<string> = new Set(
  Object.values(R)
    .filter((entry) => entry.explorerDelegate)
    .map((entry) => entry.id),
);

export const WORKER_BLOCKED_TOOL_IDS: ReadonlySet<string> = new Set(
  Object.values(R)
    .filter((entry) => entry.workerBlocked)
    .map((entry) => entry.id),
);

export function filterDeprecatedToolIds(toolIds: readonly string[]): string[] {
  const normalized = toolIds.map((toolId) => {
    if (REMOVED_TOOL_IDS.has(toolId)) return null;
    return (DEPRECATED_TOOL_ALIASES as Record<string, string>)[toolId] ?? toolId;
  });
  return [...new Set(normalized.filter((toolId): toolId is string => toolId !== null))];
}

/** Without these an agent cannot answer, end its turn or ask a person. */
const NEVER_WITHHELD_TOOL_IDS = ['channel.reply', 'message.react', 'question.ask'];

/**
 * The `withheldTools` of a role: tools that its agents do not get. A name that
 * would have no effect is an error, so that a typing mistake does not go unseen.
 */
export const WithheldToolsSchema = z
  .array(
    z.string().superRefine((name, ctx) => {
      const [toolId] = filterDeprecatedToolIds([name]);
      if (toolId && NEVER_WITHHELD_TOOL_IDS.includes(toolId)) {
        ctx.addIssue({ code: 'custom', message: `"${name}" cannot be withheld: every agent needs it.` });
      } else if (!toolId || !ALWAYS_AVAILABLE_AGENT_TOOLS.includes(toolId)) {
        // To remove a tool from the registry, also migrate stored roles that withhold it.
        const names = ALWAYS_AVAILABLE_AGENT_TOOLS.filter((id) => !NEVER_WITHHELD_TOOL_IDS.includes(id));
        ctx.addIssue({ code: 'custom', message: `"${name}" is not a tool to withhold. Use: ${names.join(', ')}.` });
      }
    }),
  )
  .transform(filterDeprecatedToolIds);

/** The tools of an agent: the built-in ones and those of its role, without those the role withholds. */
export function listEffectiveAgentToolIds(
  role: { tools: readonly string[]; withheldTools?: readonly string[] },
  additionalToolIds: readonly string[] = [],
): string[] {
  return filterDeprecatedToolIds([...ALWAYS_AVAILABLE_AGENT_TOOLS, ...role.tools, ...additionalToolIds]).filter(
    (toolId) => !role.withheldTools?.includes(toolId),
  );
}

export function listCustomRoleToolIds(roleTools: readonly string[] = []): string[] {
  const baseline = new Set(ALWAYS_AVAILABLE_AGENT_TOOLS);
  return filterDeprecatedToolIds(roleTools).filter((toolId) => !baseline.has(toolId));
}
