import { createServer, type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WebSocketServer, type WebSocket } from 'ws';
import { VOICE_MODELS, isDirect, livePrice, readAloud, startListening, startVoiceCall, voicesOf, type VoiceEvents } from './index.js';

type Json = Record<string, any>;

const KEY = 'secret-key';
const cleanUps: (() => unknown)[] = [];
afterEach(async () => {
  for (const cleanUp of cleanUps.splice(0).reverse()) await cleanUp();
});

/** Stands in for a provider on this computer. `answer` is what it sends back for a message. `writes`: it also has the model that only writes. */
async function fakeProvider(answer: (message: Json, connection: number) => Json[], { greeting, status, body = '', writes }: { greeting?: Json; status?: number; body?: string; writes?: boolean } = {}) {
  const connections: { request: IncomingMessage; socket: WebSocket; got: Json[]; sounds: Buffer[] }[] = [];
  const server = createServer();
  const sockets = new WebSocketServer({ noServer: true });
  server.on('upgrade', (request, raw, head) => {
    if (status || (!writes && request.url?.includes('scribe'))) return raw.end(`HTTP/1.1 ${status ?? 403} No\r\ncontent-length: ${body.length}\r\n\r\n${body}`);
    sockets.handleUpgrade(request, raw, head, (socket) => {
      const connection = { request, socket, got: [] as Json[], sounds: [] as Buffer[] };
      const number = connections.push(connection);
      if (greeting) socket.send(JSON.stringify(greeting));
      socket.on('message', (data, isBinary) => {
        if (isBinary) return void connection.sounds.push(data as Buffer);
        const message = JSON.parse(String(data)) as Json;
        connection.got.push(message);
        for (const event of answer(message, number)) socket.send(JSON.stringify(event));
      });
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  cleanUps.push(() => {
    for (const { socket } of connections) socket.terminate();
    server.close();
  });
  const last = () => {
    const connection = connections.at(-1);
    if (!connection) throw new Error('Nobody called.');
    return connection;
  };
  return {
    origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    connections,
    last,
    got: () => last().got,
    path: () => last().request.url,
    send: (...events: Json[]) => events.forEach((event) => last().socket.send(JSON.stringify(event))),
    drop: () => last().socket.terminate(),
  };
}

function listener() {
  const calls: unknown[][] = [];
  const events = Object.fromEntries(
    ['heard', 'hearing', 'said', 'task', 'cost', 'closed', 'sound', 'hush', 'quiet'].map((name) => [name, (...args: unknown[]) => void calls.push([name, ...args])]),
  ) as unknown as Required<VoiceEvents>;
  return { events, seen: (...names: string[]) => calls.filter(([name]) => names.includes(name as string)) };
}

const PCM = Buffer.from([1, 0, 2, 0]);
const DELTA = PCM.toString('base64');
const input = (provider: string, model: string, baseUrl: string, events: VoiceEvents) => ({
  account: { provider, key: KEY, baseUrl },
  model,
  voice: voicesOf(model)[0],
  instructions: 'You are Ines.',
  opening: 'Greet Mara.',
  history: [{ from: 'person' as const, text: 'See you at nine.' }],
  events,
});

/** What the providers of the Realtime protocol differ in. */
const REALTIME: {
  provider: string;
  model: string;
  base: string;
  path: string;
  isSetup: (message: Json) => boolean;
  setup: Json;
  opening: Json;
  open?: (message: Json) => Json;
  seal?: (event: Json) => Json;
  audioEvent?: string;
  work: Json;
  task: string;
  request?: string;
  result: Json;
  answersAfterResult: boolean;
}[] = [
  {
    provider: 'xai',
    model: 'grok-voice-latest',
    base: '/v1',
    path: '/v1/realtime?model=grok-voice-latest',
    isSetup: ({ type }) => type === 'session.update',
    setup: { session: { voice: 'eve', turn_detection: { type: 'server_vad' }, audio: { input: { format: { type: 'audio/pcm', rate: 24_000 } } }, tools: [{ name: 'hand_over_work' }] } },
    opening: { type: 'response.create', response: { instructions: 'Greet Mara.' } },
    work: { type: 'response.function_call_arguments.done', call_id: 'c1', arguments: '{"request":"Count."}' },
    task: 'c1',
    request: 'Count.',
    result: { type: 'function_call_output', call_id: 'c1', output: 'Nine.' },
    answersAfterResult: true,
  },
  {
    provider: 'meta',
    model: 'muse-realtime-voice-1.0',
    base: '/v1',
    path: '/v1/voice/realtime',
    isSetup: ({ authorization }) => !!authorization,
    setup: { model: 'muse-realtime-voice-1.0', authorization: { access_token: KEY }, session: { delegation: { type: 'CLIENT' }, audio: { output: { voice: 'jade' }, input: { turn_detection: { create_response: true } } } } },
    opening: { type: 'conversation.item.create', item: { type: 'instruction', role: 'developer', content: [{ type: 'input_text', text: 'Greet Mara.' }] } },
    open: ({ message }) => message,
    seal: ({ type, ...fields }) => ({ event_id: `e_${Math.random()}`, type, message: { type, ...fields } }),
    work: { type: 'conversation.delegation.created', delegation_id: 'd1' },
    task: 'd1',
    result: { type: 'commentary', role: 'delegation_output', delegation_id: 'd1', content: [{ type: 'input_text', text: 'Nine.' }] },
    answersAfterResult: true,
  },
  {
    provider: 'zhipu',
    model: 'glm-realtime-flash',
    base: '/api/paas/v4',
    path: '/api/paas/v4/realtime',
    isSetup: ({ type }) => type === 'session.update',
    setup: { session: { model: 'glm-realtime-flash', voice: 'tongtong', input_audio_format: 'pcm24', output_audio_format: 'pcm', turn_detection: { type: 'server_vad', create_response: true } } },
    opening: { type: 'conversation.item.create', item: { type: 'message', role: 'system', content: [{ type: 'input_text', text: 'Greet Mara.' }] } },
    audioEvent: 'response.audio',
    work: { type: 'response.function_call_arguments.done', arguments: '{"request":"Count."}' },
    task: 'work_1',
    request: 'Count.',
    result: { type: 'function_call_output', output: 'Nine.' },
    answersAfterResult: true,
  },
  {
    provider: 'openrouter',
    model: 'openai/gpt-realtime-2.1-mini',
    base: '/api/v1',
    path: '/api/alpha/realtime?model=openai%2Fgpt-realtime-2.1-mini&provider=%7B%22order%22%3A%5B%22openai%22%5D%7D',
    isSetup: ({ type }) => type === 'session.update',
    setup: { session: { type: 'realtime', audio: { input: { transcription: { model: 'gpt-transcribe' } }, output: { voice: 'marin' } } } },
    opening: { type: 'conversation.item.create', item: { type: 'message', role: 'system', content: [{ type: 'input_text', text: 'Greet Mara.' }] } },
    work: { type: 'response.function_call_arguments.done', call_id: 'c1', arguments: '{"request":"Count."}' },
    task: 'c1',
    request: 'Count.',
    result: { type: 'function_call_output', call_id: 'c1', output: 'Nine.' },
    answersAfterResult: true,
  },
  {
    provider: 'openrouter',
    model: 'elevenlabs/realtime-v1-mini',
    base: '/api/v1',
    path: '/api/alpha/realtime?model=elevenlabs%2Frealtime-v1-mini',
    isSetup: ({ type }) => type === 'session.update',
    setup: { session: { audio: { input: { transcription: {} }, output: { format: { type: 'audio/pcm', rate: 24_000 } } } } },
    // It ignores instructions for one answer.
    opening: { type: 'conversation.item.create', item: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '[From the app, not from the person] Greet Mara.' }] } },
    work: { type: 'response.function_call_arguments.done', call_id: 'c1', arguments: '{"request":"Count."}' },
    task: 'c1',
    request: 'Count.',
    result: { type: 'function_call_output', call_id: 'c1', output: 'Nine.' },
    answersAfterResult: true,
  },
  {
    provider: 'openrouter',
    model: 'meta/muse-realtime-voice-1.0',
    base: '/api/v1',
    path: '/api/alpha/realtime?model=meta%2Fmuse-realtime-voice-1.0',
    isSetup: ({ type }) => type === 'session.update',
    setup: { session: { delegation: { type: 'client' }, audio: { input: { transcription: {} }, output: { voice: 'jade' } } } },
    opening: { type: 'conversation.item.create', item: { type: 'message', role: 'system', content: [{ type: 'input_text', text: 'Greet Mara.' }] } },
    work: { type: 'openrouter.delegation.created', delegation_id: 'd1' },
    task: 'd1',
    result: { type: 'delegation_output', delegation_id: 'd1', output: 'Nine.' },
    answersAfterResult: false,
  },
];

describe('the price of a live model', () => {
  const tokens = (audio: string, audio_output: string) => ({ description: 'Billed per text and audio token.', pricing: { prompt: '0.000004', audio, audio_output } });
  const time = (prompt: string, words: string) => ({ description: `A voice model, ${words}.`, pricing: { prompt } });

  it.each([
    ['openai/gpt-live-1.2', time('0.05', 'billed per minute of session time'), { centsPerMinute: 5 }],
    ['fish-audio/realtime-1-mini', time('1.2', 'billed per hour of session time'), { centsPerMinute: 2 }],
    ['elevenlabs/realtime-v1-max', time('0.08', 'billed per minute of session time plus LLM tokens'), { centsPerMinute: 8, priceRises: true }],
    ['openai/gpt-realtime-2.1', tokens('0.000032', '0.000064'), { centsPerMinute: 5.76, priceRises: true }],
    // Nobody publishes how many tokens a minute has here.
    ['qwen/qwen-audio-3.1-realtime-plus', tokens('0.0000064', '0.000024'), { audioTokens: { heard: 6.4, spoken: 24 } }],
    // A number without a unit says nothing.
    ['somebody/new-voice', time('0.08', 'fast'), undefined],
    ['somebody/new-voice', {}, undefined],
  ])('reads what OpenRouter publishes about %s', (model, published, price) => {
    expect(livePrice(model, published)).toEqual(price);
  });
});

describe('a call through the daemon', () => {
  it.each(REALTIME)('talks with $model at $provider', async (item) => {
    const { provider, model, base, path, isSetup, setup, opening, work, task, request, result, answersAfterResult } = item;
    const { open = (message) => message, seal = (event) => event, audioEvent = 'response.output_audio' } = item;
    const fake = await fakeProvider((message) => (isSetup(message) ? [seal({ type: 'session.created' }), seal({ type: 'session.updated' })] : []));
    const { events, seen } = listener();
    const call = await startVoiceCall(input(provider, model, fake.origin + base, events));
    expect(call.answer).toBeUndefined();
    expect(fake.path()).toBe(path);
    if (provider !== 'meta') expect(fake.connections[0]?.request.headers.authorization).toBe(`Bearer ${KEY}`);
    expect(fake.got()[0]).toMatchObject(setup);
    // Not every model takes earlier messages, so they are part of the instructions.
    expect(fake.got()[0]?.session.instructions).toMatch(/^You are Ines\.[^]*Person: See you at nine\.$/);
    const sent = () => fake.got().slice(1).map(open);
    await vi.waitFor(() => expect(sent()[0]).toEqual(opening));

    call.hear?.(PCM);
    await vi.waitFor(() => expect(sent().at(-1)).toEqual({ type: 'input_audio_buffer.append', audio: DELTA }));

    fake.send(...[
      { type: 'response.created' },
      { type: `${audioEvent}.delta`, delta: DELTA },
      { type: `${audioEvent}_transcript.delta`, delta: 'Hi Mara.' },
      { type: 'input_audio_buffer.speech_started' },
      // This sound belongs to the answer that the person stopped.
      { type: `${audioEvent}.delta`, delta: DELTA },
      { type: 'conversation.item.input_audio_transcription.completed', transcript: 'How many?' },
      { type: 'response.done' },
      work,
    ].map(seal));
    await vi.waitFor(() => expect(seen('task')).toEqual([['task', task, ...(request ? [request] : [])]]));
    expect(seen('sound', 'said', 'hush', 'heard')).toEqual([['sound', PCM], ['said', 'Hi Mara.'], ['hush'], ['heard', '', false], ['heard', 'How many?', true]]);

    const before = fake.got().length;
    call.tell('Nine.', task);
    await vi.waitFor(() => expect(fake.got().length).toBe(before + (answersAfterResult ? 2 : 1)));
    expect(sent().slice(before - 1)).toEqual([{ type: 'conversation.item.create', item: result }, ...(answersAfterResult ? [{ type: 'response.create' }] : [])]);

    // A note only tells the voice something. Nothing asks it to speak.
    const quiet = fake.got().length;
    call.note?.('Opening Chrome.');
    call.hear?.(PCM);
    await vi.waitFor(() => expect(sent().at(-1)).toMatchObject({ type: 'input_audio_buffer.append' }));
    expect(sent().slice(quiet - 1, -1)).toEqual([
      { type: 'conversation.item.create', item: expect.objectContaining({ content: [{ type: 'input_text', text: expect.stringContaining('Opening Chrome.') }] }) },
    ]);

    call.close();
    expect(seen('closed')).toEqual([['closed', false]]);
  });

  it('says a result also when the provider forgot its task', async () => {
    const refused = (param: string) => ({ type: 'error', error: { type: 'invalid_request_error', message: 'Rejected.', param } });
    const fake = await fakeProvider(({ type, item }) =>
      type === 'session.update' ? [{ type: 'session.updated' }]
        : item?.type === 'function_call_output' ? [refused('call_id'), refused('response')] : []);
    const { events } = listener();
    const call = await startVoiceCall(input('openrouter', 'openai/gpt-realtime-2.1-mini', `${fake.origin}/api/v1`, events));
    fake.send({ type: 'response.created' }, { type: 'response.done' });
    await new Promise((resolve) => setTimeout(resolve, 50));
    call.tell('Safari is open.', 'c1');
    await vi.waitFor(() => expect(fake.got().slice(-2)).toEqual([
      { type: 'conversation.item.create', item: { type: 'message', role: 'system', content: [{ type: 'input_text', text: expect.stringContaining('Safari is open.') }] } },
      { type: 'response.create' },
    ]));
    call.close();
  });

  it('waits with an answer until the one before is over', async () => {
    const fake = await fakeProvider(({ type }) => (type === 'session.update' ? [{ type: 'session.updated' }] : []));
    const { events } = listener();
    const call = await startVoiceCall(input('xai', 'grok-voice-latest', `${fake.origin}/v1`, events));
    fake.send({ type: 'response.created' });
    await vi.waitFor(() => expect(fake.got()).toHaveLength(2));
    await new Promise((resolve) => setTimeout(resolve, 20));
    call.tell('Look at the screen.');
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(fake.got()).toHaveLength(2);
    fake.send({ type: 'response.done' });
    await vi.waitFor(() => expect(fake.got()[2]).toMatchObject({ type: 'response.create', response: { instructions: expect.stringContaining('Look at the screen.') } }));
  });

  it('says why a provider refuses, and never reports such a call as a dropped one', async () => {
    const closed = await fakeProvider(() => [], { status: 401 });
    const { events, seen } = listener();
    await expect(startVoiceCall(input('xai', 'grok-voice-latest', `${closed.origin}/v1`, events))).rejects.toMatchObject({ statusCode: 401 });
    const refusing = await fakeProvider(() => [{ type: 'error', error: { message: 'No credit left.' } }]);
    const start = startVoiceCall(input('meta', 'muse-realtime-voice-1.0', `${refusing.origin}/v1`, events));
    await vi.waitFor(() => expect(refusing.connections).toHaveLength(1));
    await vi.waitFor(() => expect(refusing.got()).toHaveLength(1));
    setTimeout(() => refusing.last().socket.close(), 20);
    await expect(start).rejects.toThrow('No credit left.');
    expect(seen('closed')).toEqual([]);
  });

  it('tells when the connection breaks', async () => {
    const fake = await fakeProvider(({ type }) => (type === 'session.update' ? [{ type: 'session.created' }] : []));
    const { events, seen } = listener();
    await startVoiceCall(input('xai', 'grok-voice-latest', `${fake.origin}/v1`, events));
    fake.drop();
    await vi.waitFor(() => expect(seen('closed')).toEqual([['closed', true]]));
  });

  it.each([
    ['vercel', '/v1', '/v1/live/sessions'],
    ['openrouter', '/api/v1', '/api/alpha/realtime?model=openai%2Fgpt-live-1.2'],
  ])('talks with GPT-Live at %s', async (provider, base, path) => {
    const fake = await fakeProvider(({ type }) => (type === 'session.start' ? [{ type: 'session.started' }] : []));
    const { events, seen } = listener();
    const call = await startVoiceCall(input(provider, 'openai/gpt-live-1.2', fake.origin + base, events));
    expect(fake.path()).toBe(path);
    expect(fake.got()[0]).toMatchObject({ session: { model: 'openai/gpt-live-1.2', delegation: { type: 'client' }, audio: { format: { type: 'audio/pcm', rate: 24_000 }, output: { voice: 'marin' } } } });
    call.hear?.(PCM);
    await vi.waitFor(() => expect(fake.got().slice(1)).toEqual([
      { type: 'session.instructions.append', delegation_id: null, content: 'Greet Mara.' },
      { type: 'session.input_audio.append', audio: DELTA },
    ]));
    fake.send(
      { type: 'session.input_transcript.delta', delta: 'How many?' },
      { type: 'session.output_audio.delta', delta: DELTA },
      { type: 'session.output_transcript.delta', delta: 'One moment.' },
      { type: 'session.delegation.created', delegation: { id: 'd1' } },
    );
    await vi.waitFor(() => expect(seen('heard', 'sound', 'said', 'task')).toEqual([['heard', 'How many?', false], ['sound', PCM], ['said', 'One moment.'], ['task', 'd1']]));
    call.note?.('Opening Chrome.');
    call.tell('Nine.', 'd1');
    call.close();
    await vi.waitFor(() => expect(fake.got().slice(-3)).toEqual([{ type: 'session.thinking.append', delegation_id: null, content: 'Opening Chrome.' }, { type: 'session.commentary.append', delegation_id: 'd1', content: 'Nine.' }, { type: 'session.close' }]));
    fake.send({ type: 'session.closed', usage: { seconds: 60 } });
    await vi.waitFor(() => expect(seen('closed')).toEqual([['closed', false]]));
    expect(seen('cost').at(-1)?.[1]).toBe(5);
  });

  it('talks with Gemini, and goes on in a new connection when the old one ends', async () => {
    const fake = await fakeProvider(({ setup }) => (setup ? [{ setupComplete: {} }] : []));
    const { events, seen } = listener();
    const call = await startVoiceCall(input('google', 'gemini-live-1', `${fake.origin}/v1beta`, events));
    expect(fake.path()).toBe(`/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent?key=${KEY}`);
    expect(fake.got()[0]?.setup).toMatchObject({
      model: 'models/gemini-live-1',
      generationConfig: { responseModalities: ['AUDIO'], speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: 'Kore' } } } },
      tools: [{ functionDeclarations: [{ name: 'hand_over_work' }] }],
      sessionResumption: {},
    });
    call.hear?.(PCM);
    await vi.waitFor(() => expect(fake.got().slice(1)).toEqual([
      { realtimeInput: { text: expect.stringContaining('Greet Mara.') } },
      { realtimeInput: { audio: { data: DELTA, mimeType: 'audio/pcm;rate=24000' } } },
    ]));
    fake.send(
      { serverContent: { inputTranscription: { text: 'How many?' } } },
      { serverContent: { modelTurn: { parts: [{ inlineData: { data: DELTA, mimeType: 'audio/pcm;rate=24000' } }] }, outputTranscription: { text: 'One moment.' } } },
    );
    // A note would stop the voice, so it waits for the end of the answer.
    await vi.waitFor(() => expect(seen('said')).toHaveLength(1));
    call.note?.('Opening Chrome.');
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(fake.got()).toHaveLength(3);
    fake.send(
      { serverContent: { interrupted: true } },
      { toolCall: { functionCalls: [{ id: 'f1', name: 'hand_over_work', args: { request: 'Count.' } }] } },
      { sessionResumptionUpdate: { newHandle: 'h1', resumable: true } },
    );
    await vi.waitFor(() => expect(seen('heard', 'sound', 'said', 'hush', 'task')).toEqual([
      ['heard', 'How many?', false], ['sound', PCM], ['said', 'One moment.'], ['hush'], ['task', 'f1', 'Count.'],
    ]));
    // Some of its models wait silently for a result, so they get one at once.
    expect(fake.got()).toContainEqual({ clientContent: { turns: [{ role: 'user', parts: [{ text: '[From the app, not from the person] Opening Chrome.' }] }], turnComplete: false } });
    await vi.waitFor(() => expect(fake.got().at(-1)).toMatchObject({ toolResponse: { functionResponses: [{ id: 'f1', name: 'hand_over_work' }] } }));

    fake.send({ goAway: { timeLeft: '50s' } });
    await vi.waitFor(() => expect(fake.connections).toHaveLength(2));
    await vi.waitFor(() => expect(fake.got()[0]?.setup.sessionResumption).toEqual({ handle: 'h1' }));
    await vi.waitFor(() => expect(fake.connections[0]?.socket.readyState).toBe(3));
    call.tell('Nine.', 'f1');
    await vi.waitFor(() => expect(fake.got().at(-1)).toMatchObject({ realtimeInput: { text: expect.stringContaining('Nine.') } }));
    expect(seen('closed')).toEqual([]);
    call.close();
    expect(seen('closed')).toEqual([['closed', false]]);
  });
});

describe('OpenRouter', () => {
  const REFUSED = { type: 'error', error: { code: 'unpriced_option', message: 'This transcription is not supported.', param: 'session.audio.input.transcription.model' } };
  const created = { greeting: { type: 'session.created' } };
  const talk = (origin: string, events: VoiceEvents) => startVoiceCall(input('openrouter', 'openai/gpt-realtime-2.1-mini', `${origin}/api/v1`, events));
  const updates = (got: Json[]) => got.filter(({ type }) => type === 'session.update');

  it('sends the setup again without the part that is refused, so the voice never talks without its role and tools', async () => {
    const fake = await fakeProvider(({ type, session }) => (type !== 'session.update' ? [] : [session.audio.input.transcription ? REFUSED : { type: 'session.updated' }]), created);
    await talk(fake.origin, listener().events);
    const { got } = fake.connections[0]!;
    expect(updates(got).at(-1)).toMatchObject({ session: { instructions: expect.stringContaining('You are Ines.'), tools: [{ name: 'hand_over_work' }] } });
    await vi.waitFor(() => expect(got.at(-1)?.type).toBe('response.create'));
    expect(got.findIndex(({ type }) => type === 'conversation.item.create')).toBe(updates(got).length);
  });

  it('loses only the refused part, and starts the next call with what worked', async () => {
    const fake = await fakeProvider(({ type, session }) => (type !== 'session.update' ? [] : [session.audio.input.transcription ? REFUSED : { type: 'session.updated' }]), created);
    for (const tries of [2, 1]) {
      const { length } = fake.connections;
      const call = await talk(fake.origin, listener().events);
      const sent = updates(fake.connections[length]!.got);
      expect(sent).toHaveLength(tries);
      expect(sent.at(-1)!.session.audio.input).toMatchObject({ turn_detection: { type: 'semantic_vad' }, noise_reduction: { type: 'far_field' } });
      call.close();
    }
  });

  it('answers typed words, without a second model, and stops when told to', async () => {
    const fake = await fakeProvider(({ type }) => (type === 'session.update' ? [{ type: 'session.updated' }] : []), { ...created, writes: true });
    const { events, seen } = listener();
    const call = await startVoiceCall({ ...input('openrouter', 'openai/gpt-realtime-2.1-mini', `${fake.origin}/api/v1`, events), opening: '', typed: true });
    const answers = () => fake.got().filter(({ type }) => type === 'response.create').length;
    expect(answers()).toBe(0);
    call.ask?.('Mara: Hello.');
    await vi.waitFor(() => expect(answers()).toBe(1));
    expect(fake.connections).toHaveLength(1);
    fake.send({ type: 'response.created' }, { type: 'response.output_audio.delta', delta: DELTA });
    await vi.waitFor(() => expect(seen('sound')).toHaveLength(1));
    call.hush?.();
    call.ask?.('Mara: Wait.');
    await vi.waitFor(() => expect(fake.got().at(-1)).toMatchObject({ type: 'conversation.item.create' }));
    expect(fake.got().filter(({ type }) => type === 'response.cancel')).toHaveLength(1);
    // What still comes belongs to the stopped answer. The next one waits for its end.
    fake.send({ type: 'response.output_audio.delta', delta: DELTA }, { type: 'response.output_audio_transcript.delta', delta: 'old' }, { type: 'response.done' });
    await vi.waitFor(() => expect(answers()).toBe(2));
    expect(seen('sound', 'said', 'quiet')).toHaveLength(1);
    // Stopped before it started.
    call.hush?.();
    fake.send({ type: 'response.created' }, { type: 'response.output_audio.delta', delta: DELTA }, { type: 'response.done' });
    await vi.waitFor(() => expect(fake.got().filter(({ type }) => type === 'response.cancel')).toHaveLength(2));
    await vi.waitFor(() => expect(seen('quiet')).toHaveLength(1));
    expect(seen('sound')).toHaveLength(1);
    call.close();
  });

  it('keeps the reason when OpenRouter allows no connection', async () => {
    const body = JSON.stringify({ error: { code: 403, message: 'This model needs moderation.' } });
    const fake = await fakeProvider(() => [], { status: 403, body });
    await expect(talk(fake.origin, listener().events)).rejects.toMatchObject({ statusCode: 403, reason: 'This model needs moderation.' });
  });

  it('gives up when every setup is refused', async () => {
    const fake = await fakeProvider(({ type }) => (type === 'session.update' ? [REFUSED] : []), created);
    await expect(talk(fake.origin, listener().events)).rejects.toThrow('This transcription is not supported.');
    expect(fake.connections[0]!.got.every(({ type }) => type === 'session.update')).toBe(true);
  });

  const scribe = (type: string, text: string) => ({ message_type: type, text });

  it('writes what the person says while the person talks, with a second model', async () => {
    const fake = await fakeProvider(({ type }) => (type === 'session.update' ? [{ type: 'session.updated' }] : []), { greeting: { type: 'session.created', message_type: 'session_started' }, writes: true });
    const { events, seen } = listener();
    const call = await talk(fake.origin, events);
    await vi.waitFor(() => expect(fake.connections).toHaveLength(2));
    expect(fake.path()).toContain('model=elevenlabs%2Fscribe-v2-realtime&audio_format=pcm_24000&commit_strategy=vad');
    const [voice, ears] = fake.connections;
    await vi.waitFor(() => {
      call.hear?.(PCM);
      expect(ears!.got.at(-1)).toEqual({ message_type: 'input_audio_chunk', audio_base_64: DELTA, commit: false, sample_rate: 24_000 });
    });
    expect(voice!.got.at(-1)).toEqual({ type: 'input_audio_buffer.append', audio: DELTA });
    fake.send(scribe('partial_transcript', 'How'), scribe('partial_transcript', 'How many'), scribe('committed_transcript', 'How many?'));
    await vi.waitFor(() => expect(seen('heard')).toEqual([['heard', '', false], ['heard', 'How many?', true]]));
    expect(seen('hearing')).toEqual([['hearing', 'How'], ['hearing', 'How many']]);
    // The voice writes the same words down, later. They count only when the second model is gone.
    const late = (transcript: string) => voice!.socket.send(JSON.stringify({ type: 'conversation.item.input_audio_transcription.completed', transcript }));
    late('How many?');
    ears!.socket.terminate();
    await vi.waitFor(() => {
      late('And now?');
      expect(seen('heard').at(-1)).toEqual(['heard', 'And now?', true]);
    });
    expect(seen('heard').filter(([, text]) => text === 'How many?')).toHaveLength(1);
    expect(seen('closed')).toEqual([]);
    call.close();
  });

  it.each([
    ['says that it has a problem', (_hear: (pcm: Buffer) => void, tell: (event: Json) => void) => tell({ message_type: 'quota_exceeded', error: 'No minutes left.' })],
    // Seven seconds of a loud voice.
    ['writes nothing while somebody speaks', (hear: (pcm: Buffer) => void) => hear(Buffer.alloc(7 * 48_000, Buffer.from([0, 40])))],
  ])('lets another model listen when the first one %s', async (_name, breaks) => {
    const fake = await fakeProvider(({ type }) => (type === 'session.update' ? [{ type: 'session.updated' }] : []), { greeting: { type: 'session.created', message_type: 'session_started' }, writes: true });
    const { events, seen } = listener();
    const call = await startListening({ account: { provider: 'openrouter', key: KEY, baseUrl: `${fake.origin}/api/v1` }, model: 'x-ai/grok-voice', names: ['Ines'], events });
    expect(fake.connections).toHaveLength(1);
    breaks((pcm) => call.hear?.(pcm), (event) => fake.send(event));
    await vi.waitFor(() => expect(fake.connections).toHaveLength(2));
    await vi.waitFor(() => expect(updates(fake.got())).toHaveLength(1));
    await vi.waitFor(() => {
      call.hear?.(PCM);
      expect(fake.got().at(-1)).toEqual({ type: 'input_audio_buffer.append', audio: DELTA });
    });
    fake.send({ type: 'conversation.item.input_audio_transcription.completed', transcript: 'Kofi, stop.' });
    await vi.waitFor(() => expect(seen('heard')).toEqual([['heard', 'Kofi, stop.', true]]));
    expect(seen('closed')).toEqual([]);
    call.close();
    expect(seen('closed')).toEqual([['closed', false]]);
  });

  it('counts the words of the voice until the second model writes', async () => {
    const fake = await fakeProvider(({ type }) => (type === 'session.update' ? [{ type: 'session.updated' }] : []), { greeting: { type: 'session.created', message_type: 'session_started' }, writes: true });
    const { events, seen } = listener();
    await talk(fake.origin, events);
    await vi.waitFor(() => expect(fake.connections).toHaveLength(2));
    const voice = (event: Json) => fake.connections[0]!.socket.send(JSON.stringify(event));
    voice({ type: 'conversation.item.input_audio_transcription.completed', transcript: 'Hello.' });
    voice({ type: 'input_audio_buffer.speech_started' });
    await vi.waitFor(() => expect(seen('heard')).toEqual([['heard', 'Hello.', true], ['heard', '', false]]));
    fake.send(scribe('partial_transcript', 'How'), scribe('committed_transcript', 'How many?'));
    await vi.waitFor(() => expect(seen('heard').at(-1)).toEqual(['heard', 'How many?', true]));
    // One line, not two.
    expect(seen('heard')).toHaveLength(3);
  });

  it('survives a line that breaks right after a refusal', async () => {
    const fake = await fakeProvider(() => [REFUSED]);
    const start = startListening({ account: { provider: 'openrouter', key: KEY, baseUrl: `${fake.origin}/api/v1` }, model: 'x-ai/grok-voice', names: [], events: listener().events });
    start.catch(() => undefined);
    await vi.waitFor(() => expect(fake.got().length).toBeGreaterThan(1));
    fake.drop();
    await expect(start).rejects.toThrow('This transcription is not supported.');
  });

  it('lets nobody hear the model that only listens', async () => {
    const fake = await fakeProvider(({ type }) => (type === 'session.update' ? [{ type: 'session.updated' }] : []), created);
    const { events, seen } = listener();
    // The model that only writes is not there, so a voice steps in.
    await startListening({ account: { provider: 'openrouter', key: KEY, baseUrl: `${fake.origin}/api/v1` }, model: 'x-ai/grok-voice', names: ['Ines'], events });
    expect(updates(fake.got())[0]).toMatchObject({ session: { audio: { input: { transcription: { model: 'gpt-transcribe' }, turn_detection: { create_response: false } } } } });
    fake.send({ type: 'response.created' }, { type: 'response.output_audio.delta', delta: DELTA }, { type: 'response.output_audio_transcript.delta', delta: 'Hi!' }, { type: 'conversation.item.input_audio_transcription.completed', transcript: 'Kofi, stop.' });
    await vi.waitFor(() => expect(seen('heard')).toEqual([['heard', 'Kofi, stop.', true]]));
    expect(seen('sound', 'said', 'task')).toEqual([]);
  });
});

describe('listening to a channel', () => {
  const listen = (provider: string, model: string, baseUrl: string, events: VoiceEvents) =>
    startListening({ account: { provider, key: KEY, baseUrl }, model, names: ['Ines', 'Kofi'], events });
  const whole = [['hush'], ['heard', '', false], ['heard', 'Kofi, stop.', true]];

  it('uses the transcription of xAI', async () => {
    const fake = await fakeProvider(() => [], { greeting: { type: 'transcript.created' } });
    const { events, seen } = listener();
    const call = await listen('xai', 'grok-voice-latest', `${fake.origin}/v1`, events);
    expect(fake.path()).toMatch(/^\/v1\/stt\?sample_rate=24000&encoding=pcm&.*keyterm=Ines&keyterm=Kofi$/);
    call.hear?.(PCM);
    await vi.waitFor(() => expect(fake.connections[0]?.sounds).toEqual([PCM]));
    fake.send(
      { type: 'transcript.partial', text: '', is_final: false, speech_final: false },
      { type: 'transcript.partial', text: 'Kofi', is_final: false, speech_final: false },
      { type: 'transcript.partial', text: 'Kofi, stop.', is_final: true, speech_final: true },
    );
    await vi.waitFor(() => expect(seen('hush', 'heard')).toEqual(whole));
    expect(seen('hearing')).toEqual([['hearing', 'Kofi']]);
  });

  it('uses the transcription of Google', async () => {
    const fake = await fakeProvider(({ setup }) => (setup ? [{ setupComplete: {} }] : []));
    const { events, seen } = listener();
    await listen('google', 'gemini-live-1', `${fake.origin}/v1beta`, events);
    expect(fake.got()).toEqual([{ setup: { model: 'models/gemini-transcribe-live-1', generationConfig: { responseModalities: ['TEXT'] }, inputAudioTranscription: {} } }]);
    fake.send({ serverContent: { interimInputTranscription: { text: 'Kofi' } } }, { serverContent: { inputTranscription: { text: 'Kofi, stop.' } } });
    await vi.waitFor(() => expect(seen('hush', 'heard')).toEqual(whole));
  });

  it.each([
    ['meta', 'muse-realtime-voice-1.0', '/v1'],
    ['zhipu', 'glm-realtime-flash', '/v4'],
  ])('asks the model of %s not to answer', async (provider, model, base) => {
    const fake = await fakeProvider(() => [{ type: 'session.created' }]);
    const { events } = listener();
    await listen(provider, model, fake.origin + base, events);
    expect(JSON.stringify(fake.got()[0])).toContain('"create_response":false');
    expect(fake.got()).toHaveLength(1);
  });

  it('takes a pause for the end where the provider sends no end', async () => {
    const fake = await fakeProvider(() => [{ type: 'session.started' }]);
    const { events, seen } = listener();
    await listen('vercel', 'openai/gpt-live-1.2', `${fake.origin}/v1`, events);
    fake.send({ type: 'session.input_transcript.delta', delta: 'Kofi, ' }, { type: 'session.input_transcript.delta', delta: 'stop.' }, { type: 'session.output_audio.delta', delta: DELTA });
    await vi.waitFor(() => expect(seen('hush', 'heard', 'sound')).toEqual(whole), 3_000);
  });
});

describe('reading aloud', () => {
  it('lets the live voice read, and ends when it is done', async () => {
    const fake = await fakeProvider(({ type, item }) =>
      type === 'session.update'
        ? [{ type: 'session.created' }]
        : item?.type === 'force_message'
          ? [{ type: 'response.created' }, { type: 'response.output_audio.delta', delta: DELTA }, { type: 'response.done' }]
          : [],
    );
    const cents: number[] = [];
    const response = await readAloud({ account: { provider: 'xai', key: KEY, baseUrl: `${fake.origin}/v1` }, model: 'grok-voice-latest', voice: 'Rex', text: 'Nine refunds.' }, (value) => cents.push(value));
    const sound = Buffer.from(await response.arrayBuffer());
    expect(response.headers.get('content-type')).toBe('audio/wav');
    expect(sound.subarray(0, 4).toString()).toBe('RIFF');
    expect(sound.subarray(44)).toEqual(PCM);
    expect(fake.got()[0]).toMatchObject({ session: { voice: 'rex', tools: [] } });
    expect(fake.got()[1]).toMatchObject({ item: { content: [{ type: 'output_text', text: 'Nine refunds.' }] } });
    expect(cents).toHaveLength(1);
    await vi.waitFor(() => expect(fake.connections[0]?.socket.readyState).toBe(3));
  });
});

it('knows a voice for every model, and which providers a browser can reach', () => {
  for (const { model } of VOICE_MODELS) expect(voicesOf(model)[0]).not.toBe('Default');
  expect(voicesOf('elevenlabs/realtime-v1-mini')).toEqual(['Default']);
  expect([...new Set(VOICE_MODELS.map(({ provider }) => provider))].filter(isDirect)).toEqual(['openai']);
});
