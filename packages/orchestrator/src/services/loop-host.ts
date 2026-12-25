import type { LoopModel } from '@ujima/agent-core';
import { configureClaudeCodeTools, isTransientProviderError } from '@ujima/llm';
import type { LanguageModel, ToolSet } from 'ai';

/**
 * Agent-loop machinery behind `runAgentWithRetry` (agent-loop.ts): the
 * Claude-code tool-executor adapter, the temperature-support decision, and
 * which failures are worth a retry. Permissions, audit, events and interrupts
 * stay in the caller.
 */

/**
 * Single copy of the tool adapter. Wraps the model with a Claude-code-style
 * tool executor that falls back to a `Tool not found` error when the model
 * invokes a tool that isn't in `tools`.
 */
function wrapToolFallback(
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
function supportsTemperature(model: LanguageModel): boolean {
  const meta = model as { provider?: string; modelId?: string };
  return !(meta.provider === 'openai.responses' && /^gpt-5(?:\.|$|-)/.test(meta.modelId ?? ''));
}

/** A model with the settings the loop needs to run it. */
export function toLoopModel(
  model: LanguageModel,
  config: { tools: ToolSet; temperature?: number; abortSignal?: AbortSignal },
): LoopModel {
  return {
    model: wrapToolFallback(model, config.tools, config.abortSignal),
    temperature: supportsTemperature(model) ? config.temperature : undefined,
    // Claude Code runs its tools inside the stream, so asking again would repeat them.
    isTransientError:
      (model as { provider?: string }).provider === 'anthropic.claude-code' ? undefined : isTransientProviderError,
  };
}
