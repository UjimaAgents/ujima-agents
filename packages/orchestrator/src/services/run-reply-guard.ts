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
 * thread via a visible reply/post/handoff or a reaction. `channel.dm`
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
 *   3. message.react — a reaction only, so it never overrides a
 *      real publish.
 */
const TERMINATOR_PRECEDENCE: readonly string[] = [
  'message',
  'channel.reply',
  'channel.post',
  'channel.handoff',
  'message.react',
  // Removed tools. Stored runs name them.
  'channel.close',
  'channel.ack',
  'channel.pass',
];

// Persisted steps may use either the canonical id or its model-facing spelling.
export const TERMINATING_TOOL_IDS = [...new Set(
  TERMINATOR_PRECEDENCE.flatMap((name) => [name, name.replaceAll('.', '_')]),
)];

/** These end a turn without a message from the agent. */
export const SILENT_TERMINATING_TOOLS: ReadonlySet<string> = new Set([
  'message.react',
  'channel.close',
  'channel.ack',
  'channel.pass',
]);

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
