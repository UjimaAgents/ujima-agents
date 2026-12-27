import WebSocket from 'ws';
import type { ServerEvent, VoiceEvents } from './types.js';

const CONNECT_TIMEOUT_MS = 5_000;
/** How long the provider has to say that it is ready. */
const READY_TIMEOUT_MS = 15_000;
/** How long the provider has to confirm the end of a call. */
const CLOSE_TIMEOUT_MS = 2_000;
const MAX_REASON = 10_000;

/** Why the provider did not take an event. Nothing when it only says that it leaves out a detail. */
export function refusalOf(event: ServerEvent): Error | undefined {
  if (event.type !== 'error') return undefined;
  const { message, code } = (event.error ?? event) as { message?: string; code?: string };
  return code === 'session_option_ignored' ? undefined : new Error(message ?? 'The provider refused the call.');
}

/** The provider's own words about why it accepts no connection. */
async function reasonOf(response: AsyncIterable<Buffer>): Promise<string | undefined> {
  let body = '';
  try {
    for await (const part of response) if ((body += part.toString()).length > MAX_REASON) break;
    const { error, message } = JSON.parse(body) as { error?: { message?: string } | string; message?: string };
    return (typeof error === 'string' ? error : error?.message) ?? message;
  } catch {
    return undefined;
  }
}

interface LineInput {
  url: string;
  headers?: Record<string, string>;
  /** A call that just started can need a moment until it accepts a connection. */
  attempts?: number;
  /** The first message. */
  hello?: object;
  /** Says whether this event means that the call can start. Without it, nobody waits. */
  isReady?: (event: ServerEvent) => boolean;
  readyTimeoutMs?: number;
  onEvent: (event: ServerEvent) => void;
  events: Pick<VoiceEvents, 'closed'>;
}

/** The daemon's own connection to a call. */
export function openLine({ url, headers, attempts = 1, hello, isReady, readyTimeoutMs = READY_TIMEOUT_MS, onEvent, events }: LineInput) {
  let socket: WebSocket | undefined;
  let over = false;
  let asked = false;
  let ready = !isReady;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let problem: Error | undefined;
  let settle: { resolve: () => void; reject: (error: Error) => void } | undefined;
  const waiting: string[] = hello ? [JSON.stringify(hello)] : [];
  const seen = new Set<string>();
  const start = isReady && new Promise<void>((resolve, reject) => (settle = { resolve, reject }));

  const finish = () => {
    if (over) return;
    over = true;
    clearTimeout(retry);
    clearTimeout(tooLate);
    socket?.close();
    if (ready) events.closed(!asked);
    else settle?.reject(problem ?? new Error('The provider closed the connection.'));
  };
  const tooLate = isReady && setTimeout(finish, readyTimeoutMs);
  const connect = (attempt: number) => {
    let opened = false;
    const next = new WebSocket(url, { headers, handshakeTimeout: CONNECT_TIMEOUT_MS });
    socket = next;
    next.on('open', () => {
      opened = true;
      for (const text of waiting.splice(0)) next.send(text);
    });
    next.on('message', (data: WebSocket.RawData) => {
      let event: ServerEvent;
      try {
        event = JSON.parse((data as Buffer).toString()) as ServerEvent;
      } catch {
        return;
      }
      // A connection starts with the events of the last seconds again.
      if (event.event_id && seen.has(event.event_id)) return;
      if (event.event_id) seen.add(event.event_id);
      if (over) return;
      const refused = refusalOf(event);
      if (refused) {
        problem = refused;
        console.warn('voice: the provider refused an event', event.error ?? event.message);
      }
      if (!ready && isReady?.(event)) {
        ready = true;
        clearTimeout(tooLate);
        settle?.resolve();
      }
      onEvent(event);
    });
    next.on('unexpected-response', (_request, response) => {
      const { statusCode } = response;
      void reasonOf(response).then((reason) => {
        problem = Object.assign(new Error(reason ?? `Unexpected server response: ${statusCode}`), { statusCode, reason });
        next.terminate();
      });
    });
    // "close" always follows, also when no connection was made.
    next.on('error', (error) => (problem ??= error));
    next.on('close', (_code, reason) => {
      if (reason.length) problem ??= new Error(reason.toString());
      if (!opened && !over && !asked && attempt < attempts) {
        retry = setTimeout(() => connect(attempt + 1), 200 * 2 ** attempt);
      } else finish();
    });
  };
  connect(1);

  return {
    /** Rejects when the provider refuses the call. */
    ready: start,
    send(event: object) {
      const text = JSON.stringify(event);
      if (socket?.readyState === WebSocket.OPEN) socket.send(text);
      else if (!over) waiting.push(text);
    },
    /** Sound that comes too early or too late is lost, like on a phone. */
    stream(chunk: object | Buffer) {
      if (ready && !asked && socket?.readyState === WebSocket.OPEN) socket.send(Buffer.isBuffer(chunk) ? chunk : JSON.stringify(chunk));
    },
    finish,
    /** Ends the call after `farewell` reached the provider. Without one, closing the line is the end. */
    close(farewell?: () => void) {
      if (over || asked) return;
      asked = true;
      if (!farewell) return finish();
      farewell();
      setTimeout(finish, CLOSE_TIMEOUT_MS).unref();
    },
  };
}
