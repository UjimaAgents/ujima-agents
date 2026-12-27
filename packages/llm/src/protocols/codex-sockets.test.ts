import type { LanguageModelV3 } from '@ai-sdk/provider';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { stepCountIs, streamText, tool } from 'ai';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WebSocketServer, type WebSocket } from 'ws';
import { z } from 'zod';
import { createCodexResponsesModel, type CodexTokenSource } from '../codex-responses.js';
import { allowCodexSockets } from './codex-sockets.js';

type Event = Record<string, unknown> & { type: string };

const created: Event = { type: 'response.created', response: { id: 'resp', created_at: 1, model: 'gpt-6-luna' } };
const completed: Event = { type: 'response.completed', response: { usage: { input_tokens: 1, output_tokens: 1 } } };
const answer = (text: string): Event[] => [
  created,
  { type: 'response.output_text.delta', item_id: 'msg', delta: text },
  completed,
];
const thinkAndCallTool: Event[] = [
  created,
  { type: 'response.output_item.added', output_index: 0, item: { type: 'reasoning', id: 'rs_1', summary: [] } },
  { type: 'response.reasoning_summary_text.delta', item_id: 'rs_1', summary_index: 0, delta: 'Look first.' },
  { type: 'response.reasoning_summary_text.delta', item_id: 'rs_1', summary_index: 1, delta: 'Then answer.' },
  { type: 'response.output_item.done', output_index: 0, item: { type: 'reasoning', id: 'rs_1', summary: [], encrypted_content: 'enc' } },
  {
    type: 'response.output_item.done',
    output_index: 1,
    item: { type: 'function_call', id: 'fc_1', call_id: 'call_1', name: 'look', arguments: '{}' },
  },
  completed,
];

/** A stand-in for Codex on this computer, which counts what reaches it. */
describe('codexSockets', () => {
  let server: Server;
  let sockets: WebSocketServer;
  let upgrades: IncomingMessage[];
  let overHttp: IncomingMessage[];
  let asked: { socket: WebSocket; body: Record<string, unknown> }[];
  /** The HTTP status that refuses an upgrade, or 0 to break the connection. */
  let refuse: (request: IncomingMessage) => number | undefined;
  let reply: (body: Record<string, unknown>, socket: WebSocket) => Event[] | undefined;
  let httpStatus: (request: IncomingMessage) => number;

  beforeEach(async () => {
    allowCodexSockets();
    upgrades = [];
    overHttp = [];
    asked = [];
    refuse = () => undefined;
    reply = () => answer('over the socket');
    httpStatus = () => 200;
    sockets = new WebSocketServer({ noServer: true });
    server = createServer((request, response) => {
      overHttp.push(request);
      const status = httpStatus(request);
      response.writeHead(status, { 'content-type': status === 200 ? 'text/event-stream' : 'application/json' });
      const events = answer('over HTTP').map((event) => `data: ${JSON.stringify(event)}\n\n`);
      response.end(status === 200 ? events.join('') : '{"detail":"no"}');
    });
    server.on('upgrade', (request, connection, head) => {
      upgrades.push(request);
      const status = refuse(request);
      if (status !== undefined) {
        if (status) connection.write(`HTTP/1.1 ${status} No\r\nContent-Length: 0\r\nConnection: close\r\n\r\n`);
        connection.destroy();
        return;
      }
      sockets.handleUpgrade(request, connection, head, (socket) => {
        socket.on('message', (data) => {
          const body = JSON.parse(String(data)) as Record<string, unknown>;
          asked.push({ socket, body });
          for (const event of reply(body, socket) ?? []) socket.send(JSON.stringify(event));
        });
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  });

  afterEach(async () => {
    vi.useRealTimers();
    for (const socket of sockets.clients) socket.terminate();
    await new Promise((resolve) => server.close(resolve));
  });

  const codex = (accessToken: CodexTokenSource = 'token') =>
    createCodexResponsesModel({
      modelId: 'gpt-6-luna',
      accessToken,
      baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    }) as LanguageModelV3;
  const ask = (model = codex(), conversation = 'org:thread:agent', run = 'run') =>
    streamText({ model, prompt: 'hi', maxRetries: 0, providerOptions: { codex: { conversation, run } } }).text;
  const work = (model = codex(), look: () => unknown = () => 'seen') =>
    streamText({
      model,
      prompt: 'hi',
      maxRetries: 0,
      stopWhen: stepCountIs(3),
      tools: { look: tool({ inputSchema: z.object({}), execute: async () => look() }) },
    }).text;
  /** The first step calls a tool and the next one answers. */
  const replyInSteps = (body: Record<string, unknown>) =>
    JSON.stringify(body.input).includes('function_call_output') ? answer('done') : thinkAndCallTool;

  it('asks all steps of a run on one socket and closes it after the answer', async () => {
    reply = replyInSteps;
    expect(await work()).toBe('done');
    expect(upgrades).toHaveLength(1);
    expect(asked).toHaveLength(2);
    // The whole request goes out each time, with the thinking of the step before in one piece.
    expect(asked[1]?.body).not.toHaveProperty('previous_response_id');
    expect((asked[1]?.body.input as Event[]).find(({ type }) => type === 'reasoning')).toEqual({
      type: 'reasoning',
      id: 'rs_1',
      encrypted_content: 'enc',
      summary: [{ type: 'summary_text', text: 'Look first.' }, { type: 'summary_text', text: 'Then answer.' }],
    });
    await vi.waitFor(() => expect(sockets.clients.size).toBe(0));
  });

  it('never asks two things at once on one socket', async () => {
    reply = replyInSteps;
    const model = codex();
    const look = async () => {
      // The run waits for this tool, so its socket is free for one of the two.
      expect(await Promise.all([work(model), work(model)])).toEqual(['done', 'done']);
      return 'seen';
    };
    expect(await work(model, look)).toBe('done');
    expect(asked).toHaveLength(6);
    expect(upgrades.length).toBeGreaterThan(1);
    expect(overHttp).toHaveLength(0);
  });

  it('opens a new socket when the open one ended while a tool worked', async () => {
    reply = replyInSteps;
    expect(
      await work(codex(), async () => {
        asked[0]?.socket.terminate();
        await new Promise((resolve) => setTimeout(resolve, 20));
        return 'seen';
      }),
    ).toBe('done');
    expect(upgrades).toHaveLength(2);
  });

  it('asks again on a new socket when the open one only answers with an error', async () => {
    reply = (body, socket) =>
      asked.filter((question) => question.socket === socket).length > 1
        ? [{ type: 'error', status: 400, error: { code: 'websocket_connection_limit_reached', message: 'Too old' } }]
        : replyInSteps(body);
    expect(await work()).toBe('done');
    expect(upgrades).toHaveLength(2);
    expect(overHttp).toHaveLength(0);
  });

  it.each([403, 429])('goes to HTTP at once when the server refuses a socket with %s', async (status) => {
    refuse = () => status;
    expect(await ask()).toBe('over HTTP');
    expect(await ask()).toBe('over HTTP');
    expect(upgrades).toHaveLength(1);
    expect(overHttp).toHaveLength(2);
  });

  it('leaves sockets alone for five minutes after they failed, for every model', async () => {
    refuse = () => 0;
    expect(await ask()).toBe('over HTTP');
    expect(upgrades).toHaveLength(3);
    refuse = () => undefined;
    expect(await ask()).toBe('over HTTP');
    expect(upgrades).toHaveLength(3);
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 5 * 60_000 + 1 });
    expect(await ask()).toBe('over the socket');
  });

  it('gets a newer token when the sign-in is refused, and only once', async () => {
    const token = vi.fn(async (rejected?: string) => (rejected ? 'new' : 'old'));
    refuse = ({ headers }) => (headers.authorization === 'Bearer new' ? undefined : 401);
    httpStatus = () => 401;
    expect(await ask(codex(token))).toBe('over the socket');
    expect(token.mock.calls).toEqual([[], ['old']]);
    expect(upgrades).toHaveLength(2);

    refuse = () => 401;
    await expect(codex(token).doStream({ prompt: [] })).rejects.toMatchObject({ statusCode: 401 });
    expect(token).toHaveBeenCalledTimes(4);
    // A sign-in that ended says nothing about sockets.
    refuse = () => undefined;
    expect(await ask()).toBe('over the socket');
  });

  it('understands a refused sign-in that comes over the socket', async () => {
    const token = async (rejected?: string) => (rejected ? 'new' : 'old');
    httpStatus = () => 401;
    reply = () =>
      upgrades.at(-1)?.headers.authorization === 'Bearer new'
        ? answer('signed in')
        : [{ type: 'error', status: 401, error: { message: 'Expired' } }];
    expect(await ask(codex(token))).toBe('signed in');
  });

  it('gives each conversation of an agent one id that does not show its names', async () => {
    await ask(codex(), 'org:thread:agent', 'run-1');
    await ask(codex(), 'org:thread:agent', 'run-2');
    await ask(codex(), 'org:thread:other', 'run-3');
    const ids = asked.map(({ body }) => body.prompt_cache_key);
    expect(ids).toEqual(upgrades.map(({ headers }) => headers['session-id']));
    expect(ids[0]).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-8[0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(ids[1]).toBe(ids[0]);
    expect(ids[2]).not.toBe(ids[0]);
    expect(JSON.stringify([asked.map(({ body }) => body), upgrades.map(({ headers }) => headers)])).not.toMatch(/thread|run-/);
  });

  it('stops at once when the run is stopped', async () => {
    const stop = new AbortController();
    reply = () => {
      setTimeout(() => stop.abort(), 10);
      return undefined;
    };
    await expect(codex().doStream({ prompt: [], abortSignal: stop.signal })).rejects.toMatchObject({ name: 'AbortError' });
    expect(upgrades).toHaveLength(1);
    expect(overHttp).toHaveLength(0);
    await vi.waitFor(() => expect(sockets.clients.size).toBe(0));
  });
});
