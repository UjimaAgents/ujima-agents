import { generateText, streamText, type LanguageModel } from 'ai';

/** Asks a model one thing outside a reply. A ChatGPT subscription only answers as a stream. */
export async function askModel(request: {
  model: LanguageModel;
  system?: string;
  prompt: string;
  maxOutputTokens: number;
  abortSignal?: AbortSignal;
}): Promise<{ text: string; finishReason: string }> {
  const { provider } = request.model as { provider?: unknown };
  const reply = provider === 'openai.responses' ? streamText(request) : await generateText(request);
  const [text, finishReason] = await Promise.all([reply.text, reply.finishReason]);
  return { text, finishReason };
}
