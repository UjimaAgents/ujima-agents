import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { CallSettingsResponse, CallStartResponse } from '@ujima/api-schema';
import { createApiServices, createTeamStore } from '@ujima/orchestrator';
import { Repository, createBufferLogger, createRuntimeHost } from '@ujima/runtime-core';
import type { Call, Message } from '@ujima/shared';
import type { LanguageModel } from 'ai';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTransport } from '../src/transport/server.js';
import { makeScriptedModel, textParts, toolCallParts, untilAborted } from './helpers/mock-language-models.js';
import { fromAgent, startVoiceProvider } from './helpers/voice-provider.js';

const TOKEN = 'a'.repeat(64);
const KEY = 'sk-secret-key';

describe('calls', () => {
  const cleanUps: (() => unknown)[] = [];
  // Nothing may leave this computer.
  beforeEach(() => {
    const real = fetch;
    vi.stubGlobal('fetch', async (input: Request | URL | string, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      if (url.startsWith('http://127.0.0.1:')) return real(input, init);
      throw new Error(`No request to ${url} in a test.`);
    });
  });
  afterEach(async () => {
    for (const cleanUp of cleanUps.splice(0).reverse()) await cleanUp();
    vi.unstubAllGlobals();
  });

  /** A daemon with agents whose models are scripted, and a voice provider on this computer. */
  async function team({ models = {}, kind = 'openai', chosen = kind !== 'mistral' }: { models?: Record<string, LanguageModel>; kind?: string; chosen?: boolean } = {}) {
    const homeDir = await mkdtemp(join(tmpdir(), 'ujima-calls-'));
    cleanUps.push(() => rm(homeDir, { recursive: true, force: true }));
    const provider = await startVoiceProvider();
    cleanUps.push(() => provider.stop());
    const host = await createRuntimeHost({ homeDir, logger: createBufferLogger() });
    cleanUps.push(() => host.shutdown());
    const repo = new Repository(host.db.raw);
    Object.assign(repo, { getPluginInstallBySourceUrl: () => ({}) });
    const events: { event: string; payload: Record<string, unknown> }[] = [];
    const transport = createTransport({
      host, token: TOKEN, logger: createBufferLogger(), bindHost: '127.0.0.1', port: 0,
      apiServices: {
        repo,
        buildServices: (realtime) =>
          createApiServices({
            repo, teamStore: createTeamStore(), workspaces: host.workspaces, archiveRoot: homeDir,
            realtime: {
              emit: (event, payload) => {
                realtime.emit(event, payload);
                events.push({ event, payload: structuredClone(payload) });
              },
            },
            permissions: host.permissions,
            buildPermissionContext: ({ memberId, toolId, permissionToolName = toolId, permissionMcpId = toolId, input, runId }) => ({
              agent: { id: memberId, permissions: { allowed_tools: [permissionToolName], blocked_tools: [] } },
              mcp: { id: permissionMcpId }, toolName: permissionToolName, args: input, taskId: runId, sessionId: runId,
            }),
            spiritModelResolver: ({ memberId }) => {
              const model = models[repo.getMember(organizationId, memberId)!.name];
              if (!model) throw new Error(`no scripted model for ${memberId}`);
              return model;
            },
          }),
      },
    });
    await transport.listen();
    cleanUps.push(() => transport.close());

    let session = '';
    /** Everything that the page can see. */
    const seen: string[] = [];
    const api = async <T>(method: string, path: string, body?: object) => {
      const response = await fetch(`${transport.url}/api${path}`, {
        method,
        headers: { authorization: `Bearer ${TOKEN}`, 'x-ujima-session': session, ...(body ? { 'content-type': 'application/json' } : {}) },
        body: body && JSON.stringify(body),
      });
      const text = await response.text();
      seen.push(text);
      const json = response.headers.get('content-type')?.includes('json');
      return { status: response.status, text, body: (json ? JSON.parse(text) : undefined) as T };
    };
    /** Gives the answer as it comes, for sound. */
    const open = (path: string) =>
      fetch(`${transport.url}/api${path}?organizationId=${organizationId}`, { headers: { authorization: `Bearer ${TOKEN}`, 'x-ujima-session': session } });
    const role = { title: 'Support Lead', instructions: 'You look after refunds.', provider: kind, model: 'some-model', workspaceScopes: ['.'], tools: ['filesystem', 'shell'], channels: ['general'] };
    const onboarded = await api<{ organization: { id: string }; sessionToken: string; members: { id: string; name: string; kind: string }[] }>('POST', '/onboarding', {
      organizationName: 'Tidewater', ownerName: 'Mara', ownerEmail: 'mara@tidewater.example', ownerPassword: 'correct horse battery staple',
      workspaceRoot: homeDir, providerKeys: { [kind]: KEY, mistral: KEY },
      team: {
        channels: [{ name: 'general', kind: 'general', topic: 'General' }],
        roles: [{ name: 'support', ...role }],
        agents: ['Ines', 'Kofi'].map((name) => ({ name, roleName: 'support', personalityName: 'direct' })),
        providers: Object.fromEntries([kind, 'mistral'].map((name) => [name, { kind: name, baseUrl: provider.baseUrl }])),
      },
    });
    expect(onboarded.status, onboarded.text).toBe(200);
    const organizationId = onboarded.body.organization.id;
    session = onboarded.body.sessionToken;
    const members = repo.listMembers(organizationId);
    const id = (name: string) => members.find((member) => member.name === name)!.id;
    const policies = async (body: object) => {
      const { status, text } = await api('PATCH', `/orgs/${organizationId}/policies`, { organizationId, ...body });
      expect(status, text).toBe(200);
    };
    if (chosen) await policies({ voiceModel: { provider: kind, model: kind === 'openai' ? 'gpt-live-1.2' : 'grok-voice-latest' } });

    const shown = () => events.filter(({ event }) => event === 'call:updated').at(-1)?.payload.call as Call;
    const messages = (threadId: string) => repo.listMessages(organizationId, threadId, undefined, 50).data;
    const tryStart = (who: { agentId?: string; channelId?: string }) =>
      api<CallStartResponse>('POST', '/calls', { organizationId, ...(kind === 'openai' ? { offer: 'my offer' } : {}), ...who });
    const start = async (who: { agentId?: string; channelId?: string }) => {
      const reply = await tryStart(who);
      expect(reply.status, reply.text).toBe(200);
      await vi.waitFor(() => expect(provider.connected()).toBe(true));
      return reply;
    };
    const record = (threadId: string) => messages(threadId).find(({ metadata }) => metadata?.call)?.metadata?.call;
    return { api, open, provider, repo, organizationId, id, events, seen, shown, messages, tryStart, start, record, policies };
  }

  const heardLive = (delta: string) => ({ type: 'session.input_transcript.delta', delta });
  const saidLive = (delta: string) => ({ type: 'session.output_transcript.delta', delta });
  const wordsIn = (transcript: string) => ({ type: 'conversation.item.input_audio_transcription.completed', transcript });

  it('talks with one agent, saves what was said and never gives the key away', async () => {
    const { api, provider, organizationId, id, events, seen, shown, start, record } = await team();
    const { body } = await start({ agentId: id('Ines') });
    expect(body.answer).toBe('live answer');

    const created = provider.requests.find(({ path }) => path === '/v1/live/sessions')!;
    expect(created.authorization).toBe(`Bearer ${KEY}`);
    const { session, transport } = JSON.parse(created.body);
    expect(transport).toEqual({ type: 'webrtc', sdp: 'my offer' });
    expect(session.instructions).toContain('You are Ines, Support Lead.');
    expect(session.instructions).toContain('You look after refunds.');
    // The voice knows what its work can do, so that it never says that it cannot.
    expect(session.instructions).toMatch(/`hand_over_work`.*Your work has these tools: .*shell/);

    provider.send(heardLive('Hello'));
    provider.send(heardLive(' Ines.'));
    provider.send(saidLive('Hi Mara.'));
    await vi.waitFor(() => expect(shown()).toMatchObject({ lines: [{ text: 'Hello Ines.' }, { memberId: id('Ines'), text: 'Hi Mara.' }] }));

    expect((await api('POST', `/calls/${body.call.id}/end`, { organizationId })).status).toBe(204);
    await vi.waitFor(() => expect(provider.sent('session.close')).toHaveLength(1));
    expect(shown().ended).toMatchObject({ id: body.call.id });
    expect(record(body.call.threadId)).toMatchObject({
      agentId: id('Ines'),
      personId: id('Mara'),
      cents: expect.any(Number),
      lines: [{ memberId: id('Mara'), text: 'Hello Ines.' }, { memberId: id('Ines'), text: 'Hi Mara.' }],
    });
    expect(record(body.call.threadId)?.problem).toBeUndefined();
    expect((await api('GET', `/calls/${body.call.id}?organizationId=${organizationId}`)).status).toBe(404);
    expect(JSON.stringify([seen, events])).not.toContain(KEY);
  });

  it('needs a key, and says it in words when the provider refuses', async () => {
    const without = await team({ kind: 'mistral' });
    const { body: settings } = await without.api<CallSettingsResponse>('GET', `/calls/settings?organizationId=${without.organizationId}`);
    expect(settings.current).toBeUndefined();
    expect(settings.offers.map(({ maker }) => maker)).toEqual(['OpenAI', 'Google Gemini', 'Meta', 'xAI', 'Zhipu AI', 'OpenRouter', 'Vercel AI Gateway']);
    expect((await without.tryStart({ agentId: without.id('Ines') })).body).toMatchObject({ message: 'Your provider has no voice for calls. Connect one in Settings → Providers → Voice.' });
    expect(without.provider.requests).toEqual([]);

    const { provider, tryStart, id, shown } = await team();
    provider.refuse = 401;
    const refused = await tryStart({ agentId: id('Ines') });
    expect(refused.status).toBe(400);
    expect(refused.body).toMatchObject({ message: expect.stringMatching(/OpenAI rejected the API key/) });
    // The key works, but may not do this.
    provider.refuse = 403;
    expect((await tryStart({ agentId: id('Ines') })).body).toMatchObject({ message: expect.stringMatching(/^OpenAI does not allow this call/) });
    expect(shown()).toBeUndefined();
  });

  it('hands work to the agent in the chat and says the result', async () => {
    const { model } = makeScriptedModel([textParts('**48190** and 48204 ran twice.')]);
    const { provider, id, start, messages, shown } = await team({ models: { Ines: model } });
    const { call } = (await start({ agentId: id('Ines') })).body;
    provider.send(heardLive('Can you check the refunds'));
    provider.send({ type: 'session.delegation.created', delegation: { id: 'work_1' } });
    // The last words come after the voice hands the work over.
    provider.send(heardLive(' of this week?'));
    await vi.waitFor(() => expect(provider.sent('session.commentary.append')).toEqual([
      expect.objectContaining({ delegation_id: 'work_1', content: '48190 and 48204 ran twice.' }),
    ]), 5_000);
    expect(messages(call.threadId).map(({ senderId, content }) => [senderId, content])).toEqual([
      [id('Mara'), 'Can you check the refunds of this week?'],
      [id('Ines'), '**48190** and 48204 ran twice.'],
    ]);
    await vi.waitFor(() => expect(shown().working).toEqual([]));
  });

  it('waits for the button when a step needs approval, also after a spoken yes', async () => {
    const { model } = makeScriptedModel([
      toolCallParts('call_1', 'shell', { command: 'echo live', cwd: '.' }),
      textParts('It is live.'),
    ]);
    const { api, provider, repo, organizationId, id, start, messages, policies } = await team({ models: { Ines: model } });
    await policies({ shellApprovalMode: 'always_review' });
    const { call } = (await start({ agentId: id('Ines') })).body;
    provider.send(heardLive('Put it live.'));
    provider.send({ type: 'session.delegation.created', delegation: { id: 'work_1' } });
    await vi.waitFor(() => expect(repo.listPendingApprovals(organizationId), JSON.stringify(provider.events)).toHaveLength(1), 5_000);
    const spoken = () => provider.sent('session.commentary.append').map(({ content }) => content);
    await vi.waitFor(() => expect(spoken()).toEqual([expect.stringMatching(/approval for this: running a command\..*press a button/)]));

    provider.send(heardLive('Yes, do it.'));
    provider.send({ type: 'session.delegation.created', delegation: { id: 'work_2' } });
    await vi.waitFor(() => expect(spoken()).toHaveLength(2), 5_000);
    const [approval] = repo.listPendingApprovals(organizationId);
    expect(approval?.status).toBe('pending');
    expect(messages(call.threadId).filter(({ senderId }) => senderId === id('Mara'))).toHaveLength(1);

    await api('POST', `/approvals/${approval!.id}/resolve`, { organizationId, resolution: 'allow_once' });
    await vi.waitFor(() => expect(provider.sent('session.commentary.append').at(-1)).toMatchObject({ delegation_id: 'work_1', content: 'It is live.' }), 5_000);
  });

  it('tells the voice what the agent does, and brings a change to the work that goes on', async () => {
    let goOn = () => {};
    const { model, prompts } = makeScriptedModel([
      [...textParts('I found **40** crashes so far.').slice(0, -1), ...toolCallParts('call_1', 'ls', { path: '.' })],
      async () => {
        await new Promise<void>((resolve) => (goOn = resolve));
        return toolCallParts('call_2', 'ls', { path: '.' });
      },
      textParts('It was 90 in three months.'),
    ]);
    const { provider, id, start, messages } = await team({ models: { Ines: model } });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'], shouldAdvanceTime: true });
    cleanUps.push(() => vi.useRealTimers());
    const { call } = (await start({ agentId: id('Ines') })).body;
    provider.send(heardLive('Count the crashes of today.'));
    provider.send({ type: 'session.delegation.created', delegation: { id: 'work_1' } });
    const notes = () => provider.sent('session.thinking.append').map(({ content }) => content).join('\n');
    const spoken = () => provider.sent('session.commentary.append').map(({ content, delegation_id: task }) => [task, content]);
    await vi.waitFor(() => expect(notes()).toContain('looking at the files'), 8_000);
    expect(notes()).toContain('wrote in the chat: I found 40 crashes so far.');
    // Nobody hears about it before a long silence, and then only once.
    expect(spoken()).toEqual([]);
    vi.advanceTimersByTime(25_000);
    await vi.waitFor(() => expect(spoken()).toEqual([[null, expect.stringContaining('I am still at it.')]]));
    vi.advanceTimersByTime(40_000);
    expect(spoken()).toHaveLength(1);

    provider.send(heardLive('Not today, the last three months.'));
    provider.send({ type: 'session.delegation.created', delegation: { id: 'work_2' } });
    await vi.waitFor(() => expect(messages(call.threadId).at(-1)?.content).toBe('Not today, the last three months.'), 5_000);
    goOn();
    await vi.waitFor(() => expect(spoken().slice(1)).toEqual([['work_1', 'It was 90 in three months.']]), 5_000);
    expect(JSON.stringify(prompts[1])).not.toContain('the last three months');
    expect(JSON.stringify(prompts[2])).toContain('the last three months');
  });

  it('ends cleanly when the connection breaks', async () => {
    const { provider, id, start, shown, record } = await team();
    const { call } = (await start({ agentId: id('Ines') })).body;
    provider.send(heardLive('Hello?'));
    await vi.waitFor(() => expect(shown()?.lines.at(-1)?.text).toBe('Hello?'));
    provider.drop();
    await vi.waitFor(() => expect(shown().ended).toMatchObject({ problem: 'The connection broke.' }));
    expect(record(call.threadId)).toMatchObject({ problem: 'The connection broke.', lines: [{ text: 'Hello?' }] });
  });

  it('ends when the page is gone, because it cannot say so', async () => {
    const { api, provider, organizationId, id, shown, tryStart } = await team();
    // The clock also goes on by itself, because requests need it.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'], shouldAdvanceTime: true });
    cleanUps.push(() => vi.useRealTimers());
    const { call } = (await tryStart({ agentId: id('Ines') })).body;
    vi.advanceTimersByTime(80_000);
    expect((await api('GET', `/calls/${call.id}?organizationId=${organizationId}`)).status).toBe(200);
    vi.advanceTimersByTime(80_000);
    expect(shown()?.ended).toBeUndefined();
    vi.advanceTimersByTime(11_000);
    expect(shown().ended).toMatchObject({ problem: 'The page was closed.' });
    vi.useRealTimers();
    await vi.waitFor(() => expect(provider.sent('session.close')).toHaveLength(1));
  });

  it('works with the Realtime model too', async () => {
    const { model } = makeScriptedModel([textParts('Nine refunds.')]);
    const { provider, id, start, messages, policies, record, api, organizationId } = await team({ models: { Ines: model } });
    await policies({ voiceModel: { provider: 'openai', model: 'gpt-realtime-2.1-mini' }, voices: { [id('Ines')]: 'Verse' } });
    const { body } = await start({ agentId: id('Ines') });
    expect(body.answer).toBe('realtime answer');
    const created = provider.requests.find(({ path }) => path === '/v1/realtime/calls')!.body;
    expect(created).toContain('"voice":"verse"');
    provider.send({ type: 'input_audio_buffer.speech_started' });
    provider.send({ type: 'response.created' });
    provider.send({ type: 'response.output_audio_transcript.delta', delta: 'One moment.' });
    provider.send(wordsIn('How many refunds?'));
    provider.send({ type: 'response.function_call_arguments.done', call_id: 'work_1', name: 'hand_over_work', arguments: '{"request":"Count the refunds of today."}' });
    provider.send({ type: 'response.done', response: { usage: { input_token_details: { audio_tokens: 1000 }, output_token_details: { audio_tokens: 1000 } } } });
    await vi.waitFor(() => expect(provider.sent('conversation.item.create').at(-1)?.item).toEqual({ type: 'function_call_output', call_id: 'work_1', output: 'Nine refunds.' }), 5_000);
    expect(messages(body.call.threadId)[0]?.content).toBe('Count the refunds of today.');
    await api('POST', `/calls/${body.call.id}/end`, { organizationId });
    await vi.waitFor(() => expect(provider.requests.map(({ path }) => path)).toContain('/v1/realtime/calls/rtc_1/hangup'));
    // The words of the person come late, and still stand before the answer.
    expect(record(body.call.threadId)).toMatchObject({ cents: 3, lines: [{ text: 'How many refunds?' }, { text: 'One moment.' }] });
  });

  it('starts no call before somebody chose the model, because it costs money', async () => {
    const { api, provider, organizationId, id, tryStart } = await team({ chosen: false });
    const { body } = await api<CallSettingsResponse>('GET', `/calls/settings?organizationId=${organizationId}`);
    expect(body.current).toBeUndefined();
    expect(body.models[0]).toMatchObject({ model: 'gpt-live-1.2', centsPerMinute: 5 });
    const { status, text } = await tryStart({ agentId: id('Ines') });
    expect(status).toBe(400);
    expect(text).toContain('Choose a voice model first');
    expect(provider.requests.filter(({ path }) => path.includes('live'))).toEqual([]);
  });

  it('returns only the selected voice for a call and the full picker when there is no selection', async () => {
    const { api, provider, organizationId } = await team();
    provider.models = ['gpt-live-1.2', 'gpt-realtime-3'];
    const route = '/calls/settings?forCall=1&organizationId=';
    const { body } = await api<CallSettingsResponse>('GET', route + organizationId);
    expect(body.current?.model).toBe('gpt-live-1.2');
    expect(body.models).toEqual([body.current]);
    const other = await team({ chosen: false });
    const picker = await other.api<CallSettingsResponse>('GET', route + other.organizationId);
    expect(picker.body.current).toBeUndefined();
    expect(picker.body.offers.length).toBeGreaterThan(1);
  });

  it('keeps the chosen model when the provider gives no list', async () => {
    const { api, organizationId, policies } = await team();
    await policies({ voiceModel: { provider: 'openai', model: 'gpt-live-2' } });
    const { body } = await api<CallSettingsResponse>('GET', `/calls/settings?organizationId=${organizationId}`);
    expect(body.current).toMatchObject({ model: 'gpt-live-2' });
    expect(body.models.map(({ model }) => model)).toEqual(['gpt-live-1.2', 'gpt-realtime-2.1-mini', 'gpt-live-2']);
  });

  it('offers the live models that the provider lists today', async () => {
    const { api, provider, organizationId, id, policies, start } = await team();
    const settings = async () => (await api<CallSettingsResponse>('GET', `/calls/settings?organizationId=${organizationId}`)).body;
    provider.models = ['gpt-6.3-astra', 'gpt-realtime-3-2027-01-05', 'gpt-realtime-3', 'gpt-live-transcribe', 'gpt-live-2', 'gpt-realtime-translate', 'gpt-live-1.2', 'gpt-4o-mini-tts'];
    const { current, models } = await settings();
    // The one that Ujima knows as the best comes first, then the newest names.
    expect(models.map(({ model }) => model)).toEqual(['gpt-live-1.2', 'gpt-realtime-3', 'gpt-live-2']);
    expect(current).toEqual({ provider: 'openai', model: 'gpt-live-1.2', name: 'GPT-Live 1.2', maker: 'OpenAI', centsPerMinute: 5 });
    await policies({ voiceModel: { provider: 'openai', model: 'gpt-live-2' } });
    expect((await settings()).current).toMatchObject({ model: 'gpt-live-2' });
    await start({ agentId: id('Ines') });
    expect(provider.requests.find(({ path }) => path === '/v1/live/sessions')!.body).toContain('"model":"gpt-live-2"');
    expect(provider.requests.filter(({ path }) => path === '/v1/models')).toHaveLength(1);
  });

  it('shows what each model costs today, also one that Ujima does not know', async () => {
    const { api, provider, organizationId } = await team({ kind: 'openrouter' });
    provider.models = ['openai/gpt-live-1.2', 'fish-audio/realtime-1-mini', 'openai/gpt-realtime-9', 'somebody/new-realtime'];
    provider.prices = {
      // It is newer than the price that Ujima knows.
      'openai/gpt-live-1.2': { description: 'billed per minute of session time.', endpoints: [{ pricing: { prompt: '0.04' } }] },
      'fish-audio/realtime-1-mini': { description: 'billed per hour of session time.', endpoints: [{ pricing: { prompt: '1.2' } }] },
      'openai/gpt-realtime-9': { description: 'New.', endpoints: [{ pricing: { prompt: '0.000004', audio: '0.00001', audio_output: '0.00002' } }] },
    };
    const { body } = await api<CallSettingsResponse>('GET', `/calls/settings?organizationId=${organizationId}`);
    expect(Object.fromEntries(body.models.map(({ model, centsPerMinute, priceRises }) => [model, [centsPerMinute, priceRises]]))).toEqual({
      'openai/gpt-live-1.2': [4, undefined],
      'fish-audio/realtime-1-mini': [2, undefined],
      'openai/gpt-realtime-9': [1.8, true],
      'somebody/new-realtime': [undefined, undefined],
    });
  });

  describe('with a provider that the browser cannot reach', () => {
    const MICROPHONE = Buffer.from([1, 0, 2, 0]).toString('base64');
    const VOICE = Buffer.from([3, 0, 4, 0]);

    it('carries the sound both ways, and never gives the key away', async () => {
      const { model } = makeScriptedModel([textParts('Nine refunds.')]);
      const { api, open, provider, organizationId, id, start, seen, events, shown, messages, record } = await team({ kind: 'xai', models: { Ines: model } });
      const { body: settings } = await api<CallSettingsResponse>('GET', `/calls/settings?organizationId=${organizationId}`);
      expect(settings.current).toMatchObject({ provider: 'xai', model: 'grok-voice-latest', maker: 'xAI', relayed: true, centsPerMinute: 8 });
      expect(settings.voices).toContain('Eve');

      const { body: { call, answer } } = await start({ agentId: id('Ines') });
      expect(answer).toBeUndefined();
      expect(provider.sent('session.update')[0]).toMatchObject({ session: { voice: 'eve', instructions: expect.stringContaining('You are Ines, Support Lead.') } });
      expect((await api('POST', `/calls/${call.id}/sound`, { organizationId, sound: MICROPHONE })).status).toBe(204);
      await vi.waitFor(() => expect(provider.sent('input_audio_buffer.append')).toEqual([{ type: 'input_audio_buffer.append', audio: MICROPHONE }]));

      // The voice can start before the page listens.
      provider.send({ type: 'response.created' });
      provider.send({ type: 'response.output_audio.delta', delta: VOICE.toString('base64') });
      provider.send({ type: 'response.output_audio_transcript.delta', delta: 'Hi Mara.' });
      await vi.waitFor(() => expect(shown()?.lines.at(-1)?.text).toBe('Hi Mara.'));
      const page = await open(`/calls/${call.id}/sound`);
      expect(page.headers.get('content-type')).toBe('audio/x-ujima-call');
      provider.send({ type: 'input_audio_buffer.speech_started' });
      provider.send(wordsIn('How many refunds?'));
      provider.send({ type: 'response.function_call_arguments.done', call_id: 'work_1', arguments: '{"request":"Count the refunds."}' });
      provider.send({ type: 'response.done' });
      await vi.waitFor(() => expect(provider.sent('conversation.item.create').at(-1)?.item).toEqual({ type: 'function_call_output', call_id: 'work_1', output: 'Nine refunds.' }), 5_000);

      expect((await api('POST', `/calls/${call.id}/end`, { organizationId })).status).toBe(204);
      const sound = Buffer.from(await page.arrayBuffer());
      const parts: number[][] = [];
      for (let at = 0; at < sound.length; at += 4 + sound.readUInt32LE(at)) parts.push([...sound.subarray(at + 4, at + 4 + sound.readUInt32LE(at))]);
      expect(parts).toEqual([[0, 0], [...VOICE], []]);
      await vi.waitFor(() => expect(provider.connected()).toBe(false));
      expect(shown().cents).toBeGreaterThan(0);
      expect(record(call.threadId)).toMatchObject({ cents: expect.any(Number), lines: [{ text: 'Hi Mara.' }, { text: 'How many refunds?' }] });
      expect((await api('GET', `/calls/${call.id}/sound?organizationId=${organizationId}`)).status).toBe(404);
      expect(messages(call.threadId).filter(({ metadata }) => metadata?.call)).toHaveLength(1);
      expect(JSON.stringify([seen, events])).not.toContain(KEY);
    });

    describe('in a channel', () => {
      const channel = async (kofi = makeScriptedModel([textParts('Both have their letter.')])) => {
        const calls = await team({ kind: 'xai', models: { Kofi: kofi.model } });
        await calls.policies({ decider: { provider: 'mistral', model: 'mistral-small-4' } });
        const { call } = (await calls.start({ channelId: 'general' })).body;
        const { provider } = calls;
        const hear = (text: string, whole = true) => provider.send({ type: 'transcript.partial', text, is_final: whole, speech_final: whole });
        const asked = () => provider.sent('conversation.item.create').map(({ item }) => (item as { content?: { text: string }[] }).content?.[0]?.text.replace(/^\[.*?\] /, '')).filter(Boolean);
        const decided = () => provider.requests.filter(({ path, body }) => path.includes('/chat/completions') && body.includes('on a call with this team') && !fromAgent(body)).length;
        return { ...calls, call, hear, asked, decided };
      };

      it('lets the right agent answer by itself, in its own voice, without a run', async () => {
        const { api, open, provider, organizationId, id, call, hear, asked, shown, messages, events } = await channel();
        expect(provider.requests.at(-1)!.path).toContain('/v1/stt?');
        await api('POST', `/calls/${call.id}/sound`, { organizationId, sound: MICROPHONE });
        await vi.waitFor(() => expect(provider.sent('sound')).toEqual([{ type: 'sound', sound: MICROPHONE }]));
        // Some models write every language with Chinese marks.
        hear('Kofi，write to them。');
        await vi.waitFor(() => expect(messages('general').filter(({ senderId }) => senderId === id('Kofi'))).toMatchObject([{ content: 'I write to both today.', metadata: { onCall: true } }]), 5_000);
        expect(provider.sent('session.update')[0]).toMatchObject({ session: { voice: 'rex', instructions: expect.stringContaining('Also on this call: Ines (Support Lead).') } });
        expect(asked()).toEqual(['Mara: Kofi, write to them.\n\nAnswer Mara now, as yourself.']);
        expect(shown().lines).toMatchObject([{ text: 'Kofi, write to them.' }, { memberId: id('Kofi'), text: 'I write to both today.' }]);
        expect(events.some(({ event }) => event === 'run:started')).toBe(false);

        expect(shown().speech).toMatchObject([{ memberId: id('Kofi') }]);
        const page = await open(`/calls/${call.id}/speech/${shown().speech[0]!.id}`);
        expect(page.headers.get('content-type')).toBe('audio/wav');
        expect(Buffer.from(await page.arrayBuffer()).subarray(44).toString('base64')).toBe(provider.voice);

        // The next answer comes in the same connection, and knows only what is new.
        const connections = provider.requests.length;
        hear('Kofi, thank you.');
        await vi.waitFor(() => expect(asked().at(-1)).toBe('Mara: Kofi, thank you.\n\nAnswer Mara now, as yourself.'));
        expect(provider.requests).toHaveLength(connections);
      });

      it('gives real work to the agent, and says the result', async () => {
        const { provider, id, hear, messages } = await channel();
        provider.answer = [{ type: 'response.function_call_arguments.done', call_id: 'work_1', arguments: '{"request":"Write to both."}' }];
        hear('Kofi, write to them.');
        await vi.waitFor(() => expect(provider.sent('conversation.item.create').at(-1)?.item).toEqual({ type: 'function_call_output', call_id: 'work_1', output: 'Both have their letter.' }), 5_000);
        expect(messages('general').filter(({ senderId, content }) => senderId === id('Kofi') && content)).toMatchObject([{ content: 'Both have their letter.' }]);
      });

      it('tells the agent that works its steps, without asking it to speak', async () => {
        const { provider, hear, asked } = await channel(makeScriptedModel([toolCallParts('call_1', 'ls', { path: '.' }), untilAborted]));
        provider.answer = [{ type: 'response.function_call_arguments.done', call_id: 'work_1', arguments: '{"request":"Write to both."}' }];
        hear('Kofi, write to them.');
        await vi.waitFor(() => expect(asked().at(-1)).toContain('looking at the files'), 8_000);
        expect(provider.events.at(-1)).toMatchObject({ type: 'conversation.item.create', item: { type: 'message', role: 'user' } });
      }, 10_000);

      it('chooses who answers before the sentence is over', async () => {
        const { provider, hear, asked, decided } = await channel();
        provider.chances = { Kofi: 0.3, Ines: 0.1 };
        hear('who can write to them', false);
        await vi.waitFor(() => expect(decided()).toBe(1));
        expect(asked()).toEqual([]);
        hear('Who can write to them?');
        await vi.waitFor(() => expect(asked()).toHaveLength(1));
        expect(decided()).toBe(1);
      });

      it('stops when the person speaks, and answers later when that was only a cough', async () => {
        const { provider, hear, asked } = await channel();
        provider.chances = { Kofi: 0, Ines: 0 };
        // This answer goes on until somebody stops it.
        const { answer } = provider;
        provider.answer = [];
        provider.endless = true;
        hear('Kofi, tell me everything.');
        await vi.waitFor(() => expect(asked()).toHaveLength(1));
        await new Promise((resolve) => setTimeout(resolve, 50));
        provider.endless = false;
        provider.answer = answer;
        hear('uh', false);
        await vi.waitFor(() => expect(provider.sent('response.cancel')).toHaveLength(1));
        hear('Uh.');
        await vi.waitFor(() => expect(asked().at(-1)).toContain('Mara: Uh.'), 5_000);
      });
    });
  });

  describe('with a channel', () => {
    const channel = async (chances: Record<string, number> | number, kofi = makeScriptedModel([textParts('I write to both today.')])) => {
      const answers = { Ines: makeScriptedModel([textParts('I check it.')]), Kofi: kofi };
      const calls = await team({ models: { Ines: answers.Ines.model, Kofi: answers.Kofi.model } });
      const { provider, api, organizationId } = calls;
      provider.chances = chances;
      await calls.policies({ decider: { provider: 'mistral', model: 'mistral-small-4' } });
      const { call, answer } = (await calls.start({ channelId: 'general' })).body;
      const decisions = () => provider.requests.filter(({ path }) => path.includes('/chat/completions')).filter(({ body }) => !fromAgent(body)).length;
      const before = decisions();
      const spoken = () => calls.shown().speech.map(({ memberId, text }) => [calls.repo.getMember(organizationId, memberId)!.name, text]);
      const say = (words: string) => provider.send(wordsIn(words));
      const last = () => calls.messages('general').filter(({ senderKind, kind }: Message) => senderKind === 'human' && kind === 'human').at(-1);
      return { ...calls, call, answer, say, spoken, last, decided: () => decisions() - before, press: (name: string) => api('POST', `/calls/${call.id}/ask`, { organizationId, agentId: calls.id(name) }) };
    };

    it('lets the right agent answer in its own voice', async () => {
      const { api, provider, organizationId, id, call, answer, say, spoken, shown, last } = await channel({ Kofi: 0.9, Ines: 0.2 });
      expect(answer).toBe('realtime answer');
      expect(provider.requests.find(({ path }) => path === '/v1/realtime/calls')!.body).toContain('"create_response":false');
      say('Who can write to the two customers?');
      await vi.waitFor(() => expect(spoken()).toEqual([['Kofi', 'I write to both today.']]), 5_000);
      expect(last()).toMatchObject({ content: 'Who can write to the two customers?', metadata: { onCall: true, takenBy: { memberIds: [id('Kofi')] } } });

      const [{ id: speechId }] = shown().speech as [{ id: string }];
      const sound = await api('GET', `/calls/${call.id}/speech/${speechId}?organizationId=${organizationId}`);
      expect(sound).toMatchObject({ status: 200, text: 'sound' });
      const voice = ({ body }: { body: string }) => (JSON.parse(body) as { voice: string; input: string });
      expect(voice(provider.requests.at(-1)!)).toMatchObject({ voice: 'cedar', input: 'I write to both today.' });
      expect((await api('GET', `/calls/${call.id}/speech/other?organizationId=${organizationId}`)).status).toBe(404);
    });

    it('stays quiet when the words were for somebody else', async () => {
      const { say, spoken, shown, last, press } = await channel({ Kofi: 0.1, Ines: 0.2 });
      say('Two minutes, Jonas, I am on a call.');
      await vi.waitFor(() => expect(shown().unanswered).toEqual({ undecided: false }), 5_000);
      expect(spoken()).toEqual([]);
      expect(last()?.metadata?.takenBy).toBeUndefined();
      // It was for the team after all.
      await press('Ines');
      await vi.waitFor(() => expect(spoken()).toEqual([['Ines', 'I check it.']]), 5_000);
      expect(shown().unanswered).toBeUndefined();
    });

    it('goes on by name when no decision is made', async () => {
      const { provider, say, spoken, shown, decided } = await channel({ Kofi: 1 });
      provider.chances = 402;
      say('Who can write to them?');
      await vi.waitFor(() => expect(shown().unanswered).toEqual({ undecided: true, problem: 'Mistral has no credit left.' }), 5_000);
      expect(spoken()).toEqual([]);
      const asked = decided();
      say('Kofi, can you do it?');
      await vi.waitFor(() => expect(spoken()).toEqual([['Kofi', 'I write to both today.']]), 5_000);
      expect(decided()).toBe(asked);
      expect(shown().ended).toBeUndefined();
    });

    it('gives the next words to the agent whose face was pressed', async () => {
      const { say, spoken, shown, decided, press, id } = await channel({ Kofi: 1 });
      await press('Ines');
      expect(shown().askNext).toBe(id('Ines'));
      say('And what do you think?');
      await vi.waitFor(() => expect(spoken()).toEqual([['Ines', 'I check it.']]), 5_000);
      expect(decided()).toBe(0);
    });

    it('stops an agent at once when the person says so', async () => {
      const kofi = makeScriptedModel([toolCallParts('call_1', 'shell', { command: 'echo live', cwd: '.' }), textParts('Done.')]);
      const { say, spoken, shown, decided, repo, organizationId, policies } = await channel({ Kofi: 1 }, kofi);
      await policies({ shellApprovalMode: 'always_review' });
      say('Kofi, put it live.');
      await vi.waitFor(() => expect(repo.listPendingApprovals(organizationId)).toHaveLength(1), 5_000);
      const before = spoken();
      say('kofi, stop.');
      await vi.waitFor(() => expect(repo.listActiveRuns(organizationId)).toEqual([]), 5_000);
      await vi.waitFor(() => expect(shown().working).toEqual([]), 5_000);
      expect(spoken()).toEqual(before);
      expect(decided()).toBe(0);
    });
  });
});
