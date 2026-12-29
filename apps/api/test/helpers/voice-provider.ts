import { createServer, type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import { WebSocketServer, type WebSocket } from 'ws';

interface ProviderRequest {
  path: string;
  authorization?: string;
  body: string;
}

const read = async (request: IncomingMessage) => {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString();
};

/** Agents also decide who goes on after another agent. Here nobody does. */
export const fromAgent = (body: string) => /newest_message[^}]*\(agent\)/.test(body);

/** Stands in for the voice services of OpenAI and xAI on this computer, so no test leaves it. */
export async function startVoiceProvider() {
  const requests: ProviderRequest[] = [];
  const events: Record<string, unknown>[] = [];
  let line: WebSocket | undefined;
  let count = 0;
  const provider = {
    baseUrl: '',
    requests,
    /** What the daemon sent on its own connection to the call. */
    events,
    /** The chance for each agent by name when a decision is asked for, or a failure. */
    chances: {} as Record<string, number> | number,
    /** Refuses the next call with this status. */
    refuse: 0,
    /** The ids that it lists as its models. Without them, it has no list. */
    models: undefined as string[] | undefined,
    /** What `/v1/models/{model}/endpoints` answers, as at OpenRouter. */
    prices: {} as Record<string, object>,
    /** What it says when it has to read a text aloud. */
    voice: Buffer.from([9, 0, 9, 0]).toString('base64'),
    /** The next answers do not end by themselves. */
    endless: false,
    /** What an agent on a call with a channel does when it is asked. */
    answer: [{ type: 'response.output_audio_transcript.delta', delta: 'I write to both today.' }] as Record<string, unknown>[],
    connected: () => line?.readyState === 1,
    send: (event: Record<string, unknown>) => line!.send(JSON.stringify({ event_id: `event_${++count}`, ...event })),
    sent: (type: string) => events.filter((event) => event.type === type),
    drop: () => line!.terminate(),
    stop: () => {
      line?.terminate();
      server.closeAllConnections();
      server.close();
    },
  };
  const server = createServer((request, response) => {
    void (async () => {
      const path = request.url!;
      const body = await read(request);
      requests.push({ path, authorization: request.headers.authorization, body });
      const json = (status: number, value: unknown) =>
        response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(value));
      if (path.endsWith('/hangup')) {
        response.writeHead(200).end();
        line?.close();
      } else if (path.endsWith('/endpoints')) {
        const data = provider.prices[path.slice('/v1/models/'.length, -'/endpoints'.length)];
        json(data ? 200 : 404, { data });
      } else if ((path === '/v1/models' || path === '/alpha/realtime/models') && provider.models) {
        json(200, { data: provider.models.map((id) => ({ id })) });
      } else if (provider.refuse) {
        json(provider.refuse, { error: { message: 'refused' } });
      } else if (path === '/v1/live/sessions') {
        json(201, { session: { id: 'live_1' }, transport: { type: 'webrtc', sdp: 'live answer' } });
      } else if (path === '/v1/realtime/calls') {
        response.writeHead(201, { 'content-type': 'application/sdp', location: '/v1/realtime/calls/rtc_1' }).end('realtime answer');
      } else if (path === '/v1/audio/speech') {
        response.writeHead(200, { 'content-type': 'audio/mpeg' }).end('sound');
      } else if (path === '/v1/chat/completions') {
        const { chances } = provider;
        if (typeof chances === 'number') return json(chances, { error: { message: 'refused' } });
        const { messages } = JSON.parse(body);
        const { questions } = JSON.parse(messages.at(-1).content) as { questions: Record<string, string> };
        const afterAgent = fromAgent(body);
        const answers = Object.keys(questions).map((key) => [key, afterAgent ? 0 : (chances[key] ?? 0)]);
        const content = JSON.stringify(Object.fromEntries(answers));
        json(200, { id: 'x', object: 'chat.completion', created: 1, model: 'x', choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content } }] });
      } else {
        json(404, { error: { message: `no stand-in for ${path}` } });
      }
    })();
  });
  new WebSocketServer({ server }).on('connection', (socket, request) => {
    requests.push({ path: request.url!, authorization: request.headers.authorization, body: '' });
    // The voice reads a text in a connection of its own. The call stays the line.
    const reads = line?.readyState === 1;
    if (!reads) line = socket;
    let typed = false;
    const answer = (event: Record<string, unknown>) => socket.send(JSON.stringify(event));
    if (request.url?.startsWith('/v1/realtime?model=')) answer({ type: 'session.created' });
    if (request.url?.startsWith('/v1/stt')) answer({ type: 'transcript.created' });
    socket.on('message', (data, isBinary) => {
      if (isBinary) return void events.push({ type: 'sound', sound: (data as Buffer).toString('base64') });
      const event = JSON.parse((data as Buffer).toString()) as Record<string, unknown>;
      events.push(event);
      if (event.type === 'conversation.item.create' && (event.item as { type: string }).type === 'message') typed = true;
      else if (reads && event.type === 'conversation.item.create') {
        for (const type of ['response.created', 'response.output_audio.delta', 'response.done']) answer({ type, delta: provider.voice });
      }
      if (reads && event.type === 'response.create' && typed) {
        typed = false;
        for (const item of [{ type: 'response.created' }, { type: 'response.output_audio.delta', delta: provider.voice }, ...provider.answer, ...(provider.endless ? [] : [{ type: 'response.done' }])]) answer(item);
      }
      if (event.type === 'response.cancel') answer({ type: 'response.done' });
      if (event.type !== 'session.close') return;
      provider.send({ type: 'session.closed', reason: 'close_requested', usage: { seconds: 240 } });
      socket.close();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  provider.baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
  return provider;
}
