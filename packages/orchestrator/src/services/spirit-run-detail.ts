import type { RunState, Spirit, WakeReason } from '@ujima/shared';
import { goalModeSystemPromptSuffix } from './goal-mode-prompt.js';
import { scheduleToolSystemPromptSuffix } from './schedule-prompt.js';
import { heartbeatSystemPromptSuffix } from './heartbeat-prompt.js';

export function runWakeReason(run: Pick<RunState, 'wakeReason'>): WakeReason | null {
  return run.wakeReason == null ? null : (run.wakeReason as WakeReason);
}

export function composeSystemPromptSuffix(input: {
  extraSuffix?: string;
  messageContent?: string | null;
  goalMode?: boolean;
  scheduleMode?: boolean;
  heartbeatMode?: boolean;
  selfImprovementMode?: boolean;
}): string | undefined {
  const segments = [
    input.extraSuffix,
    goalModeSystemPromptSuffix({
      goalMode: input.goalMode,
      messageContent: input.messageContent,
    }),
    scheduleToolSystemPromptSuffix({
      messageContent: input.messageContent,
      scheduleMode: input.scheduleMode,
    }),
    heartbeatSystemPromptSuffix({
      messageContent: input.messageContent,
      heartbeatMode: input.heartbeatMode,
      selfImprovementMode: input.selfImprovementMode,
    }),
  ].filter((segment): segment is string => Boolean(segment));
  return segments.length > 0 ? segments.join('\n\n') : undefined;
}

export const TERMINAL_TASK_SESSION_STATUSES = new Set(['completed', 'failed', 'cancelled']);

export function deriveTaskSessionOutcome(
  workers: readonly Spirit[],
): 'completed' | 'failed' | 'cancelled' {
  if (workers.some((spirit) => spirit.status === 'failed')) {
    return 'failed';
  }
  if (workers.every((spirit) => spirit.status === 'completed')) {
    return 'completed';
  }
  return 'cancelled';
}

export function isToolCardError(result: unknown): boolean {
  if (!result || typeof result !== 'object') return false;
  const value = result as { error?: unknown; status?: unknown; isError?: unknown };
  return value.isError === true || typeof value.error === 'string' || value.status === 'blocked';
}
