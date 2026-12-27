import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import {
  AGENT_KIND,
  SocketEventNames,
  getDirectMessageThreadId,
  type Call,
  type CallLine,
  type CallRecord,
  type Member,
  type Message,
  type RunState,
  type SocketEventName,
} from '@ujima/shared';
import type { AgentTeamHandle, Decider } from '@ujima/framework';
import {
  VOICES,
  VOICE_MODELS,
  providerDisplayName,
  readAloud,
  speechCents,
  startListening,
  startVoiceCall,
  type VoiceAccount,
  type VoiceCall,
  type VoiceEvents,
} from '@ujima/llm';
import { describeRunFailure } from '../utils/error-message.js';
import { filterVisibleMessages } from '../utils/message-visibility.js';
import { requireTeam } from '../utils/require-team.js';
import type { RealtimeService } from './context.js';
import type { ConversationService } from './conversation.js';
import { NoDecisionError } from './decisions.js';
import { isStopRequest } from './interjections.js';
import { buildMessage, buildSystemMessage } from './message-factory.js';
import type { ApiRepository } from './repository-reader.js';
import type { TeamStore } from './team-store.js';
import { listProviderStatuses } from './team.js';

/** The last words can arrive after the voice hands the work over. */
const SETTLE_MS = 700;
const EARLIER_MESSAGES = 12;
/** The page asks for its call every few seconds. A page that crashed cannot end the call, and the call costs money. */
const PAGE_GONE_MS = 90_000;
/** What a voice says at once. The whole text is in the chat. */
const SPOKEN_CHARACTERS = 900;
const PRESS_A_BUTTON =
  'I need your approval before I go on. Please press a button on the screen. I cannot take a spoken yes.';

const RUN_EVENTS: ReadonlySet<SocketEventName> = new Set([
  SocketEventNames.runStarted,
  SocketEventNames.runUpdated,
  SocketEventNames.runCompleted,
]);

interface CallDeps {
  repo: ApiRepository;
  teamStore: TeamStore;
  realtime: RealtimeService;
  conversations: ConversationService;
  decide: (message: Message, agentIds: string[]) => Promise<string[] | null>;
  stopWork: (message: Message) => boolean;
}

interface LiveCall {
  organizationId: string;
  state: Call;
  voice: VoiceCall | undefined;
  account: VoiceAccount;
  lines: CallLine[];
  cents: number;
  /** The work that the voice waits for. */
  tasks: string[];
  /** The first line that is not part of a request yet. */
  handedOver: number;
  /** Messages that were read aloud, and agents with an answer in their present run. */
  read: Set<string>;
  answered: Set<string>;
  /** The last message of the person in a channel. */
  asked?: Message;
  trial: boolean;
  /** Ends the call when the page is gone. */
  gone?: ReturnType<typeof setTimeout>;
}

type VoiceModelChoice = (typeof VOICE_MODELS)[number];

/** Says in one sentence for people why there is no call. */
export class CallError extends Error {}

/** Keeps the calls of people with their agents. The sound itself never passes through here. */
export class CallService {
  private readonly calls = new Map<string, LiveCall>();

  constructor(private readonly deps: CallDeps) {}

  settings(organizationId: string) {
    const team = this.team(organizationId);
    const models = VOICE_MODELS.filter(({ provider }) => this.account(team, organizationId, provider)).map(describeModel);
    const { voiceModel } = team.config.policies;
    return {
      current: models.find((item) => item.provider === voiceModel?.provider && item.model === voiceModel.model) ?? models[0],
      models,
      offers: VOICE_MODELS.filter((item, index) => VOICE_MODELS.findIndex(({ provider }) => provider === item.provider) === index).map(describeModel),
      voices: [...VOICES],
      agents: [...this.voices(team, organizationId)].map(([memberId, voice]) => ({ memberId, voice })),
    };
  }

  async start(input: {
    organizationId: string;
    memberId: string;
    agentId?: string;
    channelId?: string;
    offer: string;
    tryModel?: Decider;
  }): Promise<{ call: Call; answer: string }> {
    const { organizationId, memberId, agentId, channelId, offer, tryModel } = input;
    const { repo, conversations } = this.deps;
    const team = this.team(organizationId);
    const person = repo.getMember(organizationId, memberId);
    const agent = agentId ? repo.getMember(organizationId, agentId) : undefined;
    const channel = channelId ? repo.getChannel(organizationId, channelId) : undefined;
    const threadId = agent ? getDirectMessageThreadId(memberId, agent.id) : channel?.id;
    if (!person || !threadId || (agent && (agent.kind !== AGENT_KIND || agent.retiredAt))) throw new Error('Nobody to call.');
    conversations.requireThreadAccess(organizationId, threadId, memberId);

    const { current } = this.settings(organizationId);
    const chosen = tryModel ?? current;
    const account = chosen && this.account(team, organizationId, chosen.provider);
    if (!chosen || !account) throw new CallError('Your provider has no voice for calls. Connect one in Settings → Providers → Voice.');

    // One person has one microphone.
    for (const call of this.calls.values()) {
      if (call.organizationId === organizationId && call.state.personId === memberId) this.finish(call);
    }
    const call: LiveCall = {
      organizationId,
      account,
      voice: undefined,
      lines: [],
      cents: 0,
      tasks: [],
      handedOver: 0,
      read: new Set(),
      answered: new Set(),
      trial: !!tryModel,
      state: {
        id: randomUUID(),
        threadId,
        agentId: agent?.id,
        personId: memberId,
        startedAt: new Date().toISOString(),
        heard: '',
        turn: 'person',
        working: [],
        speech: [],
      },
    };
    const events = this.eventsOf(call);
    try {
      call.voice = agent
        ? await startVoiceCall({
            account,
            model: chosen.model,
            voice: this.voices(team, organizationId).get(agent.id) ?? VOICES[0],
            instructions: instructionsFor(team, agent, person),
            opening: `The call starts now. Greet ${person.name} in a few words and then listen.`,
            history: this.history(call),
            offer,
            events,
          })
        : await startListening({ account, names: this.agentsOf(call).map(({ name }) => name), offer, events });
    } catch (error) {
      const { provider, model } = chosen;
      const { code, message } = describeRunFailure(error, { providerKind: provider, model, baseUrl: account.baseUrl });
      console.error('call: could not start', error);
      throw new CallError(code ? message : `${providerDisplayName(provider)} could not start the call. Try again.`);
    }
    if (call.state.ended) throw new CallError('The call ended before it started. Try again.');
    this.calls.set(call.state.id, call);
    this.pageIsThere(call);
    return { call: call.state, answer: call.voice.answer };
  }

  /** The call of this person, or nothing when it is over. */
  get(organizationId: string, memberId: string, callId: string): Call | undefined {
    const call = this.find(organizationId, memberId, callId);
    if (call) this.pageIsThere(call);
    return call?.state;
  }

  private pageIsThere(call: LiveCall): void {
    clearTimeout(call.gone);
    call.gone = setTimeout(() => this.finish(call, 'The page was closed.'), PAGE_GONE_MS).unref();
  }

  end(organizationId: string, memberId: string, callId: string): void {
    const call = this.find(organizationId, memberId, callId);
    if (call) this.finish(call);
  }

  /** Before the daemon stops, so that no call goes on without it. */
  endAll(): void {
    for (const call of this.calls.values()) this.finish(call);
  }

  /** The person pressed a face: this agent answers the last words if nobody did, or else the next ones. */
  ask(organizationId: string, memberId: string, callId: string, agentId: string): void {
    const call = this.find(organizationId, memberId, callId);
    if (!call || !this.agentsOf(call).some(({ id }) => id === agentId)) return;
    if (call.state.unanswered && call.asked) {
      call.state.unanswered = undefined;
      this.wake(call, call.asked, [agentId]);
    } else {
      call.state.askNext = agentId;
    }
    this.show(call);
  }

  /** Sound for one text of the call. The page names the text and never sends its own. */
  async speech(organizationId: string, memberId: string, callId: string, speechId: string): Promise<Response | undefined> {
    const call = this.find(organizationId, memberId, callId);
    const item = call?.state.speech.find(({ id }) => id === speechId);
    if (!call || !item) return undefined;
    const voice = this.voices(this.team(organizationId), organizationId).get(item.memberId) ?? VOICES[0];
    call.cents += speechCents(item.text);
    return readAloud(call.account, voice, item.text);
  }

  /** One sentence of an agent, to hear its voice. */
  async sample(organizationId: string, agentId: string, voice?: string): Promise<Response> {
    const team = this.team(organizationId);
    const { current } = this.settings(organizationId);
    const account = current && this.account(team, organizationId, current.provider);
    const agent = this.deps.repo.getMember(organizationId, agentId);
    if (!account || !agent) throw new CallError('Your provider has no voice for calls. Connect one in Settings → Providers → Voice.');
    const known = VOICES.find((name) => name === voice);
    return readAloud(account, known ?? this.voices(team, organizationId).get(agentId) ?? VOICES[0], `Hi, I am ${agent.name}. This is how I sound on a call.`);
  }

  /** Every event of the workspace comes through here. A call says aloud what happens in its chat. */
  hear(event: SocketEventName, payload: { organizationId: string } & Record<string, unknown>): void {
    if (this.calls.size === 0) return;
    const { message, run, approval } = payload as { message?: Message; run?: RunState; approval?: { threadId?: string; requestedBy: string } };
    const threadId = message?.threadId ?? run?.threadId ?? approval?.threadId;
    for (const call of this.calls.values()) {
      if (call.organizationId !== payload.organizationId || call.state.threadId !== threadId) continue;
      if (message) this.hearMessage(call, message);
      else if (run && RUN_EVENTS.has(event)) this.hearRun(call, run);
      else if (approval && event === SocketEventNames.approvalRequested) this.speak(call, approval.requestedBy, PRESS_A_BUTTON);
    }
  }

  private hearMessage(call: LiveCall, { id, senderId, senderKind, kind, content, metadata }: Message): void {
    if (senderKind !== AGENT_KIND || kind === 'system' || !content.trim() || call.read.has(id)) return;
    const { runProgress, traceOnly, failedTrace, stoppedTrace, delegateMarker } = metadata ?? {};
    if (runProgress || traceOnly || failedTrace || stoppedTrace || delegateMarker) return;
    call.read.add(id);
    call.answered.add(senderId);
    this.speak(call, senderId, forSpeech(content), call.tasks.shift());
  }

  private hearRun(call: LiveCall, { agentId, status }: RunState): void {
    const { state } = call;
    const over = ['completed', 'failed', 'cancelled'].includes(status);
    state.working = state.working.filter((id) => id !== agentId);
    if (!over) state.working.push(agentId);
    if (status === 'waiting_for_input') this.speak(call, agentId, 'I have a question for you. You see it in the chat.');
    if (over) {
      const answered = call.answered.delete(agentId);
      if (status === 'failed') this.speak(call, agentId, 'I could not finish this. The chat says why.', call.tasks.shift());
      else if (!answered && call.tasks.length) {
        this.speak(call, agentId, status === 'cancelled' ? 'I stopped.' : 'That is done.', call.tasks.shift());
      }
    }
    this.show(call);
  }

  /** The voice of a direct call says it. In a channel the page plays it in the voice of the agent. */
  private speak(call: LiveCall, memberId: string, text: string, taskId?: string): void {
    const { state } = call;
    if (!text) return;
    if (state.agentId) {
      call.voice?.tell(text, taskId);
      return;
    }
    state.said = { memberId, text };
    state.turn = 'agent';
    state.speech = [...state.speech.slice(-7), { id: randomUUID(), memberId, text }];
    call.lines.push({ memberId, text });
    this.show(call);
  }

  private eventsOf(call: LiveCall): VoiceEvents {
    const { state, lines } = call;
    const append = (memberId: string, text: string) => {
      const last = lines.at(-1);
      // Words after a request belong to the next one.
      if (last?.memberId === memberId && lines.length > call.handedOver) return (last.text += text);
      lines.push({ memberId, text: text.trimStart() });
      return text.trimStart();
    };
    return {
      heard: (text, whole) => {
        state.turn = 'person';
        if (whole) {
          // A line starts when the person starts, and its words come when the person stops.
          const line = lines.find((item) => item.memberId === state.personId && !item.text);
          if (line) line.text = text.trim();
          else lines.push({ memberId: state.personId, text: text.trim() });
          state.heard = text.trim();
        } else if (text) state.heard = append(state.personId, text);
        else lines.push({ memberId: state.personId, text: '' });
        if (!state.agentId && whole) void this.route(call, state.heard).catch((error) => console.error('call: could not ask', error));
        this.show(call);
      },
      said: (text) => {
        if (!state.agentId) return;
        state.turn = 'agent';
        state.said = { memberId: state.agentId, text: append(state.agentId, text) };
        this.show(call);
      },
      task: (id, request) => void this.handOver(call, id, request).catch((error) => {
        console.error('call: could not hand work over', error);
        call.voice?.tell('I could not start this. Please try it again.', id);
      }),
      cost: (cents) => {
        call.cents = Math.max(call.cents, cents);
      },
      closed: (dropped) => this.finish(call, dropped ? 'The connection broke.' : undefined),
    };
  }

  /** Gives the words of the person to the agent, as a normal message in their direct chat. */
  private async handOver(call: LiveCall, taskId: string, request?: string): Promise<void> {
    const { organizationId, state, lines } = call;
    if (!request) await sleep(SETTLE_MS);
    if (state.ended || !state.agentId) return;
    const said = lines.slice(call.handedOver).filter(({ memberId, text }) => memberId === state.personId && text.trim());
    const content = request?.trim() || said.slice(-6).map(({ text }) => text.trim()).join(' ');
    call.handedOver = lines.length;
    // A spoken yes never approves. The agent waits for the button.
    if (this.deps.repo.listPendingApprovals(organizationId).some(({ threadId }) => threadId === state.threadId)) {
      call.voice?.tell(PRESS_A_BUTTON, taskId);
      return;
    }
    if (!content) {
      if (!state.working.length) call.voice?.tell('I did not hear that. Please say it again.', taskId);
      return;
    }
    call.tasks.push(taskId);
    this.deps.conversations.sendDirectMessage({
      organizationId,
      senderId: state.personId,
      recipientId: state.agentId,
      content,
      metadata: { onCall: true },
    });
  }

  /** Finds out who answers words that were said to a channel. It can be nobody. */
  private async route(call: LiveCall, text: string): Promise<void> {
    if (!/[\p{L}\p{N}]/u.test(text)) return;
    const { state, organizationId } = call;
    const agents = this.agentsOf(call);
    const pressed = state.askNext;
    state.askNext = undefined;
    state.unanswered = undefined;
    const nameIn = (name: string) => new RegExp(`(?<![\\p{L}\\p{N}])${escape(name)}(?![\\p{L}\\p{N}])`, 'iu');
    const named = agents.find(({ name }) => nameIn(name).test(text));
    const known = pressed ?? named?.id;
    const message = this.deps.conversations.publishMessage(
      buildMessage({
        organizationId,
        threadId: state.threadId,
        channelId: state.threadId,
        senderId: state.personId,
        senderKind: 'human',
        kind: 'human',
        content: text,
        metadata: { onCall: true },
      }),
      undefined,
      undefined,
      { wakePolicy: 'never' },
    );
    // "Kofi, stop" stops Kofi, and "Stop" stops everybody. Nobody answers that.
    const order = { ...message, content: named ? text.replace(nameIn(named.name), '') : text, mentions: named ? [named.id] : [] };
    if (isStopRequest(this.deps.repo, order)) {
      this.deps.stopWork(order);
      return;
    }
    call.asked = message;
    let ids: string[] = [];
    let unanswered: Call['unanswered'];
    if (known) ids = [known];
    else {
      const ready = agents.filter(({ id }) => this.deps.repo.getChannelMemberMode(organizationId, state.threadId, id) !== 'passive');
      try {
        const chosen = await this.deps.decide(message, ready.map(({ id }) => id));
        ids = chosen ?? [];
        if (!ids.length) unanswered = { undecided: !chosen };
      } catch (error) {
        unanswered = { undecided: true, problem: error instanceof NoDecisionError ? error.message : undefined };
      }
      // With one agent there is nothing to decide.
      if (unanswered?.undecided && ready.length === 1) {
        ids = ready.map(({ id }) => id);
        unanswered = undefined;
      }
    }
    if (state.ended) return;
    if (call.asked === message) state.unanswered = unanswered;
    this.wake(call, message, ids);
    this.show(call);
  }

  private wake(call: LiveCall, message: Message, ids: string[]): void {
    void this.deps.conversations.askAgents(message, ids).catch((error) => console.error('call: could not wake', error));
  }

  private finish(call: LiveCall, problem?: string): void {
    const { state, organizationId } = call;
    if (state.ended) return;
    this.calls.delete(state.id);
    clearTimeout(call.gone);
    call.voice?.close();
    const { id, agentId, personId, threadId, startedAt } = state;
    const ended: Omit<CallRecord, 'lines'> = {
      id,
      agentId,
      personId,
      seconds: Math.round((Date.now() - Date.parse(startedAt)) / 1000),
      ...(call.cents ? { cents: Math.round(call.cents * 100) / 100 } : {}),
      ...(problem ? { problem } : {}),
    };
    state.ended = ended;
    state.working = [];
    this.show(call);
    if (call.trial) return;
    const lines = call.lines.map(({ memberId, text }) => ({ memberId, text: text.trim() })).filter(({ text }) => text);
    const { repo, conversations } = this.deps;
    const names = agentId ? repo.getMember(organizationId, agentId)?.name : `#${repo.getChannel(organizationId, threadId)?.name}`;
    try {
      conversations.publishMessage(
        {
          ...buildSystemMessage({ organizationId, threadId, channelId: threadId, content: `Call with ${names}` }),
          metadata: { call: { ...ended, lines } },
        },
        [],
        undefined,
        { wakePolicy: 'never' },
      );
    } catch (error) {
      console.error('call: could not save', error);
    }
  }

  private show({ organizationId, state }: LiveCall): void {
    this.deps.realtime.emit(SocketEventNames.callUpdated, { organizationId, threadId: state.threadId, call: { ...state } });
  }

  private find(organizationId: string, memberId: string, callId: string): LiveCall | undefined {
    const call = this.calls.get(callId);
    return call?.organizationId === organizationId && call.state.personId === memberId ? call : undefined;
  }

  private team(organizationId: string): AgentTeamHandle {
    return requireTeam(this.deps.teamStore, organizationId);
  }

  /** Only a key pays for a call. A ChatGPT plan has no voice for other apps. */
  private account(team: AgentTeamHandle, organizationId: string, provider: string): VoiceAccount | undefined {
    const status = listProviderStatuses(team, this.deps.repo.listProviderCredentials(organizationId)).find(({ name }) => name === provider);
    if (!status || (status.authMode ?? 'apikey') !== 'apikey') return undefined;
    const key = this.deps.repo.getProviderCredential(organizationId, provider)?.trim();
    return key ? { key, baseUrl: status.baseUrl } : undefined;
  }

  /** Every agent has its own voice: the chosen one, or the next in the list. */
  private voices(team: AgentTeamHandle, organizationId: string): Map<string, string> {
    const chosen = team.config.policies.voices ?? {};
    const agents = this.deps.repo.listMembers(organizationId).filter(({ kind }) => kind === AGENT_KIND);
    const taken = new Set(Object.values(chosen));
    const voices = new Map<string, string>();
    for (const [index, { id }] of agents.entries()) {
      const own = VOICES[index % VOICES.length] ?? VOICES[0];
      // Somebody chose this voice for another agent, so this one takes a free voice from the end of the list.
      const automatic = taken.has(own) ? ([...VOICES].reverse().find((voice) => !taken.has(voice)) ?? own) : own;
      voices.set(id, chosen[id] ?? automatic);
      if (automatic !== own) taken.add(automatic);
    }
    for (const { id, retiredAt } of agents) if (retiredAt) voices.delete(id);
    return voices;
  }

  /** The agents that listen in a channel. */
  private agentsOf({ organizationId, state }: LiveCall): Member[] {
    const { repo } = this.deps;
    const memberIds = repo.getChannel(organizationId, state.threadId)?.memberIds ?? [];
    return repo.listMembers(organizationId).filter(({ id, kind, retiredAt }) => {
      const mode = repo.getChannelMemberMode(organizationId, state.threadId, id);
      return kind === AGENT_KIND && !retiredAt && mode !== 'muted' && mode !== 'temp_disable' && (!memberIds.length || memberIds.includes(id));
    });
  }

  private history({ organizationId, state }: LiveCall) {
    const { data } = this.deps.repo.listMessages(organizationId, state.threadId, undefined, 50);
    return filterVisibleMessages(data)
      .filter(({ kind, content }) => kind !== 'system' && content.trim())
      .slice(-EARLIER_MESSAGES)
      .map(({ senderId, content }) => ({
        from: senderId === state.personId ? ('person' as const) : ('agent' as const),
        text: content.slice(0, 1_000),
      }));
  }
}

const describeModel = ({ provider, model, name, centsPerMinute }: VoiceModelChoice) => ({
  provider,
  model,
  name,
  maker: providerDisplayName(provider),
  centsPerMinute,
});

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function instructionsFor(team: AgentTeamHandle, agent: Member, person: Member): string {
  const role = team.getRole(agent.roleName);
  return [
    `You are ${agent.name}, ${role?.title ?? 'an agent'}. You are on a voice call with ${person.name}, a colleague.`,
    role?.instructions && `Your role:\n${role.instructions.slice(0, 8_000)}`,
    `How you talk:
- Talk like a colleague on the phone: short sentences, no lists, in the language of ${person.name}.
- Say "I". Never speak of a backend, a tool or another agent that does your work.
What you can do:
- You know only this conversation and the messages before it. For everything else, such as facts, files, a check or a change, hand the work over. Say in a few words what you do now, for example "One moment, I check the refunds."
- Never guess a result, and never say that something is done before the result is there.
- When a step needs an approval, ask ${person.name} to press a button on the screen. A spoken yes does not approve anything.`,
  ]
    .filter(Boolean)
    .join('\n\n');
}

/** Text for the ear: no code, no marks, and not longer than a person listens. */
export function forSpeech(markdown: string): string {
  const text = markdown
    .replace(/```[\s\S]*?(```|$)/g, ' ')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/https?:\/\/\S+/g, 'the link in the chat')
    .replace(/^\s*\|?[\s:|-]+\|?\s*$/gm, '')
    .replace(/^\s*(#{1,6}|>|[-*+]|\d+[.)])\s+/gm, '')
    .replace(/[*_`~|]+/g, ' ')
    .replace(/([^.!?:;,\s])[ \t]*\n+/g, '$1. ')
    .replace(/\s+/g, ' ')
    .trim();
  if (text.length <= SPOKEN_CHARACTERS) return text || 'You see the answer in the chat.';
  const start = text.slice(0, SPOKEN_CHARACTERS);
  const end = Math.max(...['. ', '! ', '? '].map((mark) => start.lastIndexOf(mark)));
  return `${end > 0 ? start.slice(0, end + 1) : start} The rest is in the chat.`;
}
