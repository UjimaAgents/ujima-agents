import { EventEmitter } from "node:events";
import { afterEach, describe, expect, it, vi } from "vitest";

const { socket } = vi.hoisted(() => ({ socket: { current: null as unknown as FakeSocket } }));
vi.mock("socket.io-client", () => ({ io: () => socket.current }));
vi.mock("./ujima-daemon", () => ({ daemonBaseUrl: () => "", readDaemonBearerToken: () => "" }));

import { createSocketEventStream } from "./socket-event-stream";

type Answer = (error: Error | null, reply?: { ok: boolean; message?: string }) => void;

class FakeSocket extends EventEmitter {
  answer?: Answer;
  timeout() {
    return { emit: (_event: string, _body: unknown, answer: Answer) => (this.answer = answer) };
  }
  connect = vi.fn();
  disconnect() {}
}

function open() {
  socket.current = new FakeSocket();
  const abort = new AbortController();
  const response = createSocketEventStream(new Request("http://localhost", { signal: abort.signal }), {
    subscription: { organizationId: "org-1", memberId: "ana" },
  });
  const read = async () => {
    abort.abort();
    return (await response.text()).split("\n\n").filter(Boolean).map((line) => JSON.parse(line.slice(6)));
  };
  return { socket: socket.current, read };
}

describe("createSocketEventStream", () => {
  afterEach(() => vi.restoreAllMocks());

  it("is not ready until the daemon confirms the subscription", async () => {
    const waiting = open();
    waiting.socket.emit("connect");
    expect(await waiting.read()).toEqual([]);

    const confirmed = open();
    confirmed.socket.emit("connect");
    confirmed.socket.answer?.(null, { ok: true });
    expect(await confirmed.read()).toEqual([{ type: "ready" }]);
  });

  it("connects again and is ready again after the daemon restarted", async () => {
    const { socket, read } = open();
    socket.emit("connect");
    socket.answer?.(null, { ok: true });
    socket.emit("disconnect", "transport close");
    expect(socket.connect).not.toHaveBeenCalled();
    socket.emit("disconnect", "io server disconnect");
    expect(socket.connect).toHaveBeenCalledOnce();
    socket.emit("connect");
    socket.answer?.(null, { ok: true });
    expect(await read()).toEqual([{ type: "ready" }, { type: "ready" }]);
  });

  it("reports a refused or unanswered subscription", async () => {
    const refused = open();
    refused.socket.emit("connect");
    refused.socket.answer?.(null, { ok: false, message: "Organization not found: org-1" });
    expect(await refused.read()).toEqual([{ type: "error", message: "Organization not found: org-1" }]);

    const silent = open();
    silent.socket.emit("connect");
    silent.socket.answer?.(new Error("operation has timed out"));
    expect(await silent.read()).toEqual([{ type: "error", message: "operation has timed out" }]);
  });

  it("sends nothing after the browser closed the stream", async () => {
    socket.current = new FakeSocket();
    const response = createSocketEventStream(new Request("http://localhost"), {
      subscription: { organizationId: "org-1", memberId: "ana" },
    });
    socket.current.emit("connect");
    await response.body?.cancel();
    expect(() => socket.current.answer?.(new Error("socket has been disconnected"))).not.toThrow();
  });
});
