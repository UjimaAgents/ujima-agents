import WebSocket from 'ws';
import {
  isOpenAIResponsesTerminalEvent,
  parseOpenAIResponsesEvent,
  stripOpenAIResponsesTransportFields,
  type OpenAIResponsesRequestBody,
  type OpenAIResponsesStreamEvent,
} from './openai-responses.js';

const PROTOCOL = 'responses_websockets=2026-02-06';
const ATTEMPTS = 3;
const CONNECT_TIMEOUT_MS = 15_000;
/** The longest silence during an answer. */
const SILENCE_TIMEOUT_MS = 5 * 60_000;
/** How long a socket waits for the next step of a run while its tools work. */
const KEEP_OPEN_MS = 60_000;
/** After sockets failed, the whole process uses HTTP for this long. */
const HTTP_ONLY_MS = 5 * 60_000;

let httpOnlyUntil = 0;

/** For tests: sockets are tried again at once. */
export function allowCodexSockets(): void {
  httpOnlyUntil = 0;
}

function pauseSockets(): void {
  httpOnlyUntil = Date.now() + HTTP_ONLY_MS;
}

/** The server answered, but not with a socket. HTTP then brings its reason. */
class SocketRefused extends Error {
  constructor(readonly status: number | undefined) {
    super(`Codex refused the WebSocket (${status})`);
  }
}

type Ask = (
  url: URL,
  headers: Headers,
  body: OpenAIResponsesRequestBody,
  signal: AbortSignal | undefined,
) => Promise<ReadableStream<Uint8Array> | null>;

/**
 * Asks Codex over WebSockets. The answer is null when the request has to go over HTTP instead.
 * One socket stays open while a run works on the tools of a step. It never serves two requests at once.
 */
export function codexSockets(): Ask {
  let waiting: { socket: WebSocket; owner: string; since: number; timer: NodeJS.Timeout } | undefined;

  const takeWaiting = (owner: string) => {
    if (!waiting) return undefined;
    const { socket, timer, ...kept } = waiting;
    waiting = undefined;
    clearTimeout(timer);
    // The clock and not only the timer decides, because timers stop while the computer sleeps.
    const usable =
      kept.owner === owner && socket.readyState === WebSocket.OPEN && Date.now() - kept.since < KEEP_OPEN_MS;
    if (usable) return socket;
    socket.terminate();
    return undefined;
  };
  const keepOpen = (socket: WebSocket, owner: string) => {
    if (waiting) {
      socket.terminate();
      return;
    }
    const timer = setTimeout(() => takeWaiting(''), KEEP_OPEN_MS);
    timer.unref?.();
    waiting = { socket, owner, since: Date.now(), timer };
  };

  return async (url, headers, body, signal) => {
    if (Date.now() < httpOnlyUntil) return null;
    // The sign-in and the conversation are fixed when a socket opens.
    const owner = `${url} ${headers.get('authorization')} ${headers.get('session-id')}`;
    const done = (socket: WebSocket) => keepOpen(socket, owner);

    const kept = takeWaiting(owner);
    if (kept) {
      try {
        return await askOnSocket(kept, body, signal, true, done);
      } catch (error) {
        if (signal?.aborted) throw error;
      }
    }
    for (let attempt = 0; attempt < ATTEMPTS; attempt += 1) {
      try {
        return await askOnSocket(await openSocket(url, headers, signal), body, signal, false, done);
      } catch (error) {
        if (signal?.aborted) throw error;
        if (!(error instanceof SocketRefused)) continue;
        // A new sign-in can open the next socket. Every other refusal is about sockets or lasts longer.
        if (error.status === 401) return null;
        break;
      }
    }
    pauseSockets();
    return null;
  };
}

function openSocket(url: URL, headersInit: Headers, signal: AbortSignal | undefined): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const headers: Record<string, string> = Object.fromEntries(headersInit);
    headers['openai-beta'] ??= PROTOCOL;
    delete headers['content-length'];
    const socket = new WebSocket(url.toString().replace(/^http/, 'ws'), {
      headers,
      handshakeTimeout: CONNECT_TIMEOUT_MS,
    });
    const settle = () => signal?.removeEventListener('abort', onAbort);
    const fail = (error: Error) => {
      settle();
      reject(error);
      socket.terminate();
    };
    const onAbort = () => fail(new DOMException('Aborted', 'AbortError'));
    signal?.addEventListener('abort', onAbort, { once: true });
    // This listener stays: an error on a waiting socket would otherwise end the process.
    socket.on('error', fail);
    socket.on('unexpected-response', (_request, response) => fail(new SocketRefused(response.statusCode)));
    socket.on('open', () => {
      settle();
      resolve(socket);
    });
    if (signal?.aborted) onAbort();
  });
}

/** Resolves on the server's first event, so a failure before that leaves the caller free to ask again. */
function askOnSocket(
  socket: WebSocket,
  body: OpenAIResponsesRequestBody,
  signal: AbortSignal | undefined,
  reused: boolean,
  keepOpen: (socket: WebSocket) => void,
): Promise<ReadableStream<Uint8Array>> {
  return new Promise((resolve, reject) => {
    const encoder = new TextEncoder();
    let controller!: ReadableStreamDefaultController<Uint8Array>;
    let started = false;
    let done = false;
    let callsTools = false;
    let silence: ReturnType<typeof setTimeout> | undefined;

    const release = (keep = false) => {
      done = true;
      clearTimeout(silence);
      signal?.removeEventListener('abort', onAbort);
      socket.off('error', fail);
      socket.off('close', onClose);
      socket.off('message', onMessage);
      if (keep) keepOpen(socket);
      else socket.terminate();
    };
    const fail = (error: Error) => {
      if (done) return;
      release();
      if (!started) return reject(error);
      // The step is asked again from the start, and then it should not break in the same way.
      if (!signal?.aborted) pauseSockets();
      controller.error(error);
    };
    const onAbort = () => fail(new DOMException('Aborted', 'AbortError'));
    const onClose = (code: number, reason: Buffer) =>
      fail(new Error(`Codex WebSocket closed (${code}: ${reason.toString()})`));
    const waitForMore = () => {
      clearTimeout(silence);
      silence = setTimeout(() => fail(new Error('Codex WebSocket idle timeout')), SILENCE_TIMEOUT_MS);
    };
    const onMessage = (data: WebSocket.RawData, isBinary: boolean) => {
      if (isBinary) return fail(new Error('Unexpected binary Codex WebSocket frame'));
      waitForMore();
      const text = data.toString();
      const event = parseOpenAIResponsesEvent(text);
      if (!started) {
        // A socket can be too old, or its sign-in may have ended. Then the request has not begun.
        const status = event?.type === 'error' ? errorStatus(event) : undefined;
        if (event?.type === 'error' && (reused || status === 401)) return fail(new SocketRefused(status));
        started = true;
        resolve(stream);
      }
      controller.enqueue(encoder.encode(`data: ${text.replace(/\r?\n/g, '\ndata: ')}\n\n`));
      if (!event) return;
      const { type } = event;
      if (type === 'response.output_item.done') {
        callsTools ||= (event.item as { type?: string } | undefined)?.type === 'function_call';
      }
      if (isOpenAIResponsesTerminalEvent(event)) {
        // Only an answer that calls tools is followed by another step.
        release(callsTools && (type === 'response.completed' || type === 'response.done'));
        controller.close();
      }
    };
    const stream = new ReadableStream<Uint8Array>({
      start: (c) => {
        controller = c;
      },
      cancel: () => {
        if (!done) release();
      },
    });

    if (signal?.aborted) return onAbort();
    signal?.addEventListener('abort', onAbort, { once: true });
    socket.on('error', fail);
    socket.on('close', onClose);
    socket.on('message', onMessage);
    waitForMore();
    const payload = { type: 'response.create', ...stripOpenAIResponsesTransportFields(body) };
    socket.send(JSON.stringify(payload), (error?: Error | null) => {
      if (error) fail(error);
    });
  });
}

function errorStatus(event: OpenAIResponsesStreamEvent): number | undefined {
  const status = event.status ?? event.status_code;
  return typeof status === 'number' ? status : undefined;
}
