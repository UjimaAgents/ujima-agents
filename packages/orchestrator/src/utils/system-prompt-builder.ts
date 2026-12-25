import { createHash } from 'node:crypto';
import type { ModelMessage } from 'ai';
import { normalizeToDottedToolName } from '@ujima/agent-core';
import { buildEnvironmentTimestamp, buildEnvironmentTimezone, type WakeReason } from '@ujima/shared';
import { ANTI_MIRROR_SCAFFOLD_LINE, BASE_WAKE_SCAFFOLD_LINES } from './wake-reply-policy.js';
import { loadProceduresForSystemPrompt as loadProceduresIndex } from '../tools/self-procedure.js';
import { aggregateProcedures, type AggregatorOutput } from './procedures.js';

/**
 * Bet 1 — cache-stable system prompt.
 *
 * Today's wake-run path bakes per-wake mutations (anti-mirror line
 * for gemini-flash) into the
 * `system` string before handing it to the AI-SDK. Every wake of
 * the same agent+thread therefore busts Anthropic's prefix cache,
 * even though 80%+ of the prompt is identical.
 *
 * The structural fix:
 *
 *   - `system: string` carries only Zone 1 (truly invariant per
 *     agent+thread): role identity, collaboration protocol, base
 *     scaffold, the agent's own procedural memory.
 *   - Per-wake variations live
 *     in a SEPARATE block appended to the messages array AFTER the
 *     cache breakpoint. They mutate freely without invalidating the
 *     cached prefix.
 *
 * Procedures.md (Bet 7) loads into Zone 1 because it is per-agent
 * stable: an agent's own playbook changes only when the agent
 * explicitly calls `procedure add/remove`. The cache busts on
 * those (rare) writes — every other wake is a cache hit.
 *
 * `cacheHashFor(system)` returns a deterministic SHA-256 so the CI
 * lint at packages/orchestrator/test/cache-stability.test.ts can
 * assert that two simulated wakes on the same (member, channel,
 * wakeReason) produce byte-identical system prompts.
 */

/** When and what to save. Loaded only when the agent has `memory.write`. */
export const MEMORY_GUIDANCE: readonly string[] = Object.freeze([
  '## Memory',
  '- Memory is shared by all your runs, in every channel and DM. Call memory.recall when you start a new task, and before you ask something the team may already have told you.',
  '- Call memory.write for facts that will still be true next week: preferences, owners, conventions, decisions. Example: "Deploy region is us-west-2".',
  '- Save the fact, not an order to yourself: "User prefers short replies", not "Always be short".',
  '- Do not save status, dates, PR numbers or commit ids. Those belong in messages.',
  '- One key holds one value. Reuse the key to replace it. Set expires_in_days on facts that go out of date.',
]);

/** When to save a "when X, do Y" rule. Loaded only when the agent has `procedure`. */
export const PROCEDURES_GUIDANCE: readonly string[] = Object.freeze([
  '## Procedures',
  '- A procedure is your own playbook. Use procedure with operation "add" when you find a non-obvious pattern that worked. Phrase it as "When X, do Y".',
  '- Do not add rules the system already enforces, user style preferences, or team process docs.',
  '- Use operation "remove" when a procedure is no longer true.',
]);

/**
 * Re-exported from `wake-reply-policy.ts` (the canonical owner of
 * scaffold prose). The cache-stability test imports this name; the
 * underlying lines are now sourced from `SCAFFOLD_RULES` so a single
 * rule edit lands in every consumer (base + channel + DM).
 */
export const BASE_WAKE_SCAFFOLD: readonly string[] = BASE_WAKE_SCAFFOLD_LINES;

export interface CacheableSystemInput {
  /** Output of `buildAgentSystemPrompt` — stable per (agent, thread). */
  baseSystem: string;
  /** Enforced org procedures rendered before lower-priority prompt sections. */
  lawText?: string;
  /** One-line workspace, channel, and agent procedure index. */
  proceduresText?: string;
  /**
   * Per-thread base scaffold (DM vs channel) from
   * `resolveWakeReplyPolicy().scaffoldBlock`. Stable for the
   * lifetime of a thread — DM threads get the DM scaffold, channel
   * threads get the channel scaffold; neither flips per wake. When
   * omitted, falls back to the joined `BASE_WAKE_SCAFFOLD` for
   * backwards-compatibility with non-policy-driven callers (tests
   * and any legacy code path).
   */
  baseScaffold?: string;
  /**
   * Resolved tool palette for this wake — used to gate memory /
   * procedure guidance blocks. Accepts tool ids or the model-facing
   * names. Pass an empty array (or omit) to skip all guidance.
   */
  availableToolIds?: readonly string[];
}

export interface CacheableSystemOutput {
  /** Final `system` string for the AI-SDK. Zone 1 + procedures + base scaffold. */
  system: string;
  /** SHA-256 of the cacheable prefix, for the CI stability test. */
  hash: string;
}

export function buildCacheableSystem(input: CacheableSystemInput): CacheableSystemOutput {
  const sections: string[] = [input.baseSystem];
  if (input.lawText) sections.push(input.lawText);
  // Bet 1b — memory/procedure write-policy guidance, gated on
  // tool availability so prompts without memory tools stay clean.
  // The palette holds model-facing names (`memory_write`), not tool ids.
  const toolIds = new Set((input.availableToolIds ?? []).map(normalizeToDottedToolName));
  if (toolIds.has('memory.write')) sections.push(MEMORY_GUIDANCE.join('\n'));
  if (toolIds.has('procedure')) sections.push(PROCEDURES_GUIDANCE.join('\n'));
  if (input.proceduresText) {
    sections.push(input.proceduresText);
  }
  sections.push(input.baseScaffold ?? BASE_WAKE_SCAFFOLD.join('\n'));
  const system = sections.filter(Boolean).join('\n\n');
  const hash = createHash('sha256').update(system).digest('hex');
  return { system, hash };
}

export interface WakeContextInput {
  wakeReason: WakeReason | null;
  /** Resolved AI-SDK model id — used to gate the anti-mirror line. */
  modelIdString: string;
  /** When present, prefer JSON-shape thinking for fragile models. */
  isMirrorFragile: boolean;
}

/**
 * Build the ephemeral per-wake context message (current date/time).
 * This is the ONLY part of the wake context that changes between
 * consecutive wakes. It is emitted as a `user`-role message at the
 * tail of the stable transcript prefix, so the rest of the prompt
 * stays cached.
 *
 * Returns an empty array when no per-wake content applies — caller
 * appends as-is to its messages array.
 */
export function buildWakeContextMessages(input: WakeContextInput): ModelMessage[] {
  const lines = [buildEnvironmentTimestamp(), buildEnvironmentTimezone()];
  if (input.isMirrorFragile) lines.push(ANTI_MIRROR_SCAFFOLD_LINE);
  return [
    {
      role: 'user',
      content: `<wake-context>\n${lines.join('\n')}\n</wake-context>`,
    },
  ];
}

/**
 * Best-effort read of the agent's procedural memory index. Returns
 * undefined when no procedures exist; never throws on read errors
 * (we degrade to "no procedures" rather than block a wake).
 *
 * Bet 2 (Hermes-inspired): the system prompt loads only
 * `name: description` lines for each procedure, NOT the full
 * bodies. The agent calls `procedure view(name)` on demand.
 * This keeps the cache-stable prefix lean even when the agent
 * accumulates many playbooks.
 */
export async function loadProceduresForSystemPrompt(
  workspaceRoot: string,
  memberId: string,
): Promise<string | undefined> {
  try {
    return await loadProceduresIndex(workspaceRoot, memberId);
  } catch {
    return undefined;
  }
}

/**
 * Hash arbitrary text for the CI stability lint. Exported so tests
 * can hash blocks of the prompt individually (system, scaffold,
 * thread-state) and pinpoint exactly which zone broke when a
 * regression fires.
 */
export function hashPromptZone(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

export async function loadCultureForSystemPrompt(input: {
  workspaceRoot: string;
  organizationId: string;
  memberId: string;
  channelId?: string;
}): Promise<AggregatorOutput> {
  try {
    return await aggregateProcedures(input);
  } catch {
    return { applied: [] };
  }
}
