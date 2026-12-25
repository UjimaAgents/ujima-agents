// Agent Core: active model loop plus shared loop helpers.

export {
  RUN_TERMINATING_TOOL_NAMES,
  ContextLengthExceededError,
  classifyModelError,
  isContextLengthExceededError,
  ToolApprovalRequiredError,
  ToolInputRequiredError,
  ModelNotFoundError,
  SchemaTooLargeError,
  approvalWaitFromSteps,
  findToolApprovalRequiredError,
  findToolInputRequiredError,
  humanPauseFromSteps,
  inputWaitFromSteps,
  normalizeToDottedToolName,
  normalizeStepTokenUsage,
  normalizeTokenUsage,
  normalizedToolCalls,
  normalizedToolResults,
  runAgentLoop,
  sanitizeModelMessages,
  stepHasFinalText,
  stepPausesRun,
  stepTerminatesRun,
} from './loop.js';
export type {
  AgentLoopChunk,
  AgentLoopResult,
  AgentLoopStep,
  HumanPause,
  NormalizedTokenUsage,
} from './loop.js';
