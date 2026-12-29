import { generateText, streamText, type LanguageModel } from 'ai';

/** Asks a model one thing outside a reply. A ChatGPT subscription only answers as a stream. */
export async function askModel(request: {
  model: LanguageModel;
  system?: string;
  prompt: string;
  maxOutputTokens: number;
  temperature?: number;
  maxRetries?: number;
  providerOptions?: Parameters<typeof generateText>[0]['providerOptions'];
  abortSignal?: AbortSignal;
}): Promise<{ text: string; finishReason: string }> {
  const { provider } = request.model as { provider?: unknown };
  if (provider !== 'openai.responses') {
    const { text, finishReason } = await generateText(request);
    return { text, finishReason };
  }
  // A stream that fails rejects with "No output generated", and gives the reason only here.
  let reason: unknown;
  const reply = streamText({ ...request, onError: ({ error }) => void (reason = error) });
  try {
    const [text, finishReason] = await Promise.all([reply.text, reply.finishReason]);
    return { text, finishReason };
  } catch (error) {
    throw reason ?? error;
  }
}
