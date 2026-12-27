import { refusalOf } from './line.js';
import { HAND_OVER, type ServerEvent, type VoiceEvents } from './types.js';

/**
 * How a provider takes words that do not come from the person.
 * - `system`: as a message of the system.
 * - `user`: only as a message of the person.
 * - `instructions`: with the request for an answer.
 */
export type Nudge = 'system' | 'user' | 'instructions';

export const sayThis = (text: string) => `Say this to the person now, in your own words: ${text}`;
export const fromApp = (text: string) => `[From the app, not from the person] ${text}`;
export const readThis = (text: string) => `Read this text aloud now, word for word. Add nothing and leave nothing out:\n\n${text}`;

const pcm = (event: ServerEvent) => Buffer.from(String(event.delta), 'base64');

interface TalkOptions {
  send: (event: object) => void;
  events: VoiceEvents;
  nudge?: Nudge;
  /** The message that carries the result of handed-over work. */
  result?: (id: string, text: string) => object;
  /** Whether the voice speaks about a result without being asked. */
  resultSpeaks?: boolean;
  /** Counts the cost of an answer. */
  spent?: (response: unknown) => void;
}

/** A conversation in the Realtime protocol of OpenAI, which other providers speak too. */
export function realtimeTalk({ send, events, nudge = 'system', result, resultSpeaks = false, spent }: TalkOptions) {
  let speaking = false;
  let late = false;
  /** An answer was asked for and did not start yet. Counts only with a provider that says when an answer starts. */
  let asked = false;
  let saysStart = false;
  /** Nobody wants this answer any more, but it did not start yet. */
  let unwanted = false;
  let hearing = '';
  const next: object[] = [];
  const request = (event: object) => {
    asked = saysStart;
    send(event);
  };
  // The provider refuses a new answer while another one goes on.
  const reply = (instructions?: string) => {
    const event = { type: 'response.create', ...(instructions ? { response: { instructions } } : {}) };
    if (!speaking && !asked) request(event);
    // One answer speaks about everything that came until then.
    else if (instructions || !next.length) next.push(event);
  };
  const message = (role: string, type: string, text: string) =>
    send({ type: 'conversation.item.create', item: { type: 'message', role, content: [{ type, text }] } });
  const inform = (text: string) =>
    nudge === 'system' ? message('system', 'input_text', text) : message('user', 'input_text', fromApp(text));
  const ask = (text: string) => {
    if (nudge === 'instructions') return reply(text);
    inform(text);
    reply();
  };
  /** The result that was sent last. A provider can forget the task, for example when the person interrupted. */
  let settled: { text: string; aloud: boolean } | undefined;
  const settle = (taskId: string, text: string, aloud = false) => {
    settled = { text, aloud };
    send({
      type: 'conversation.item.create',
      item: result?.(taskId, text) ?? { type: 'function_call_output', call_id: taskId, output: text },
    });
  };
  const goOn = () => {
    const waiting = next.shift();
    if (waiting) request(waiting);
    else events.quiet?.();
  };
  let works = 0;
  const onEvent = (event: ServerEvent) => {
    switch (event.type) {
      case 'input_audio_buffer.speech_started':
        // What is still on its way belongs to the answer that the person just stopped.
        late = true;
        hearing = '';
        events.hush?.();
        return events.heard('', false);
      case 'conversation.item.input_audio_transcription.delta':
        return events.hearing((hearing += String(event.delta ?? '')));
      case 'conversation.item.input_audio_transcription.completed':
        hearing = '';
        return events.heard(String(event.transcript ?? ''), true);
      // Some providers still use the first names of these two.
      case 'response.output_audio_transcript.delta':
      case 'response.audio_transcript.delta':
        return late ? undefined : events.said(String(event.delta));
      case 'response.output_audio.delta':
      case 'response.audio.delta':
        return late ? undefined : events.sound?.(pcm(event));
      case 'response.function_call_arguments.done': {
        let request: string | undefined;
        try {
          request = (JSON.parse(String(event.arguments)) as { request?: string }).request;
        } catch {
          // Then the words of the person are the request.
        }
        return events.task(String(event.call_id ?? `work_${++works}`), request);
      }
      case 'conversation.delegation.created':
      case 'openrouter.delegation.created':
        return events.task(String(event.delegation_id));
      case 'response.created':
        saysStart = speaking = true;
        asked = false;
        late = unwanted;
        if (unwanted) send({ type: 'response.cancel' });
        unwanted = false;
        return;
      case 'error': {
        const { param } = (event.error ?? event) as { param?: string | null };
        if (settled && /(call|delegation)_id$/.test(param ?? '')) {
          // Without its task the result still has to reach the voice, or the person waits forever.
          const { text, aloud } = settled;
          settled = undefined;
          return aloud ? ask(sayThis(text)) : inform(text);
        }
        // The answer that was asked for does not come.
        if (!asked || !refusalOf(event)) return;
        asked = unwanted = false;
        return goOn();
      }
      case 'response.done':
        speaking = false;
        spent?.(event.response);
        return goOn();
    }
  };
  return {
    onEvent,
    message,
    reply,
    ask,
    hush() {
      next.length = 0;
      if (speaking && !late) send({ type: 'response.cancel' });
      late = speaking;
      unwanted = asked;
    },
    tell(text: string, taskId?: string) {
      if (!taskId) return ask(sayThis(text));
      settle(taskId, text, true);
      if (!resultSpeaks) reply();
    },
    /** An item alone asks for no answer. Only `response.create` does. */
    note: (text: string, taskId?: string) => (taskId ? settle(taskId, text) : inform(text)),
  };
}

export const REALTIME_TOOL = { type: 'function', ...HAND_OVER };

/** A conversation in the protocol of GPT-Live, which listens and speaks at the same time. */
export function liveTalk({ send, events, centsPerMinute }: { send: (event: object) => void; events: VoiceEvents; centsPerMinute?: number }) {
  const started = Date.now();
  const cost = (seconds: number | undefined) => {
    if (seconds !== undefined && centsPerMinute) events.cost((seconds / 60) * centsPerMinute);
  };
  return {
    /** Returns true when the provider ended the call. */
    onEvent(event: ServerEvent): boolean {
      if (event.type === 'session.input_transcript.delta') events.heard(String(event.delta), false);
      else if (event.type === 'session.output_transcript.delta') events.said(String(event.delta));
      else if (event.type === 'session.output_audio.delta') events.sound?.(pcm(event));
      else if (event.type === 'session.delegation.created') events.task((event.delegation as { id: string }).id);
      else if (event.type === 'session.usage.updated' || event.type === 'session.closed') {
        cost((event.usage as { seconds?: number } | undefined)?.seconds);
      }
      return event.type === 'session.closed';
    },
    tell: (text: string, taskId?: string) =>
      send({ type: 'session.commentary.append', delegation_id: taskId ?? null, content: text }),
    /** https://developers.openai.com/api/docs/guides/live-delegation: facts that it can use later without saying them now. */
    note(text: string, taskId?: string) {
      // Work without a result of its own needs no answer here.
      if (!taskId) send({ type: 'session.thinking.append', delegation_id: null, content: text });
    },
    farewell() {
      // The provider counts the last seconds too late for the card in the chat.
      cost((Date.now() - started) / 1_000);
      send({ type: 'session.close' });
    },
  };
}
