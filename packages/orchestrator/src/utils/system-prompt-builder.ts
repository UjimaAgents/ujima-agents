import type { ModelMessage } from 'ai';
import { normalizeToDottedToolName } from '@ujima/agent-core';
import { buildEnvironmentTimestamp, buildEnvironmentTimezone, type WakeReason } from '@ujima/shared';
import { ANTI_MIRROR_SCAFFOLD_LINE } from './wake-reply-policy.js';
import { loadProceduresForSystemPrompt as loadProceduresIndex } from '../tools/self-procedure.js';
import { aggregateProcedures, type AggregatorOutput } from './procedures.js';

/**
 * The system prompt is a cached prefix: every byte that changes between two
 * wakes of the same agent and thread makes the provider read all of it again.
 * So it holds only what is stable for (agent, thread). What changes with the
 * wake, such as the time, goes into `buildWakeContextMessages`, which the
 * prompt places after the history.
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

export interface CacheableSystemInput {
  /** Output of `buildAgentSystemPrompt` — stable per (agent, thread). */
  baseSystem: string;
  /** Enforced org procedures rendered before lower-priority prompt sections. */
  lawText?: string;
  /** One-line workspace, channel, and agent procedure index. */
  proceduresText?: string;
  /**
   * How to end the turn, from `resolveWakeReplyPolicy().scaffoldBlock`.
   * It depends on the kind of thread and does not change per wake.
   */
  baseScaffold?: string;
  /**
   * Resolved tool palette for this wake — used to gate memory /
   * procedure guidance blocks. Accepts tool ids or the model-facing
   * names. Pass an empty array (or omit) to skip all guidance.
   */
  availableToolIds?: readonly string[];
}

export function buildCacheableSystem(input: CacheableSystemInput): string {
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
  if (input.baseScaffold) sections.push(input.baseScaffold);
  return sections.join('\n\n');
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
 * bodies. The agent calls `procedure` with operation "view" on demand.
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
