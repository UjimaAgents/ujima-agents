import { MockLanguageModelV3 } from 'ai/test';
import type { LanguageModelV3StreamPart } from '@ai-sdk/provider';
import type { LanguageModel } from 'ai';

function v3Usage(inputTotal: number, outputTotal: number) {
  return {
    inputTokens: { total: inputTotal, noCache: inputTotal, cacheRead: 0, cacheWrite: 0 },
    outputTokens: { total: outputTotal, text: outputTotal, reasoning: 0 },
    totalTokens: inputTotal + outputTotal,
  };
}

function finishChunk(inputTotal: number, outputTotal: number, reason: 'stop' | 'tool-calls' = 'stop') {
  return {
    type: 'finish' as const,
    usage: v3Usage(inputTotal, outputTotal),
    finishReason: { unified: reason, raw: reason },
  };
}

/** A final text answer, streamed as one delta per argument. */
export function textParts(...deltas: string[]): LanguageModelV3StreamPart[] {
  return [
    { type: 'text-start', id: '1' },
    ...deltas.map((delta) => ({ type: 'text-delta' as const, id: '1', delta })),
    { type: 'text-end', id: '1' },
    finishChunk(11, 7),
  ];
}

export function toolCallParts(toolCallId: string, toolName: string, input: unknown): LanguageModelV3StreamPart[] {
  return [
    { type: 'tool-call', toolCallId, toolName, input: JSON.stringify(input) },
    finishChunk(10, 5, 'tool-calls'),
  ];
}

type ModelCallOptions = Parameters<MockLanguageModelV3['doStream']>[0];
type ModelPrompt = ModelCallOptions['prompt'];
/** An `Error` or a rejected promise in the list breaks the stream at that place. */
type ScriptedParts = (LanguageModelV3StreamPart | Error | Promise<never>)[];
type ScriptedStep = ScriptedParts | ((options: ModelCallOptions) => ScriptedParts | Promise<ScriptedParts>);

/** A model call that never answers and ends only when the run is aborted. */
export function untilAborted({ abortSignal }: ModelCallOptions): Promise<never> {
  return new Promise((_, reject) => {
    abortSignal?.addEventListener('abort', () => reject(abortSignal.reason as Error), { once: true });
  });
}

/** Plays one script entry per model call and records the prompt of every call. */
export function makeScriptedModel(script: ScriptedStep[]): { model: LanguageModel; prompts: ModelPrompt[] } {
  const prompts: ModelPrompt[] = [];
  const model = new MockLanguageModelV3({
    doStream: async (options) => {
      const step = script[prompts.length];
      prompts.push(options.prompt);
      if (!step) throw new Error(`scripted model has no step ${prompts.length}`);
      const parts = [...(typeof step === 'function' ? await step(options) : step)];
      return {
        stream: new ReadableStream<LanguageModelV3StreamPart>({
          async pull(controller) {
            const part = await parts.shift();
            if (part instanceof Error) controller.error(part);
            else if (part) controller.enqueue(part);
            else controller.close();
          },
        }),
      };
    },
  }) as unknown as LanguageModel;
  return { model, prompts };
}
