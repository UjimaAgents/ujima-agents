import { runAgentLoop, type ContextLengthExceededError } from '@ujima/agent-core';
import { configureClaudeCodeTools, isTransientProviderError } from '@ujima/llm';
import type { LanguageModel, ModelMessage, ToolSet } from 'ai';

/**
 * Consolidated agent-loop host. Task mode (`runAiSdkLoop` in ai-sdk-loop.ts)
 * and spirit mode (`runAgentWithRetry` in the orchestrator) both delegate the
 * shared machinery here: the Claude-code tool-executor adapter, the
 * temperature-support decision, and the context-length retry/compaction
 * policy. Mode-specific concerns (permissions, audit, events, interrupts)
 * stay in each mode's entry point.
 */

/**
 * Single copy of the tool adapter. Wraps the model with a Claude-code-style
 * tool executor that falls back to a `Tool not found` error when the model
 * invokes a tool that isn't in `tools`.
 */
export function wrapToolFallback(
  model: LanguageModel,
  tools: ToolSet,
  abortSignal?: AbortSignal,
): LanguageModel {
  return configureClaudeCodeTools(model, async (toolName, args, toolCallId) => {
    const definition = tools[toolName] as {
      execute?: (input: Record<string, unknown>, context: Record<string, unknown>) => Promise<unknown>;
    } | undefined;
    if (!definition?.execute) return { error: `Tool not found: ${toolName}` };
    return definition.execute(args, {
      toolCallId,
      abortSignal,
      messages: [],
    });
  });
}

/**
 * Single decision about temperature support. OpenAI's `openai.responses`
 * transport rejects a `temperature` parameter for gpt-5 models, so it is
 * omitted for those; everything else takes the caller's temperature.
 */
export function supportsTemperature(model: LanguageModel): boolean {
  const meta = model as { provider?: string; modelId?: string };
  return !(meta.provider === 'openai.responses' && /^gpt-5(?:\.|$|-)/.test(meta.modelId ?? ''));
}

export interface LoopRetryHooks {
  /**
   * Called when the loop exits with a context-length error. Return the
   * reduced message set to retry with, or null to surface the error.
   */
  onContextLengthExceeded?: (error: ContextLengthExceededError) => Promise<ModelMessage[] | null>;
}

/**
 * Single retry/compaction policy. The loop itself goes on from the last
 * finished step; this decides which failures are worth it.
 */
export async function runAgentLoopWithRetry(
  buildArgs: () => Parameters<typeof runAgentLoop>[0],
  hooks: LoopRetryHooks = {},
): Promise<Awaited<ReturnType<typeof runAgentLoop>>> {
  const args = buildArgs();
  // Claude Code runs its tools inside the stream, so asking again would repeat them.
  const runsOwnTools = (args.model as { provider?: string }).provider === 'anthropic.claude-code';
  return runAgentLoop({
    ...args,
    ...hooks,
    isTransientError: runsOwnTools ? undefined : isTransientProviderError,
  });
}
