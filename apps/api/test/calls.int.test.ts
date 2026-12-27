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
import { makeScriptedModel, textParts, toolCallParts } from './helpers/mock-language-models.js';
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
  async function team({ models = {}, kind = 'openai' }: { models?: Record<string, LanguageModel>; kind?: string } = {}) {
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

    const shown = () => events.filter(({ event }) => event === 'call:updated').at(-1)?.payload.call as Call;
    const messages = (threadId: string) => repo.listMessages(organizationId, threadId, undefined, 50).data;
    const tryStart = (who: { agentId?: string; channelId?: string }) =>
      api<CallStartResponse>('POST', '/calls', { organizationId, offer: 'my offer', ...who });
    const start = async (who: { agentId?: string; channelId?: string }) => {
      const reply = await tryStart(who);
      expect(reply.status, reply.text).toBe(200);
      await vi.waitFor(() => expect(provider.connected()).toBe(true));
      return reply;
    };
    const record = (threadId: string) => messages(threadId).find(({ metadata }) => metadata?.call)?.metadata?.call;
    return { api, provider, repo, organizationId, id, events, seen, shown, messages, tryStart, start, record, policies };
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

    provider.send(heardLive('Hello'));
    provider.send(heardLive(' Ines.'));
    provider.send(saidLive('Hi Mara.'));
    await vi.waitFor(() => expect(shown()).toMatchObject({ heard: 'Hello Ines.', turn: 'agent', said: { memberId: id('Ines'), text: 'Hi Mara.' } }));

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
    expect(settings.offers.map(({ maker }) => maker)).toEqual(['OpenAI']);
    expect((await without.tryStart({ agentId: without.id('Ines') })).body).toMatchObject({ message: 'Your provider has no voice for calls. Connect one in Settings → Providers → Voice.' });
    expect(without.provider.requests).toEqual([]);

    const { provider, tryStart, id, shown } = await team();
    provider.refuse = 401;
    const refused = await tryStart({ agentId: id('Ines') });
    expect(refused.status).toBe(400);
    expect(refused.body).toMatchObject({ message: expect.stringMatching(/OpenAI/) });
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
    await vi.waitFor(() => expect(spoken()).toEqual([expect.stringContaining('press a button')]));

    provider.send(heardLive('Yes, do it.'));
    provider.send({ type: 'session.delegation.created', delegation: { id: 'work_2' } });
    await vi.waitFor(() => expect(spoken()).toHaveLength(2), 5_000);
    const [approval] = repo.listPendingApprovals(organizationId);
    expect(approval?.status).toBe('pending');
    expect(messages(call.threadId).filter(({ senderId }) => senderId === id('Mara'))).toHaveLength(1);

    await api('POST', `/approvals/${approval!.id}/resolve`, { organizationId, resolution: 'allow_once' });
    await vi.waitFor(() => expect(provider.sent('session.commentary.append').at(-1)).toMatchObject({ delegation_id: 'work_1', content: 'It is live.' }), 5_000);
  });

  it('ends cleanly when the connection breaks', async () => {
    const { provider, id, start, shown, record } = await team();
    const { call } = (await start({ agentId: id('Ines') })).body;
    provider.send(heardLive('Hello?'));
    await vi.waitFor(() => expect(shown()?.heard).toBe('Hello?'));
    provider.drop();
    await vi.waitFor(() => expect(shown().ended).toMatchObject({ problem: 'The connection broke.' }));
    expect(record(call.threadId)).toMatchObject({ problem: 'The connection broke.', lines: [{ text: 'Hello?' }] });
  });

  it('ends when the page is gone, because it cannot say so', async () => {
    const { api, provider, organizationId, id, shown, tryStart } = await team();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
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
      const { say, spoken, shown, last, press } = await channel({ Kofi: 0.1, Ines: 0.3 });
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
