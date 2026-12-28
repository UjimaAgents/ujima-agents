import { rm } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ConversationService, SettingsService, answerDecider, createDecisions, volunteerDecider } from '@ujima/orchestrator';
import { MessageSchema } from '@ujima/shared';
import { createOnboardedFixture } from './helpers/create-onboarded-fixture.js';

const MODEL = '~typesafe/jev-latest';
const decider = { provider: 'openrouter', model: MODEL };

type Question = { instructions: string };
type Decision = { model: string; state: { newest_message: { text: string } }; questions: Record<string, Question> };

describe('decisions about who answers', () => {
  const folders: string[] = [];
  const asked: Decision[] = [];
  /** The chance for each agent by name, or the reply of OpenRouter when it does not decide. */
  let reply: Record<string, number> | (() => Response | Promise<Response>);

  beforeEach(() => {
    asked.length = 0;
    vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
      const decision = JSON.parse(String(init.body)) as Decision;
      asked.push(decision);
      if (typeof reply === 'function') return reply();
      const chances = reply;
      const answers = Object.entries(decision.questions).map(([key, { instructions }]) => {
        // "+" is the chance that the message starts larger work.
        const name = Object.keys(chances).find((agent) =>
          instructions.includes(agent === '+' ? 'start larger work' : `Should ${agent} (`));
        return [key, { type: 'noul', noul: chances[name ?? ''] ?? 0 }];
      });
      return Response.json({ answers: Object.fromEntries(answers) });
    });
  });
  afterEach(async () => {
    vi.unstubAllGlobals();
    await Promise.all(folders.splice(0).map((folder) => rm(folder, { recursive: true, force: true })));
  });

  async function team(keys: Record<string, string> = { openrouter: 'test-key' }) {
    const fixture = await createOnboardedFixture({ agentNames: ['Ana', 'Ben', 'Cleo'] });
    folders.push(fixture.archiveRoot);
    const { repo, organizationId, ownerId, teamStore } = fixture;
    const settings = new SettingsService(repo, teamStore);
    settings.upsertProviders(organizationId, keys);
    const woken: string[] = [];
    const events: string[] = [];
    const name = (id: string) => repo.getMember(organizationId, id)!.name;
    const id = (agent: string) => repo.listMembers(organizationId).find((member) => member.name === agent)!.id;
    const decisions = createDecisions(repo, teamStore);
    const conversations = new ConversationService(
      repo,
      { emit: (event) => void events.push(event) },
      {
        decide: answerDecider(repo, teamStore, decisions),
        volunteers: volunteerDecider(repo, teamStore, decisions),
        onMemberAlerted: ({ memberId }) => void woken.push(name(memberId)),
      },
    );
    const say = async (senderId: string, content: string, parentMessageId?: string) => {
      woken.length = 0;
      const kind = senderId === ownerId ? 'human' : 'agent';
      const message = conversations.publishMessage(
        MessageSchema.parse({
          id: randomUUID(), organizationId, threadId: 'general', channelId: 'general', senderId, content, parentMessageId,
          senderKind: kind, kind, createdAt: new Date().toISOString(),
        }),
      );
      await vi.waitFor(() => expect(events.length).toBeGreaterThan(0));
      await new Promise((resolve) => setTimeout(resolve, 20));
      const takenBy = repo.getMessage(organizationId, message.id)?.metadata?.takenBy;
      return { woken: [...woken].sort(), takenBy: takenBy && { ...takenBy, memberIds: takenBy.memberIds.map(name).sort() } };
    };
    return { ...fixture, settings, say, id };
  }

  it('wakes every agent for a person while no provider can decide', async () => {
    const { say, ownerId, id } = await team({});
    expect(await say(ownerId, 'The header is broken')).toEqual({ woken: ['Ana', 'Ben', 'Cleo'], takenBy: undefined });
    expect((await say(id('Ana'), 'The header needs a test')).woken).toEqual([]);
    expect(asked).toEqual([]);
  });

  it('wakes only the agents that fit, and says who they are', async () => {
    const { say, ownerId } = await team();
    reply = { Ana: 0.9, Ben: 0.2, Cleo: 0.6 };
    expect(await say(ownerId, 'The header is broken')).toEqual({
      woken: ['Ana', 'Cleo'],
      takenBy: { memberIds: ['Ana', 'Cleo'] },
    });
    expect(asked).toHaveLength(1);
    expect(asked[0]).toMatchObject({ model: MODEL, state: { newest_message: { text: 'The header is broken' } } });
  });

  it('stops agents that keep waking each other, until a person writes', async () => {
    const { say, id, ownerId } = await team();
    reply = { Ana: 1, Ben: 1 };
    await say(ownerId, 'The header is broken');
    const woken: string[] = [];
    for (const agent of ['Ana', 'Ben', 'Ana', 'Ben', 'Ana']) woken.push(...(await say(id(agent), 'Please check it once more')).woken);
    expect(woken).toEqual(['Ben', 'Ana', 'Ben', 'Ana']);
    expect((await say(id('Ana'), '@Ben please check it')).woken).toEqual(['Ben']);
    await say(ownerId, 'Go on');
    expect((await say(id('Ana'), 'Please check it once more')).woken).toEqual(['Ben']);
  });

  it('gives a person the best agent when no agent fits well', async () => {
    const { say, ownerId } = await team();
    reply = { Ana: 0.1, Ben: 0.3, Cleo: 0.2 };
    expect((await say(ownerId, 'Hm')).woken).toEqual(['Ben']);
  });

  it('gives the message to who spoke last, or else to the lead, when every agent is a clear no', async () => {
    const { say, ownerId, id, repo, organizationId } = await team();
    const organization = repo.getOrganization(organizationId)!;
    repo.saveOrganization({ ...organization, organizationChart: { reportsTo: { [id('Ana')]: id('Cleo'), [id('Ben')]: id('Cleo') } } });
    reply = { Ana: 0.05 };
    expect((await say(ownerId, 'heyy')).woken).toEqual(['Cleo']);
    expect(asked[0]?.state).toMatchObject({ lead: 'Cleo' });
    await say(id('Ben'), 'Morning!');
    expect((await say(ownerId, 'I see')).woken).toEqual(['Ben']);
  });

  it('sends a nudge to the agents that stayed silent, and a repeated request to all that were asked', async () => {
    const { say, ownerId, id } = await team();
    await say(ownerId, 'everyone should laugh at my message');
    reply = {};
    await say(id('Ben'), 'Haha');
    asked.length = 0;
    expect((await say(ownerId, '????')).woken).toEqual(['Ana', 'Cleo']);
    expect((await say(ownerId, 'hmmmm laugh again?')).woken).toEqual(['Ana', 'Ben', 'Cleo']);
    expect(asked).toHaveLength(0);
    reply = { Ben: 0.9 };
    for (const other of ['do not laugh again', 'sing again']) expect((await say(ownerId, other)).woken).toEqual(['Ben']);
    expect(asked[0]?.state).toMatchObject({
      earlier_messages: expect.arrayContaining([
        expect.objectContaining({ text: 'everyone should laugh at my message', asked: ['Ana', 'Ben', 'Cleo'], no_answer_yet: ['Ana', 'Cleo'] }),
      ]),
    });
  });

  it('keeps a direct follow-up with the agent the person just called', async () => {
    const { say, ownerId, id, repo, organizationId } = await team();
    reply = { Ana: 0.9 };
    expect((await say(ownerId, 'ben?')).woken).toEqual(['Ben']);
    expect(asked).toHaveLength(0);
    const call = repo.getLatestHumanMessageInThread(organizationId, 'general')!;
    await say(id('Ben'), 'Here, what’s up?', call.id);
    asked.length = 0;
    expect((await say(ownerId, 'you have been quiet?')).woken).toEqual(['Ben']);
    expect(asked).toHaveLength(0);
    expect((await say(ownerId, 'Everyone should respond!')).woken).toEqual(['Ana', 'Ben', 'Cleo']);
    expect(asked).toHaveLength(0);
    expect((await say(ownerId, 'The header is broken')).woken).toEqual(['Ana']);
    expect(asked[0]?.state).toMatchObject({
      earlier_messages: expect.arrayContaining([expect.objectContaining({ from: 'Ben (agent)', replied_to: expect.any(String) })]),
    });
  });

  it('routes requests to the whole group independently of the requested action', async () => {
    const { say, ownerId } = await team();
    reply = { Ben: 0.9 };
    for (const request of [
      'everyone should laugh at my message',
      'Each of you, please share your take',
      'Can everyone react with 🎉?',
      'Everybody reply with one word',
    ]) {
      expect((await say(ownerId, request)).woken).toEqual(['Ana', 'Ben', 'Cleo']);
    }
    expect(asked).toHaveLength(0);

    for (const other of ['Everyone should reply except Ana', 'Everyone should not respond', 'Everyone already laughed']) {
      expect((await say(ownerId, other)).woken).toEqual(['Ben']);
    }
    expect(asked).toHaveLength(3);
  });

  it('does not ask a model when the message names an agent', async () => {
    const { say, ownerId } = await team();
    expect((await say(ownerId, '@Ben please look')).woken).toEqual(['Ben']);
    expect(asked).toEqual([]);
    expect((await say(ownerId, 'Hey Ben, the header is broken')).woken).toEqual(['Ben']);
    expect((await say(ownerId, 'ben\n\nwhy is it slow')).woken).toEqual(['Ben']);
    expect(asked).toEqual([]);
    // Two names, a group or a remark about an agent stay with the model.
    reply = { Ana: 0.9 };
    for (const other of ['Hey Ben, work with Cleo on it', 'Ben and the team should look', "Ben's fix broke the header"]) {
      expect((await say(ownerId, other)).woken).toEqual(['Ana']);
    }
    expect(asked).toHaveLength(3);
  });

  it.each([
    ['no credit', () => new Response('', { status: 402 }), 'OpenRouter has no credit left.'],
    ['no reply', () => Promise.reject(new DOMException('late', 'TimeoutError')), 'OpenRouter did not reply in time.'],
    [
      'a refusal',
      () => Response.json({ answers: { q0: { type: 'refusal' } } }),
      'The model that decides gave no answer. Choose another one in Settings → Providers.',
    ],
  ])('wakes every agent for a person on %s, and says why', async (_case, failure, problem) => {
    const { say, ownerId, id } = await team();
    reply = failure;
    expect(await say(ownerId, 'The header is broken')).toEqual({
      woken: ['Ana', 'Ben', 'Cleo'],
      takenBy: { memberIds: ['Ana', 'Ben', 'Cleo'], problem },
    });
    expect((await say(id('Ana'), 'The header needs a test')).woken).toEqual([]);
  });

  it('lets every idle agent read a message that starts larger work, only in a channel that allows it', async () => {
    const { say, ownerId, settings, organizationId, repo, id } = await team();
    reply = { Ana: 0.9, '+': 0.9 };
    expect((await say(ownerId, 'We start the sprint today')).woken).toEqual(['Ana']);
    expect((await say(ownerId, '@Ana start the sprint')).woken).toEqual(['Ana']);
    expect(asked).toHaveLength(1);

    settings.updateChannel({ organizationId, channelId: 'general', volunteers: true });
    // One request carries who answers and whether work starts.
    expect(await say(ownerId, 'We start the sprint today')).toEqual({
      woken: ['Ana', 'Ben', 'Cleo'],
      takenBy: { memberIds: ['Ana', 'Ben', 'Cleo'], volunteerIds: [id('Ben'), id('Cleo')] },
    });
    expect(asked).toHaveLength(2);
    expect((await say(ownerId, '@Ana start the sprint')).woken).toEqual(['Ana', 'Ben', 'Cleo']);
    reply = { Ana: 0.9, '+': 0.1 };
    expect((await say(ownerId, 'Thanks, that looks good')).woken).toEqual(['Ana']);
    // The switch survives a save of the channel that does not name it.
    settings.updateChannel({ organizationId, channelId: 'general', topic: 'Sprints' });
    expect(repo.getChannel(organizationId, 'general')?.volunteers).toBe(true);
    reply = () => new Response('', { status: 402 });
    expect((await say(ownerId, '@Ana start the sprint')).woken).toEqual(['Ana']);
  });

  it('lets an agent hand work on without a name, and never to itself', async () => {
    const { say, id } = await team();
    reply = { Ana: 1, Ben: 0.8, Cleo: 0.1 };
    expect((await say(id('Ana'), 'The header is done. It needs a test now.')).woken).toEqual(['Ben']);
    expect(asked[0]?.questions).toHaveProperty('q1');
    expect(asked[0]?.questions).not.toHaveProperty('q2');
    reply = { Ben: 0.3 };
    expect(await say(id('Ana'), 'I fixed the header.')).toEqual({ woken: [], takenBy: undefined });
  });

  it('saves only a model that decides, and leaves the choice of Ujima automatic', async () => {
    const { settings, organizationId, teamStore } = await team();
    const other = { provider: 'openrouter', model: 'lab/decider' };
    const model = () => teamStore.getTeam(organizationId)?.config.policies.decider;
    reply = () => new Response('', { status: 402 });
    await expect(settings.updatePolicies({ organizationId, decider: other })).rejects.toThrow('no credit left');
    expect(model()).toBeUndefined();
    reply = { Ben: 1 };
    await settings.updatePolicies({ organizationId, decider: other });
    expect(model()).toEqual(other);
    await settings.updatePolicies({ organizationId, decider });
    expect(model()).toBeUndefined();
  });

  it('lets a chat model of any other provider decide', async () => {
    const { settings, organizationId, say, ownerId } = await team();
    settings.upsertProviders(organizationId, { mistral: 'test-key' });
    let text = 'I think about it. {"Ana": 0.1, "Ben": 0.9, "Cleo": 0.2}';
    vi.stubGlobal('fetch', async (url: string | URL) => {
      expect(String(url)).toBe('https://api.mistral.ai/v1/chat/completions');
      return Response.json({ choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: text } }] });
    });
    await settings.updatePolicies({ organizationId, decider: { provider: 'mistral', model: 'mistral-small-4' } });
    expect(await say(ownerId, 'The header is broken')).toEqual({ woken: ['Ben'], takenBy: { memberIds: ['Ben'] } });
    text = 'Ben should do it.';
    expect((await say(ownerId, 'The footer is broken')).takenBy?.problem).toBe(
      'The model that decides gave no answer. Choose another one in Settings → Providers.',
    );
  });

  it('uses the model that OpenAI made for decisions', async () => {
    const { settings, organizationId, say, ownerId } = await team();
    settings.upsertProviders(organizationId, { openai: 'test-key' });
    vi.stubGlobal('fetch', async (url: string | URL, init: RequestInit) => {
      expect(String(url)).toBe('https://api.openai.com/v1/decisions');
      const { questions } = JSON.parse(String(init.body)) as { questions: { type: string; instructions: string }[] };
      return Response.json({
        answers: questions.map(({ type, instructions }) => ({ type, probability: instructions.includes('Should Cleo') ? 0.9 : 0.1 })),
      });
    });
    await settings.updatePolicies({ organizationId, decider: { provider: 'openai', model: 'gpt-6-luna' } });
    expect(await say(ownerId, 'The header is broken')).toEqual({ woken: ['Cleo'], takenBy: { memberIds: ['Cleo'] } });
  });

  it('says when the provider is not connected', async () => {
    const { settings, organizationId } = await team();
    await expect(
      settings.updatePolicies({ organizationId, decider: { provider: 'xai', model: 'grok-4-fast' } }),
    ).rejects.toThrow('xAI is not connected.');
  });

  it('lists only models that can decide', async () => {
    const { settings, organizationId } = await team();
    vi.stubGlobal('fetch', async (url: string) =>
      Response.json({
        data: String(url).endsWith('?output_modalities=decisions')
          ? [
              { id: MODEL, name: 'TypeSafe: Jev Latest', endpoints: ['/api/v1/decisions'], pricing: { prompt: '0.000000021' } },
              { id: 'lab/extracts', endpoints: ['/api/alpha/extractions'] },
            ]
          : [],
      }),
    );
    expect(await settings.decisionModels(organizationId)).toMatchObject({
      decider,
      models: [{ id: MODEL, name: 'TypeSafe: Jev Latest', inputPrice: 0.021 }],
    });
  });
});
