import { succeededToolNames, toolNameOf, toolOutputFailed, type AgentLoopStep } from '@ujima/agent-core';

export { RUN_TERMINATING_TOOL_NAMES, normalizeToDottedToolName } from '@ujima/agent-core';

export function isDelegateMessage(message: { metadata?: unknown } | null | undefined): boolean {
  return !!(message?.metadata as { delegate?: unknown } | undefined)?.delegate;
}

/** Collect the names of the tools that ran in this result, without the calls that failed. */
export function collectFiredToolNames(result: unknown): Set<string> {
  if (!result || typeof result !== 'object') return new Set();
  const root = result as AgentLoopStep & { steps?: unknown };
  const steps = Array.isArray(root.steps) ? (root.steps as AgentLoopStep[]) : [];
  return new Set([root, ...steps].flatMap((step) => [...succeededToolNames(step)]));
}

/**
 * Returns true when the generateText result already closed the current
 * thread via a visible reply/post/handoff or a silent pass/ack. `channel.dm`
 * is intentionally excluded: it delivers to another DM thread and the agent
 * should keep going so it can close the loop where it was asked.
 */
export function runUsedThreadPublishingTool(result: unknown): boolean {
  return findTerminatingTool(result) !== null;
}

/**
 * Deterministic precedence for terminating tools. When a model
 * fires multiple terminating tools in the same step (which can
 * happen under `toolChoice: 'required'` plus multi-call models),
 * the first-iteration Set order is implementation-defined. We
 * pin precedence so the run-loop always sees the same terminator
 * for the same combination:
 *
 *   1. posting tools (message, channel.post/reply) — these
 *      already published a visible reply, that's the truth on
 *      the current thread.
 *   2. channel.handoff — also publishes a visible message
 *      (with the [HANDOFF]/[DONE] marker).
 *   3. channel.pass — explicit silence, lowest precedence so it
 *      never overrides a real publish.
 *
 * Without this, a sycophantic `channel.reply` + `channel.pass` in
 * the same step would non-deterministically pick either branch in
 * run.ts.
 */
const TERMINATOR_PRECEDENCE: readonly string[] = [
  'message',
  'channel.reply',
  'channel.close',
  'channel.post',
  'channel.handoff',
  // `channel.ack` and `channel.pass` are both silent terminators (no
  // channel message published). Precedence places real publishes
  // first; ack > pass because ack is the explicit "I saw it, nothing
  // to add" affordance for mandatory-reply turns, while pass is the
  // structured "I have a justification to stay silent" decision.
  'channel.ack',
  'channel.pass',
];

function pickTerminatingTool(names: Set<string>): string | null {
  for (const candidate of TERMINATOR_PRECEDENCE) {
    if (names.has(candidate)) {
      return candidate;
    }
  }
  return null;
}

/**
 * Return the highest-precedence terminating tool that fired in
 * this run, or null if none fired.
 */
export function findTerminatingTool(result: unknown): string | null {
  return pickTerminatingTool(collectFiredToolNames(result));
}

/**
 * Return a terminating tool from persisted run steps.
 *
 * This is a safety net for provider / SDK result-shape changes:
 * the tool service records the canonical tool id after execution,
 * so a successful `channel.reply` row is authoritative even when
 * `streamText` does not echo `toolName` in the final step object.
 */
export function findTerminatingToolFromRunSteps(steps: unknown): string | null {
  if (!Array.isArray(steps)) return null;
  const names = new Set<string>();
  for (const step of steps as { status?: unknown; toolId?: unknown; output?: unknown }[]) {
    if ((step.status !== undefined && step.status !== 'ok') || toolOutputFailed(step.output)) continue;
    const name = toolNameOf(step);
    if (name) names.add(name);
  }
  return pickTerminatingTool(names);
}

/**
 * Did the run produce a `channel.pass` toolcall? The run-loop uses
 * this to detect "sycophantic pass" (pass + non-empty assistant text)
 * and to enforce the mandatory-reply contract: a `@mention`ed run
 * that ends with `channel.pass` is policy-rejected one level up, so
 * this should only fire for `wakeReason !== 'mention'` runs.
 */
export function runUsedChannelPass(result: unknown): boolean {
  return collectFiredToolNames(result).has('channel.pass');
}

const SILENT_TERMINATING_TOOLS = new Set(['channel.close', 'channel.pass', 'channel.ack']);

/**
 * Steps containing silent terminators (`channel.pass`, `channel.ack`)
 * must not publish assistant text — the tool is the stand-down signal.
 */
export function stepContainsSilentTerminator(step: unknown): boolean {
  return [...collectFiredToolNames(step)].some((name) => SILENT_TERMINATING_TOOLS.has(name));
}
