import { createServer, type Server } from 'node:http';
import { text } from 'node:stream/consumers';

export type ToolCall = { toolName: string; input: Record<string, unknown> };

/** An OpenAI-compatible model on this machine. Each call of `nextStep` is one step of an agent. */
export function startScriptedModel(nextStep: (request: string) => ToolCall[] | undefined): Promise<Server> {
  let callCount = 0;
  const server = createServer(async (request, response) => {
    const body = await text(request);
    // Only an agent has tools. The question whether an agent should answer must not take a step of the script.
    const calls = JSON.parse(body).tools?.length ? nextStep(body) : undefined;
    const delta = calls
      ? {
          tool_calls: calls.map((call, index) => ({
            index,
            id: `call-${++callCount}`,
            type: 'function',
            function: { name: call.toolName, arguments: JSON.stringify(call.input) },
          })),
        }
      : { content: 'Done.' };
    const chunk = (part: object, finish_reason: string | null) =>
      `data: ${JSON.stringify({
        id: 'x',
        object: 'chat.completion.chunk',
        created: 1,
        model: 'm',
        choices: [{ index: 0, delta: part, finish_reason }],
      })}\n\n`;
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    response.end(
      `${chunk({ role: 'assistant', ...delta }, null)}${chunk({}, calls ? 'tool_calls' : 'stop')}data: [DONE]\n\n`,
    );
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)));
}
