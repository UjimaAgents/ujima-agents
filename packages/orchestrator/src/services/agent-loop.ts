import type { LanguageModel, ModelMessage, ToolSet } from 'ai';
import {
  runAgentLoop,
  type AgentLoopChunk,
  type AgentLoopStep,
  type ContextLengthExceededError,
  type HumanPause,
} from '@ujima/agent-core';
import type { McpServerSummary } from './spirit-mcp-helpers.js';
import { recentPreviews } from '../utils/pictures.js';
import { toLoopModel } from './loop-host.js';

export {
  RUN_TERMINATING_TOOL_NAMES,
  ContextLengthExceededError,
  ToolApprovalRequiredError,
  ToolInputRequiredError,
  ModelNotFoundError,
  SchemaTooLargeError,
  approvalWaitFromSteps,
  humanPauseFromSteps,
  inputWaitFromSteps,
  normalizeToDottedToolName,
  runAgentLoop,
  stepHasFinalText,
  stepPausesRun,
  stepTerminatesRun,
} from '@ujima/agent-core';
export type {
  AgentLoopChunk,
  AgentLoopResult,
  AgentLoopStep,
  HumanPause,
} from '@ujima/agent-core';

export interface RunAgentExecutionConfig {
  model: LanguageModel;
  system: string;
  messages: ModelMessage[];
  tools: ToolSet;
  attachedMcpServers: readonly McpServerSummary[];
  stopWhen: Parameters<typeof runAgentLoop>[0]['stopWhen'];
  maxOutputTokens?: number;
  temperature?: number;
  providerOptions?: Parameters<typeof runAgentLoop>[0]['providerOptions'];
  toolChoice?: Parameters<typeof runAgentLoop>[0]['toolChoice'];
  abortSignal?: AbortSignal;
  onChunk?: (chunk: AgentLoopChunk) => PromiseLike<void> | void;
  onStepFinish?: (step: AgentLoopStep, steps: AgentLoopStep[]) => PromiseLike<void> | void;
  loadInterruptMessages?: () => Promise<ModelMessage[]> | ModelMessage[];
  detectExternalPause?: () => HumanPause | null;
  logLabel: string;
  memberLabel: string;
}

export interface RunAgentRetryHooks {
  onContextLengthExceeded?: (error: ContextLengthExceededError) => Promise<ModelMessage[] | null>;
  /** Returns the model that takes over a step that failed before it produced anything. */
  onFailedStep?: (error: unknown) => Promise<LanguageModel | null>;
}

/** Runs the loop with what each model needs: see `toLoopModel`. */
export function runAgentWithRetry(
  config: RunAgentExecutionConfig,
  hooks: RunAgentRetryHooks = {},
): ReturnType<typeof runAgentLoop> {
  return runAgentLoop({
    ...config,
    compactTransient: recentPreviews,
    ...toLoopModel(config.model, config.temperature),
    onContextLengthExceeded: hooks.onContextLengthExceeded,
    onFailedStep: async (error) => {
      const model = await hooks.onFailedStep?.(error);
      return model ? toLoopModel(model, config.temperature) : null;
    },
  });
}
