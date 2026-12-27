import { randomUUID } from 'node:crypto';
import { PassThrough, type Readable } from 'node:stream';
import { setTimeout as sleep } from 'node:timers/promises';
import {
  AGENT_KIND,
  ROUTERS,
  SocketEventNames,
  eventThreadId,
  getDirectMessageThreadId,
  listEffectiveAgentToolIds,
  type ApprovalRequest,
  type Call,
  type CallLine,
  type CallRecord,
  type Member,
  type Message,
  type RunState,
  type SocketEventName,
  type ToolCall,
  type ToolResult,
} from '@ujima/shared';
import type { AgentTeamHandle, Decider } from '@ujima/framework';
import {
  VOICE_MODELS,
  isDirect,
  isVoiceModel,
  openSpeech,
  providerDisplayName,
  readAloud,
  startListening,
  startVoiceCall,
  knownPrice,
  livePrice,
  voicesOf,
  type LivePricing,
  type Speech,
  type VoiceAccount,
  type VoiceCall,
  type VoiceEvents,
  type VoiceModel as LiveModel,
  type VoicePrice,
} from '@ujima/llm';
import { describeRunFailure } from '../utils/error-message.js';
import { filterVisibleMessages } from '../utils/message-visibility.js';
import { requireTeam } from '../utils/require-team.js';
import { spokenStep } from '../utils/spoken-steps.js';
import { isComputerAvailable } from './computer.js';
import type { RealtimeService } from './context.js';
import type { ConversationService } from './conversation.js';
import { NoDecisionError } from './decisions.js';
import { isStopRequest } from './interjections.js';
import { buildMessage, buildSystemMessage } from './message-factory.js';
import { probeProviderConnection } from './provider-probe.js';
import type { ApiRepository } from './repository-reader.js';
import type { TeamStore } from './team-store.js';
import { listProviderStatuses } from './team.js';

/** The last words can arrive after the voice hands the work over. */
const SETTLE_MS = 700;
const EARLIER_MESSAGES = 12;
/** How many lines of the conversation the page gets. */
const SHOWN_LINES = 6;
/** The page asks for its call every few seconds. A page that crashed cannot end the call, and the call costs money. */
const PAGE_GONE_MS = 90_000;
/** What a voice says at once. The whole text is in the chat. */
const SPOKEN_CHARACTERS = 900;
/** How long the list of models of a provider counts, and how soon to ask again when there was no answer. */
const LIST_MS = 15 * 60_000;
const NO_LIST_MS = 60_000;
/** Nobody waits longer for a list. The models that Ujima knows stand in. A list often takes more than a second. */
const LIST_WAIT_MS = 4_000;
const PRICE_WAIT_MS = 2_000;
/** Some servers in between close a stream that is silent for minutes. */
const KEEP_ALIVE_MS = 20_000;
const CHANGED = 'This reached the work that goes on. Its result comes later.';
const NO_VOICE = 'Your provider has no voice for calls. Connect one in Settings → Providers → Voice.';
/** Steps come fast, so the voice gets them together. */
const NOTE_MS = 3_000;
const NOTED_STEPS = 6;
const NOTE_CHARACTERS = 1_200;
/** The voice says how far the work is after this much silence, and not more often than this. */
const SILENCE_MS = 20_000;
const PROGRESS_MS = 30_000;
/** Some providers give the words of a person only at the end. Until then the person talks, at most this long. */
const TALKING_MS = 30_000;
/** How long a voice takes for one character. The words come much faster than the sound. */
const CHARACTER_MS = 60;
const NOT_CHOSEN = 'Choose a voice model first, in Settings → Providers → Voice.';
const pressAButton = (step = 'the next step') =>
  `I need your approval for this: ${step}. Please press a button on the screen. I cannot take a spoken yes.`;

/** Words that did not change for this long are most likely the whole sentence. The service that writes them waits longer. */
const STEADY_MS = 250;
/** Some models cost money while they are silent, so a voice that nobody needs leaves. It comes back in a second. */
const IDLE_MS = 2 * 60_000;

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

/** Who answers, or why nobody does. */
interface Choice {
  ids: string[];
  unanswered?: Call['unanswered'];
}

/** The live voice of one agent on a call with a channel. It talks by itself, so nobody waits for a run of the agent. */
interface Speaker {
  voice: Promise<VoiceCall>;
  /** How many lines of the call it knows. */
  knows: number;
  /** What it says now. */
  now?: { line: CallLine; speech: Speech };
  /** The message that it answers, and the work that it waits for. */
  message?: Message;
  tasks: string[];
  idle?: ReturnType<typeof setTimeout>;
}

/** What an agent does during the call. */
interface Work {
  /** The words for each step, by the id of its tool call. */
  steps: Map<string, string>;
  /** What the voice does not know yet. */
  fresh: string[];
  /** The last thing that the person did not hear about. */
  untold?: string;
  toldAt: number;
  timer?: ReturnType<typeof setTimeout>;
}

interface LiveCall {
  organizationId: string;
  state: Call;
  voice: VoiceCall | undefined;
  account: VoiceAccount;
  model: string;
  /** The voice on its way to the page, and what waits until the page listens. Only when the sound comes through here. */
  sound?: PassThrough;
  early: Buffer[];
  buffered?: number;
  ending?: boolean;
  lines: CallLine[];
  language?: string;
  /** What each connection cost so far. */
  costs: Map<object, number>;
  /** The voices of the agents in a channel, and what the page did not fetch yet. */
  speakers: Map<string, Speaker>;
  files: Map<string, Response>;
  /** They speak one after the other, and each one hears the others. */
  turn: Promise<void>;
  /** Grows when the person speaks, because then nobody wants the answers from before. */
  round: number;
  /** Who still has to answer. Stays when a cough stops the answer. */
  owed: Set<string>;
  /** Who answers the words that were heard until now, while the person maybe still speaks. */
  guess?: { words: string; choice: Promise<Choice> };
  guessing?: ReturnType<typeof setTimeout>;
  /** The work that the voice waits for. */
  tasks: string[];
  works: Map<string, Work>;
  /** When the last words end, as far as anybody can tell. */
  quietAt: number;
  /** The first line that is not part of a request yet. */
  handedOver: number;
  /** Messages that were read aloud, and agents with an answer in their present run. */
  read: Set<string>;
  answered: Set<string>;
  /** The last message of the person in a channel. */
  asked?: Message;
  /** Invalidates routing decisions already in flight when the caller says stop. */
  stopped: number;
  trial: boolean;
  /** Ends the call when the page is gone. */
  gone?: ReturnType<typeof setTimeout>;
}

interface VoiceModel extends LiveModel, VoicePrice {
  /** The name of the provider, for people. */
  maker: string;
  /** The sound goes through the daemon. */
  relayed?: boolean;
}

/** Says in one sentence for people why there is no call. */
export class CallError extends Error {}

/** Keeps the calls of people with their agents. Except with OpenAI, the sound passes through here too. Nobody saves it. */
export class CallService {
  private readonly calls = new Map<string, LiveCall>();
  private readonly connecting = new Set<LiveCall>();
  private readonly lists = new Map<string, { models: Promise<VoiceModel[] | undefined>; validUntil: number }>();

  constructor(private readonly deps: CallDeps) {}

  async settings(organizationId: string, forCall = false) {
    const team = this.team(organizationId);
    const { voiceModel } = team.config.policies;
    // The model picker needs the whole catalogue. A call only needs the selected model and its transport.
    const selected = forCall && voiceModel && isVoiceModel(voiceModel.provider, voiceModel.model) &&
      this.account(team, organizationId, voiceModel.provider);
    if (selected && voiceModel) {
      const { provider, model } = voiceModel;
      const listed = await this.modelsOf(selected, 250);
      const current = listed ? listed.find((item) => item.model === model) : describeModel(provider, model);
      if (current) return { current, models: [current], offers: [], voices: [], agents: [] };
      // A provider explicitly removed the selected model. Offer the picker again.
    }
    const lists = PROVIDERS.map(async (provider) => {
      const account = this.account(team, organizationId, provider);
      if (!account) return [];
      const known = knownModels(provider);
      const listed = await this.modelsOf(account);
      if (listed) return listed;
      // Without a list, the chosen model still counts.
      const chosen = voiceModel?.provider === provider && isVoiceModel(provider, voiceModel.model) ? voiceModel.model : undefined;
      return !chosen || known.some(({ model }) => model === chosen) ? known : [...known, describeModel(provider, chosen)];
    });
    const models = (await Promise.all(lists)).flat();
    // A call costs money, so a person chooses the model.
    const current = models.find((item) => item.provider === voiceModel?.provider && item.model === voiceModel.model);
    return {
      current,
      models,
      offers: PROVIDERS.flatMap((provider) => knownModels(provider).slice(0, 1)),
      voices: current ? voicesOf(current.model) : [],
      agents: current ? [...this.voices(team, organizationId, current.model)].map(([memberId, voice]) => ({ memberId, voice })) : [],
    };
  }

  /** The live models of a connected provider, the best choice first. Nothing when its list has none or does not come. */
  private async modelsOf(account: VoiceAccount, waitMs = LIST_WAIT_MS): Promise<VoiceModel[] | undefined> {
    const { provider, key, baseUrl } = account;
    const id = [provider, baseUrl, key].join(' ');
    const old = this.lists.get(id);
    let list = old;
    if (!list || Date.now() > list.validUntil) {
      const models = probeProviderConnection({ provider, apiKey: key, baseUrl, job: 'calls' }).then(async (result) => {
        const listed = ((result.ok && result.models) || []).filter((item) => !SNAPSHOT.test(item.id));
        if (!listed.length) {
          console.warn(`voice: ${provider} gave no list of voice models`, result.ok ? 'It is empty.' : `${result.code}: ${result.message}`);
          next.validUntil = Date.now() + NO_LIST_MS;
          return old?.models;
        }
        const known = knownModels(provider);
        const rank = ({ model }: VoiceModel) => known.findIndex((item) => item.model === model) + 1 || known.length + 1;
        const described = await Promise.all(
          listed.map(async ({ id: model, name }) => describeModel(provider, model, name, await publishedPrice(account, model))),
        );
        return described
          .sort((a, b) => rank(a) - rank(b) || b.model.localeCompare(a.model, 'en', { numeric: true }));
      });
      const next = { models, validUntil: Date.now() + LIST_MS };
      this.lists.set(id, next);
      // Nobody waits for the new list when there is an old one.
      list = (await old?.models) ? old : next;
    }
    return Promise.race([list?.models, sleep(waitMs, undefined, { ref: false })]);
  }

  async start(input: {
    organizationId: string;
    memberId: string;
    agentId?: string;
    channelId?: string;
    offer?: string;
    language?: string;
    tryModel?: Decider;
  }): Promise<{ call: Call; answer?: string }> {
    const { organizationId, memberId, agentId, channelId, offer, language, tryModel } = input;
    const { repo, conversations } = this.deps;
    const team = this.team(organizationId);
    const person = repo.getMember(organizationId, memberId);
    const agent = agentId ? repo.getMember(organizationId, agentId) : undefined;
    const channel = channelId ? repo.getChannel(organizationId, channelId) : undefined;
    const threadId = agent ? getDirectMessageThreadId(memberId, agent.id) : channel?.id;
    if (!person || !threadId || (agent && (agent.kind !== AGENT_KIND || agent.retiredAt))) throw new Error('Nobody to call.');
    conversations.requireThreadAccess(organizationId, threadId, memberId);

    const chosen = tryModel ?? team.config.policies.voiceModel;
    const account =
      chosen && isVoiceModel(chosen.provider, chosen.model) ? this.account(team, organizationId, chosen.provider) : undefined;
    if (!chosen || !account) {
      throw new CallError(PROVIDERS.some((provider) => this.account(team, organizationId, provider)) ? NOT_CHOSEN : NO_VOICE);
    }
    if (isDirect(chosen.provider) && !offer) throw new CallError('This page is out of date. Load it again.');

    // One person has one microphone.
    for (const call of [...this.connecting, ...this.calls.values()]) {
      if (call.organizationId === organizationId && call.state.personId === memberId) this.finish(call);
    }
    const call: LiveCall = {
      organizationId,
      account,
      model: chosen.model,
      early: [],
      voice: undefined,
      lines: [],
      language,
      costs: new Map(),
      speakers: new Map(),
      files: new Map(),
      turn: Promise.resolve(),
      round: 0,
      stopped: 0,
      owed: new Set(),
      tasks: [],
      works: new Map(),
      quietAt: Date.now(),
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
        lines: [],
        working: [],
        speech: [],
      },
    };
    this.connecting.add(call);
    const events = this.eventsOf(call);
    try {
      call.voice = agent
        ? await startVoiceCall({
            account,
            model: chosen.model,
            voice: this.voiceOf(call, agent.id),
            instructions: instructionsFor(team, agent, person, this.servicesOf(agent)),
            opening: `The call starts now. Greet ${person.name} in a few words and then listen.`,
            history: this.history(call),
            offer,
            language,
            events,
          })
        : await startListening({ account, model: chosen.model, names: this.agentsOf(call).map(({ name }) => name), language, offer, events });
    } catch (error) {
      throw refusal(error, chosen, account);
    } finally {
      this.connecting.delete(call);
    }
    if (call.ending) {
      call.voice.close();
      throw new CallError('The call ended before it started. Try again.');
    }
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

  /** What the microphone of the person hears. */
  hearPerson(organizationId: string, memberId: string, callId: string, pcm: Buffer): void {
    this.find(organizationId, memberId, callId)?.voice?.hear?.(pcm);
  }

  /** The voice for the page, as long as the call goes on. Each part comes after its length. An empty part says: stop. */
  sound(organizationId: string, memberId: string, callId: string): Readable | undefined {
    const call = this.find(organizationId, memberId, callId);
    if (!call?.voice?.hear) return undefined;
    call.sound?.end();
    const sound = new PassThrough();
    call.sound = sound;
    call.buffered = 0;
    const keepAlive = setInterval(() => sound.write(part(SILENCE)), KEEP_ALIVE_MS).unref();
    sound.on('close', () => {
      clearInterval(keepAlive);
      if (call.sound === sound) call.sound = undefined;
    });
    for (const pcm of [SILENCE, ...call.early.splice(0)]) sound.write(part(pcm));
    return sound;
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
    for (const call of [...this.connecting, ...this.calls.values()]) this.finish(call);
  }

  /** The person pressed a face: this agent answers the last words if nobody did, or else the next ones. */
  ask(organizationId: string, memberId: string, callId: string, agentId: string): void {
    const call = this.find(organizationId, memberId, callId);
    if (!call || !this.agentsOf(call).some(({ id }) => id === agentId)) return;
    if (call.state.unanswered && call.asked) {
      call.state.unanswered = undefined;
      this.reply(call, call.asked, [agentId]);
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
    const { account, model, files } = call;
    if (!isDirect(account.provider)) {
      const file = files.get(speechId);
      files.delete(speechId);
      return file;
    }
    return readAloud({ account, model, voice: this.voiceOf(call, item.memberId), text: item.text }, (cents) => this.pay(call, item, cents));
  }

  /** One sentence of an agent, to hear its voice. */
  async sample(organizationId: string, agentId: string, voice?: string): Promise<Response> {
    const team = this.team(organizationId);
    const { current } = await this.settings(organizationId);
    const account = current && this.account(team, organizationId, current.provider);
    const agent = this.deps.repo.getMember(organizationId, agentId);
    if (!current) throw new CallError(NOT_CHOSEN);
    if (!account || !agent) throw new CallError(NO_VOICE);
    const { model } = current;
    const sound = await readAloud({
      account,
      model,
      voice: voicesOf(model).find((name) => name === voice) ?? this.voiceOf({ organizationId, model }, agentId),
      text: `Hi, I am ${agent.name}. This is how I sound on a call.`,
    }).catch((error) => {
      throw refusal(error, current, account);
    });
    return wholeFile(sound);
  }

  /** Every event of the workspace comes through here. A call says aloud what happens in its chat. */
  hear(event: SocketEventName, payload: { organizationId: string } & Record<string, unknown>): void {
    if (this.calls.size === 0) return;
    const { message, run, approval, agentId, toolCall, toolResult } = payload as {
      message?: Message;
      run?: RunState;
      approval?: ApprovalRequest;
      agentId?: string;
      toolCall?: ToolCall;
      toolResult?: ToolResult;
    };
    const threadId = eventThreadId(payload);
    for (const call of this.calls.values()) {
      if (call.organizationId !== payload.organizationId || call.state.threadId !== threadId) continue;
      if (message) this.hearMessage(call, message);
      else if (run && RUN_EVENTS.has(event)) this.hearRun(call, run);
      else if (approval && event === SocketEventNames.approvalRequested) {
        const work = call.works.get(approval.requestedBy);
        // The person has to act now, and hears what for.
        if (work) work.untold = undefined;
        this.speak(call, approval.requestedBy, pressAButton(this.stepOf(call, approval)));
      } else if (approval && event === SocketEventNames.approvalResolved) {
        this.note(call, approval.requestedBy, `the person ${approval.status === 'approved' ? 'approved' : 'refused'} this: ${this.stepOf(call, approval) ?? 'the step'}`, { news: false });
      } else if (agentId && toolCall) {
        const words = spokenStep(toolCall.toolName, toolCall.args);
        if (words) this.note(call, agentId, words, { stepId: toolCall.toolCallId });
      } else if (agentId && toolResult) {
        const words = call.works.get(agentId)?.steps.get(toolResult.toolCallId);
        // What came back can be private. Only that it failed counts.
        if (words && (toolResult.isError || (toolResult.result as { error?: unknown } | undefined)?.error)) this.note(call, agentId, `this did not work: ${words}`);
      }
    }
  }

  private hearMessage(call: LiveCall, { id, senderId, senderKind, kind, content, metadata }: Message): void {
    if (senderKind !== AGENT_KIND || kind === 'system' || !content.trim() || call.read.has(id)) return;
    const { runProgress, traceOnly, failedTrace, stoppedTrace, delegateMarker } = metadata ?? {};
    if (traceOnly || failedTrace || stoppedTrace || delegateMarker) return;
    call.read.add(id);
    if (runProgress) return this.note(call, senderId, `wrote in the chat: ${forSpeech(content).slice(0, 400)}`);
    call.answered.add(senderId);
    this.speak(call, senderId, forSpeech(content), this.tasksOf(call, senderId).shift());
  }

  /** Tells the voice of an agent what the agent does, so that it can answer questions about it. */
  private note(call: LiveCall, agentId: string, words: string, { stepId, news = true }: { stepId?: string; news?: boolean } = {}): void {
    const work: Work = call.works.get(agentId) ?? { steps: new Map(), fresh: [], toldAt: 0 };
    call.works.set(agentId, work);
    if (stepId) work.steps.set(stepId, words);
    if (!work.fresh.length) this.updateLater(call, agentId, work, NOTE_MS);
    work.fresh.push(words);
    if (news) work.untold = words;
  }

  private updateLater(call: LiveCall, agentId: string, work: Work, wait: number): void {
    clearTimeout(work.timer);
    work.timer = setTimeout(() => {
      this.update(call, agentId, work).catch((error) => console.warn('voice: could not tell the steps', error));
    }, wait).unref();
  }

  private async update(call: LiveCall, agentId: string, work: Work): Promise<void> {
    const steps = work.fresh.splice(0).slice(-NOTED_STEPS);
    // Only a voice that is on the call already. A new one costs money.
    const voice = await (call.state.agentId ? call.voice : call.speakers.get(agentId)?.voice);
    if (!voice || call.ending || call.works.get(agentId) !== work) return;
    if (steps.length) voice.note?.(`Your work goes on. Your last steps, the newest one at the end:\n- ${steps.join('\n- ')}`.slice(0, NOTE_CHARACTERS));
    if (!work.untold) return;
    const wait = Math.max(call.quietAt + SILENCE_MS, work.toldAt + PROGRESS_MS) - Date.now();
    // A new step comes sooner and starts this again.
    if (wait > 0) return work.fresh.length ? undefined : this.updateLater(call, agentId, work, wait);
    this.speak(call, agentId, `I am still at it. My last step: ${work.untold}.`);
    work.untold = undefined;
    work.toldAt = Date.now();
  }

  private stepOf = (call: LiveCall, { requestedBy, toolCallId }: ApprovalRequest) => call.works.get(requestedBy)?.steps.get(toolCallId ?? '');

  private hearRun(call: LiveCall, { agentId, status, summary }: RunState): void {
    const { state } = call;
    const over = ['completed', 'failed', 'cancelled'].includes(status);
    state.working = state.working.filter((id) => id !== agentId);
    if (!over) state.working.push(agentId);
    const work = call.works.get(agentId);
    // Who waits for the person does not say that the work goes on.
    if (work && status.startsWith('waiting_')) work.untold = undefined;
    if (status === 'waiting_for_input') {
      this.speak(call, agentId, `I have a question for you, and you see it in the chat. ${summary.includes('?') ? forSpeech(summary) : ''}`.trim());
    }
    if (over) {
      clearTimeout(work?.timer);
      call.works.delete(agentId);
      const answered = call.answered.delete(agentId);
      const tasks = this.tasksOf(call, agentId);
      if (status === 'failed') this.speak(call, agentId, 'I could not finish this. The chat says why.', tasks.shift());
      else if (!answered && tasks.length) {
        this.speak(call, agentId, status === 'cancelled' ? 'I stopped.' : 'That is done.', tasks.shift());
      }
    }
    this.show(call);
  }

  /** The work that the voice of this agent waits for. */
  private tasksOf = (call: LiveCall, agentId: string) => (call.state.agentId ? call.tasks : (call.speakers.get(agentId)?.tasks ?? []));

  private pay(call: LiveCall, source: object, cents: number): void {
    call.costs.set(source, Math.max(call.costs.get(source) ?? 0, cents));
    call.state.cents = [...call.costs.values()].reduce((sum, value) => sum + value, 0);
  }

  /** The voice of the agent says it. With a direct connection to the provider, the page gets a file for each text. */
  private speak(call: LiveCall, memberId: string, text: string, taskId?: string): void {
    const { state } = call;
    if (!text) return;
    if (state.agentId) {
      call.voice?.tell(text, taskId);
      return;
    }
    if (!isDirect(call.account.provider)) return this.take(call, memberId, (voice) => voice.tell(text, taskId));
    state.speech = [...state.speech.slice(-7), { id: randomUUID(), memberId, text }];
    call.lines.push({ memberId, text });
    this.show(call);
  }

  /** These agents answer the person, one after the other. */
  private reply(call: LiveCall, message: Message, ids: string[]): void {
    const { round, organizationId, state } = call;
    if (isDirect(call.account.provider)) {
      void this.deps.conversations.askAgents(message, ids).catch((error) => console.error('call: could not wake', error));
      return;
    }
    const name = this.deps.repo.getMember(organizationId, state.personId)?.name;
    for (const id of ids) {
      call.owed.add(id);
      this.take(
        call,
        id,
        (voice, { knows }) => {
          const news = call.lines.slice(knows).filter((line) => line.memberId !== id && line.text.trim());
          voice.ask?.(`${this.write(call, news)}\n\nAnswer ${name} now, as yourself.`);
        },
        { message, round },
      );
    }
  }

  /** Lets an agent speak as soon as the others are done. `answer` says what it answers; without one it tells news. */
  private take(call: LiveCall, agentId: string, say: (voice: VoiceCall, speaker: Speaker) => void, answer?: { message: Message; round: number }): void {
    const { state, organizationId } = call;
    const unwanted = () => call.ending || (answer && answer.round !== call.round);
    const speak = async () => {
      if (unwanted()) return;
      const speaker = this.speakerOf(call, agentId);
      const voice = await speaker.voice;
      if (unwanted()) return;
      const id = randomUUID();
      const line = { memberId: agentId, text: '' };
      await new Promise<void>((resolve) => {
        const speech = openSpeech(() => {
          speaker.now = undefined;
          resolve();
        });
        speaker.now = { line, speech };
        if (answer) speaker.message = answer.message;
        // Older speech falls out of the snapshot and cannot be fetched again.
        if (state.speech.length >= 8 && state.speech[0]) call.files.delete(state.speech[0].id);
        call.files.set(id, speech.file);
        say(voice, speaker);
        speaker.knows = call.lines.length;
        state.speech = [...state.speech.slice(-7), { id, memberId: agentId, text: '' }];
        this.show(call);
      });
      if (!answer) return;
      if (!unwanted()) call.owed.delete(agentId);
      const content = line.text.trim();
      if (!content || call.trial || call.ending) return;
      // The chat shows it too, and nobody reads it aloud again.
      const message = buildMessage({
        organizationId,
        threadId: state.threadId,
        channelId: state.threadId,
        parentMessageId: answer.message.id,
        senderId: agentId,
        senderKind: AGENT_KIND,
        kind: AGENT_KIND,
        content,
        metadata: { onCall: true },
      });
      call.read.add(message.id);
      this.deps.conversations.publishMessage(message, [], undefined, { wakePolicy: 'never' });
    };
    call.turn = call.turn.then(speak).catch((error: unknown) => {
      call.owed.delete(agentId);
      const { message } = refusal(error, { provider: call.account.provider, model: call.model }, call.account);
      state.unanswered = { undecided: true, problem: message };
      this.show(call);
    });
  }

  /** The voice of an agent. It joins when somebody needs it, and stays for the next answer. */
  private speakerOf(call: LiveCall, agentId: string): Speaker {
    const { organizationId, account, model, state, speakers } = call;
    const { repo } = this.deps;
    let speaker = speakers.get(agentId);
    if (!speaker) {
      const agent = repo.getMember(organizationId, agentId);
      const person = repo.getMember(organizationId, state.personId);
      if (!agent || !person) throw new Error('This agent is not here any more.');
      const team = this.team(organizationId);
      const others = this.agentsOf(call).filter(({ id }) => id !== agentId);
      const before = this.write(call, this.history(call));
      const leave = () => {
        if (speakers.get(agentId) === next) speakers.delete(agentId);
        next.now?.speech.end();
      };
      const next: Speaker = {
        knows: 0,
        tasks: [],
        voice: startVoiceCall({
          account,
          model,
          voice: this.voiceOf(call, agentId),
          instructions: [instructionsFor(team, agent, person, this.servicesOf(agent), others), before && `What was written in the chat before this call:\n${before}`].filter(Boolean).join('\n\n'),
          opening: '',
          typed: true,
          history: [],
          events: {
            heard: () => undefined,
            hearing: () => undefined,
            said: (text) => {
              if (!next.now) return;
              const { line } = next.now;
              if (!line.text) call.lines.push(line);
              line.text += text;
              spoke(call, text);
              this.show(call);
            },
            sound: (pcm) => next.now?.speech.sound(pcm),
            quiet: () => next.now?.speech.end(),
            cost: (cents) => this.pay(call, next, cents),
            task: (id) => this.work(call, agentId, next, id),
            closed: leave,
          },
        }),
      };
      next.voice.catch(leave);
      speakers.set(agentId, next);
      speaker = next;
    }
    const { voice, tasks } = speaker;
    const rest = () => {
      clearTimeout(speaker.idle);
      speaker.idle = setTimeout(() => {
        if (tasks.length || speaker.now) return rest();
        speakers.delete(agentId);
        void voice.then((line) => line.close(), () => undefined);
      }, IDLE_MS).unref();
    };
    rest();
    return speaker;
  }

  /** The voice hands work to its agent, who sees the whole conversation in the chat. */
  private work(call: LiveCall, agentId: string, { voice, message, tasks }: Speaker, taskId: string): void {
    const { organizationId, state } = call;
    // A spoken yes never approves. The agent waits for the button.
    const approval = this.deps.repo.listPendingApprovals(organizationId).find(({ threadId, requestedBy }) => threadId === state.threadId && requestedBy === agentId);
    if (!message || approval) {
      void voice.then((line) => line.tell(pressAButton(approval && this.stepOf(call, approval)), taskId));
      return;
    }
    // One answer comes for the work and its changes.
    if (tasks.length) void voice.then((line) => line.note?.(CHANGED, taskId));
    else tasks.push(taskId);
    void this.deps.conversations.askAgents(message, [agentId]).catch((error) => {
      console.error('call: could not wake', error);
      this.speak(call, agentId, 'I could not start this. Please try it again.', tasks.shift());
    });
  }

  /** Lines as text, with the names. */
  private write({ organizationId }: LiveCall, lines: CallLine[]): string {
    return lines.map(({ memberId, text }) => `${this.deps.repo.getMember(organizationId, memberId)?.name ?? 'Somebody'}: ${text.trim()}`).join('\n');
  }

  private eventsOf(call: LiveCall): VoiceEvents {
    const { state, lines } = call;
    const append = (memberId: string, text: string) => {
      const last = lines.at(-1);
      // Words after a request belong to the next one.
      if (last?.memberId === memberId && lines.length > call.handedOver) last.text += text;
      else lines.push({ memberId, text: text.trimStart() });
    };
    /** Lines of the person that are not whole yet. A line starts with the person, so that it stands before the answer. */
    const unfinished: CallLine[] = [];
    const begin = () => {
      const line = { memberId: state.personId, text: '' };
      lines.push(line);
      unfinished.push(line);
      return line;
    };
    return {
      hearing: (text) => {
        call.quietAt = Date.now();
        (unfinished.at(-1) ?? begin()).text = tidy(text);
        if (!state.agentId) this.guess(call, text);
        this.show(call);
      },
      heard: (words, whole) => {
        const text = whole ? tidy(words) : words;
        call.quietAt = Date.now() + (whole || text ? 0 : TALKING_MS);
        if (whole) {
          const line = unfinished[0] ?? begin();
          unfinished.shift();
          line.text = text;
        } else if (text) append(state.personId, text);
        else begin();
        if (!state.agentId && whole) void this.route(call, text).catch((error) => console.error('call: could not ask', error));
        this.show(call);
      },
      said: (text) => {
        if (!state.agentId) return;
        append(state.agentId, text);
        spoke(call, text);
        this.show(call);
      },
      task: (id, request) => void this.handOver(call, id, request).catch((error) => {
        console.error('call: could not hand work over', error);
        call.voice?.tell('I could not start this. Please try it again.', id);
      }),
      cost: (cents) => this.pay(call, state, cents),
      closed: (dropped) => this.finish(call, dropped ? 'The connection broke.' : undefined),
      sound: (pcm) => {
        if (call.ending) return;
        // Bound the queue when the browser is suspended or the stream stops draining.
        const limit = 24_000 * 2 * 8;
        if (call.sound) {
          if (call.sound.writableLength > limit) call.sound.destroy();
          else call.sound.write(part(pcm));
        } else {
          call.early.push(pcm);
          call.buffered = (call.buffered ?? 0) + pcm.length;
          while (call.buffered > limit && call.early.length) call.buffered -= call.early.shift()?.length ?? 0;
        }
      },
      hush: () => {
        call.round += 1;
        for (const { now, voice } of call.speakers.values()) {
          if (now) void voice.then((line) => line.hush?.());
          now?.speech.end();
        }
        call.early = [];
        call.buffered = 0;
        call.sound?.write(part(Buffer.alloc(0)));
      },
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
    const approval = this.deps.repo.listPendingApprovals(organizationId).find(({ threadId }) => threadId === state.threadId);
    if (approval) {
      call.voice?.tell(pressAButton(this.stepOf(call, approval)), taskId);
      return;
    }
    if (!content) {
      if (!state.working.length) call.voice?.tell('I did not hear that. Please say it again.', taskId);
      return;
    }
    // One answer comes for the work and its changes. The working agent reads this message before its next step.
    if (call.tasks.length) call.voice?.note?.(CHANGED, taskId);
    else call.tasks.push(taskId);
    this.deps.conversations.sendDirectMessage({
      organizationId,
      senderId: state.personId,
      recipientId: state.agentId,
      content,
      metadata: { onCall: true },
    });
  }

  /** Finds out who answers before the person is done, so that the answer comes sooner. */
  private guess(call: LiveCall, text: string): void {
    clearTimeout(call.guessing);
    call.guessing = setTimeout(() => {
      const words = plain(text);
      if (!words || call.ending || call.state.askNext || call.guess?.words === words) return;
      const choice = this.choose(call, this.messageOf(call, text));
      call.guess = { words, choice };
      if (isDirect(call.account.provider)) return;
      // Its voice connects while the person speaks. A problem shows when it has to answer.
      void choice.then(({ ids: [id] }) => id && !call.ending && this.speakerOf(call, id)).catch(() => undefined);
    }, STEADY_MS).unref();
  }

  private messageOf({ organizationId, state }: LiveCall, content: string): Message {
    return buildMessage({
      organizationId,
      threadId: state.threadId,
      channelId: state.threadId,
      senderId: state.personId,
      senderKind: 'human',
      kind: 'human',
      content,
      metadata: { onCall: true },
    });
  }

  /** Who answers these words. It can be nobody. */
  private async choose(call: LiveCall, message: Message): Promise<Choice> {
    const agents = this.agentsOf(call);
    const named = agents.find(({ name }) => nameIn(name).test(message.content));
    if (named) return { ids: [named.id] };
    const ready = agents
      .filter(({ id }) => this.deps.repo.getChannelMemberMode(call.organizationId, call.state.threadId, id) !== 'passive')
      .map(({ id }) => id);
    let problem: string | undefined;
    try {
      const ids = await this.deps.decide(message, ready);
      if (ids) return { ids, ...(ids.length ? {} : { unanswered: { undecided: false } }) };
    } catch (error) {
      problem = error instanceof NoDecisionError ? error.message : undefined;
    }
    // With one agent there is nothing to decide.
    return ready.length === 1 ? { ids: ready } : { ids: [], unanswered: { undecided: true, problem } };
  }

  /** Brings words that were said to a channel into its chat, and to the agent that answers them. */
  private async route(call: LiveCall, text: string): Promise<void> {
    clearTimeout(call.guessing);
    const { state, guess } = call;
    call.guess = undefined;
    if (!plain(text)) return;
    const pressed = state.askNext;
    state.askNext = undefined;
    state.unanswered = undefined;
    const message = this.deps.conversations.publishMessage(this.messageOf(call, text), undefined, undefined, { wakePolicy: 'never' });
    // "Kofi, stop" stops Kofi, and "Stop" stops everybody. Nobody answers that.
    const named = this.agentsOf(call).find(({ name }) => nameIn(name).test(text));
    const order = { ...message, content: named ? text.replace(nameIn(named.name), '') : text, mentions: named ? [named.id] : [] };
    if (isStopRequest(this.deps.repo, order)) {
      call.stopped++;
      call.asked = undefined;
      call.owed.clear();
      this.deps.stopWork(order);
      return;
    }
    const { stopped } = call;
    call.asked = message;
    const { ids, unanswered } = pressed ? { ids: [pressed] } : await (guess?.words === plain(text) ? guess.choice : this.choose(call, message));
    // A late decision must not restart work after 'stop' or speak over a newer answer.
    if (state.ended || stopped !== call.stopped || (call.asked !== message && !isDirect(call.account.provider))) return;
    const answering = ids.length ? ids : [...call.owed];
    call.owed.clear();
    if (call.asked === message) state.unanswered = answering.length ? undefined : unanswered;
    this.reply(call, message, answering);
    this.show(call);
  }

  private finish(call: LiveCall, problem?: string): void {
    const { state, organizationId } = call;
    // Closing the voice reports its last costs, and then comes here again.
    if (call.ending) return;
    call.ending = true;
    this.connecting.delete(call);
    const started = this.calls.delete(state.id);
    clearTimeout(call.gone);
    clearTimeout(call.guessing);
    for (const { timer } of call.works.values()) clearTimeout(timer);
    call.voice?.close();
    for (const { voice, now, idle } of call.speakers.values()) {
      clearTimeout(idle);
      now?.speech.end();
      void voice.then((line) => line.close(), () => undefined);
    }
    call.sound?.end();
    const { id, agentId, personId, threadId, startedAt } = state;
    const ended: Omit<CallRecord, 'lines'> = {
      id,
      agentId,
      personId,
      seconds: Math.round((Date.now() - Date.parse(startedAt)) / 1000),
      ...(state.cents ? { cents: Math.round(state.cents * 100) / 100 } : {}),
      ...(problem ? { problem } : {}),
    };
    state.ended = ended;
    state.working = [];
    this.show(call);
    if (call.trial || !started) return;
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

  private show({ organizationId, state, lines }: LiveCall): void {
    const first = Math.max(0, lines.length - SHOWN_LINES);
    state.lines = lines.slice(first).map((line, index) => ({ ...line, at: first + index }));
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
    return key ? { provider, key, baseUrl: status.baseUrl } : undefined;
  }

  /** Every agent has its own voice: the chosen one, or the next in the list. Each family of models has its own voices. */
  private voices(team: AgentTeamHandle, organizationId: string, model: string): Map<string, string> {
    const known = voicesOf(model);
    const chosen = Object.fromEntries(Object.entries(team.config.policies.voices ?? {}).filter(([, voice]) => known.includes(voice)));
    const agents = this.deps.repo.listMembers(organizationId).filter(({ kind }) => kind === AGENT_KIND);
    const taken = new Set(Object.values(chosen));
    const voices = new Map<string, string>();
    for (const [index, { id }] of agents.entries()) {
      const own = known[index % known.length] ?? known[0];
      // Somebody chose this voice for another agent, so this one takes a free voice from the end of the list.
      const automatic = taken.has(own) ? ([...known].reverse().find((voice) => !taken.has(voice)) ?? own) : own;
      voices.set(id, chosen[id] ?? automatic);
      if (automatic !== own) taken.add(automatic);
    }
    for (const { id, retiredAt } of agents) if (retiredAt) voices.delete(id);
    return voices;
  }

  private voiceOf({ organizationId, model }: Pick<LiveCall, 'organizationId' | 'model'>, memberId: string): string {
    return this.voices(this.team(organizationId), organizationId, model).get(memberId) ?? voicesOf(model)[0];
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

  /** The names of the services that this agent can use in its work. */
  private servicesOf = ({ organizationId, id }: Member) =>
    this.deps.repo.listAttachedServersForSpirit(organizationId, id, 'worker').map(({ server }) => server.name);

  private history({ organizationId, state }: LiveCall) {
    const { data } = this.deps.repo.listMessages(organizationId, state.threadId, undefined, 50);
    return filterVisibleMessages(data)
      .filter(({ kind, content }) => kind !== 'system' && content.trim())
      .slice(-EARLIER_MESSAGES)
      .map(({ senderId, content }) => ({
        memberId: senderId,
        from: senderId === state.personId ? ('person' as const) : ('agent' as const),
        text: content.slice(0, 1_000),
      }));
  }
}

/** Why a provider gave no voice, for people. */
function refusal(error: unknown, { provider, model }: Decider, { baseUrl }: VoiceAccount): CallError {
  const { code, message } = describeRunFailure(error, { providerKind: provider, model, baseUrl });
  console.error('call: no voice', error);
  const { statusCode, reason } = error as { statusCode?: number; reason?: string };
  // The key works, but the account may not use this model.
  if (statusCode === 403 && code !== 'no_credit') {
    const name = providerDisplayName(provider);
    return new CallError(reason ? `${name} does not allow this call: ${reason}` : `${name} does not allow this call. Choose another voice model, or check what your key may use.`);
  }
  return new CallError(code ? message : `${providerDisplayName(provider)} could not start this voice model. Try again, or choose another one.`);
}

/** Not every browser plays a WAV file of unknown length, so a short one waits for its end. */
async function wholeFile(sound: Response): Promise<Response> {
  const { headers } = sound;
  if (headers.get('content-type') !== 'audio/wav') return sound;
  const file = Buffer.from(await sound.arrayBuffer());
  if (file.length <= WAV_START) throw new CallError('This voice said nothing. Try again, or choose another voice model.');
  file.writeUInt32LE(file.length - 8, 4);
  file.writeUInt32LE(file.length - WAV_START, WAV_START - 4);
  return new Response(file, { headers });
}

/** The providers with live models, the best choice first. */
const PROVIDERS = [...new Set(VOICE_MODELS.map(({ provider }) => provider))];
/** A dated copy of a model that the list also has without the date. */
const SNAPSHOT = /-\d{4}-\d{2}-\d{2}$/;

/** How OpenRouter names the models of other providers. It takes the prices of their makers. */
const AT_OPENROUTER: Record<string, string> = { openrouter: '', vercel: '', openai: 'openai/', google: 'google/', meta: 'meta/' };

/** What the model costs today. OpenRouter tells everyone, without a key. The lists of models have no price. */
async function publishedPrice({ provider, baseUrl }: VoiceAccount, model: string): Promise<VoicePrice | undefined> {
  const maker = AT_OPENROUTER[provider];
  // Another address can have other prices.
  if (maker === undefined || (baseUrl && provider !== 'openrouter')) return undefined;
  try {
    const response = await fetch(`${baseUrl?.replace(/\/$/, '') ?? ROUTERS.openrouter.baseUrl}/models/${maker}${model}/endpoints`, {
      signal: AbortSignal.timeout(PRICE_WAIT_MS),
    });
    const { data } = (await response.json()) as { data?: { description?: string; endpoints?: Pick<LivePricing, 'pricing'>[] } };
    return livePrice(model, { description: data?.description, pricing: data?.endpoints?.[0]?.pricing });
  } catch {
    return undefined;
  }
}

const describeModel = (provider: string, model: string, name?: string, price = knownPrice(provider, model)): VoiceModel => ({
  provider,
  model,
  name: name ?? VOICE_MODELS.find((item) => item.provider === provider && item.model === model)?.name ?? model,
  maker: providerDisplayName(provider),
  ...price,
  ...(isDirect(provider) ? {} : { relayed: true }),
});

const knownModels = (provider: string) =>
  VOICE_MODELS.filter((item) => item.provider === provider).map(({ model }) => describeModel(provider, model));

/** A voice said this, and the sound takes longer than the words. */
const spoke = (call: LiveCall, text: string) => void (call.quietAt = Math.max(Date.now(), call.quietAt) + text.length * CHARACTER_MS);

/** The length of the start of a WAV file, before the sound. */
const WAV_START = 44;
/** One moment without sound. */
const SILENCE = Buffer.alloc(2);
const part = (pcm: Buffer) => {
  const length = Buffer.alloc(4);
  length.writeUInt32LE(pcm.length);
  return Buffer.concat([length, pcm]);
};

const MARKS: Record<string, string> = { '，': ',', '、': ',', '。': '.', '？': '?', '！': '!', '：': ':', '；': ';' };
/** Some models that write down words put Chinese marks into every language. */
export const tidy = (text: string) =>
  /[\p{scx=Han}\p{scx=Hiragana}\p{scx=Katakana}\p{scx=Hangul}]/u.test(text.replace(/[，、。？！：；]/g, ''))
    ? text.trim()
    : text.replace(/([，、。？！：；])\s*/g, (_, mark: string) => `${MARKS[mark]} `).trim();

/** Only the words, to see whether two texts say the same. */
const plain = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

const nameIn = (name: string) => new RegExp(`(?<![\\p{L}\\p{N}])${escape(name)}(?![\\p{L}\\p{N}])`, 'iu');
const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** `others` are the agents that are on the call too. */
function instructionsFor(team: AgentTeamHandle, agent: Member, person: Member, services: string[], others: Member[] = []): string {
  const role = team.getRole(agent.roleName);
  const tools = role ? listEffectiveAgentToolIds(role) : [];
  const colleagues = others.map(({ name, roleName }) => `${name} (${team.getRole(roleName)?.title ?? 'agent'})`);
  return [
    `You are ${agent.name}, ${role?.title ?? 'an agent'}. You are on a voice call with ${person.name}, a colleague.`,
    colleagues.length > 0 &&
      `Also on this call: ${colleagues.join(', ')}. What everybody says comes to you as text after their names. You speak only as ${agent.name}. Answer in one or two short sentences, do not repeat what somebody said, and name a colleague who knows it better.`,
    role?.instructions && `Your role:\n${role.instructions.slice(0, 8_000)}`,
    `How you talk:
- Talk like a colleague on the phone: short sentences, no lists, in the language of ${person.name}.
- Say "I". You are the same agent that does the work, so the steps of the work are your steps. Never speak of a backend, a tool or another agent that does your work.
- Offer nothing that nobody asked for, and do not fill a silence.
What you can do:
- You do real work on this call: hand it over with \`hand_over_work\`, or delegate it when you have no such tool. Your work has these tools: ${tools.filter((id) => id !== 'computer' || isComputerAvailable()).join(', ')}.${services.length ? ` It also has these connected services: ${services.join(', ')}.` : ''}
${tools.includes('computer') && isComputerAvailable() ? `- You control the Mac of ${person.name}: your work opens apps and websites, presses, clicks, types and reads the screen, in Safari, Chrome and any other app. When ${person.name} asks for that, hand it over at once.\n` : ''}- Never say that you cannot do something, have no access or have no tool, and never ask ${person.name} to do it, before you handed it over and its result says so. An earlier message or call that says you cannot can be out of date, so hand it over again.
- By yourself you know only this conversation and the messages before it. For everything else, such as facts, files, a check or a change, hand the work over. Say in a few words what you do now, for example "One moment, I check the refunds."
- When ${person.name} changes, corrects or adds something while you work, hand it over again at once. What is only said on the call does not reach the work.
- While you work, the app tells you your steps. They are only for you: say nothing about them until ${person.name} asks or the app tells you to. When ${person.name} asks what you do or what you found so far, answer from them in one or two sentences. Without a step, say that you just started.
- Say only what the steps and results show. Never make up a step, a result or a reason. Never say that you cannot see your steps, and never blame the app.
- Never guess a result, and never say that something is done before the result is there.
- When a step needs an approval, say what it is for and ask ${person.name} to press a button on the screen. A spoken yes does not approve anything.`,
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
