import type { LoopModel } from '@ujima/agent-core';
import { isTransientProviderError } from '@ujima/llm';
import type { LanguageModel } from 'ai';

/**
 * What a model needs around it in the agent loop: whether it takes a temperature, and which failures
 * are worth a retry. Permissions, audit, events and interrupts stay in the caller.
 */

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
export function toLoopModel(model: LanguageModel, temperature?: number): LoopModel {
  return {
    model,
    temperature: supportsTemperature(model) ? temperature : undefined,
    // Claude Code repeats failed requests by itself.
    isTransientError:
      (model as { provider?: string }).provider === 'anthropic.claude-code' ? undefined : isTransientProviderError,
    // Claude Code keeps its program open between the steps.
    close: () => (model as { close?: () => void }).close?.(),
  };
}
