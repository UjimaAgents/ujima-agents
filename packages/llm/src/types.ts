// New (AI SDK) LLM surface.
//
// Consumers should only import from this entrypoint. The old hand-rolled
// clients live behind `@ujima/llm/legacy` and are on a deletion schedule.

export { PROVIDER_KINDS } from "@ujima/shared";
export type { ProviderKind } from "@ujima/shared";

export type LLMErrorCode =
  | 'not_configured'
  | 'unsupported_kind'
  | 'bad_config'
  | 'auth'
  | 'unreachable'
  | 'rate_limited'
  | 'model_not_found';

export class LLMError extends Error {
  readonly code: LLMErrorCode;
  /** HTTP status from the provider, when the failure came from a response. */
  readonly status?: number;
  constructor(code: LLMErrorCode, message: string, options: { status?: number; cause?: unknown } = {}) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.code = code;
    this.status = options.status;
    this.name = 'LLMError';
  }
}
