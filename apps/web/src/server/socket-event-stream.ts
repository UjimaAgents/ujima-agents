import { io } from "socket.io-client";
import {
  SocketEventNames,
  SocketEventSchemas,
  type SocketEventName,
} from "@ujima/shared";
import type { SocketSubscribe } from "@ujima/api-schema";
import { daemonBaseUrl, readDaemonBearerToken } from "./ujima-daemon";

interface SocketEventStreamOptions {
  subscription: SocketSubscribe;
  events?: readonly SocketEventName[];
  shouldForward?: (event: SocketEventName, payload: unknown) => boolean;
}

const SUBSCRIBE_TIMEOUT_MS = 5_000;
const ALL_SOCKET_EVENTS = Object.values(SocketEventNames) as SocketEventName[];

export function createSocketEventStream(
  request: Request,
  options: SocketEventStreamOptions,
): Response {
  const encoder = new TextEncoder();
  let socket: ReturnType<typeof io> | null = null;
  let closed = false;

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const send = (envelope: unknown) => {
        if (!closed) {
          controller.enqueue(encoder.encode(`data: ${JSON.stringify(envelope)}\n\n`));
        }
      };
      const close = () => {
        if (closed) return;
        closed = true;
        controller.close();
      };

      socket = io(daemonBaseUrl(), {
        path: "/events",
        transports: ["websocket"],
        auth: { token: readDaemonBearerToken() },
        reconnection: true,
        reconnectionAttempts: Infinity,
        reconnectionDelay: 1000,
        reconnectionDelayMax: 5000,
      });

      socket.on("connect", () => {
        // Ready means that the daemon joined the rooms: whatever a client loads
        // after this has no gap before the first event.
        socket
          ?.timeout(SUBSCRIBE_TIMEOUT_MS)
          .emit(
            "subscribe",
            options.subscription,
            (error: Error | null, reply?: { ok: boolean; message?: string }) => {
              if (!error && reply?.ok) send({ type: "ready" });
              else {
                send({
                  type: "error",
                  message: error?.message ?? reply?.message ?? "Live updates are unavailable.",
                });
              }
            },
          );
      });

      // A daemon that stops ends its connections itself, and socket.io then does not
      // connect again. Without this the page stays open but gets nothing more.
      socket.on("disconnect", (reason) => {
        if (reason === "io server disconnect" && !closed) socket?.connect();
      });

      for (const eventName of options.events ?? ALL_SOCKET_EVENTS) {
        socket.on(eventName, (payload: unknown) => {
          const parsed = SocketEventSchemas[eventName].safeParse(payload);
          if (!parsed.success || options.shouldForward?.(eventName, parsed.data) === false) return;
          send({ type: "socket", event: eventName, payload: parsed.data });
        });
      }

      socket.on("connect_error", (error) => {
        send({ type: "error", message: error instanceof Error ? error.message : String(error) });
      });

      request.signal.addEventListener("abort", () => {
        socket?.disconnect();
        close();
      });
    },
    cancel() {
      // Disconnecting answers a pending subscribe with an error; do not send it.
      closed = true;
      socket?.disconnect();
    },
  });

  return new Response(stream, {
    status: 200,
    headers: {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache, no-transform",
      connection: "keep-alive",
    },
  });
}
