import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  openWorkspaceLiveStream,
  subscribeWorkspaceLiveEvents,
  subscribeWorkspaceReconnect,
} from "./live-events";

class FakeEventSource {
  static CLOSED = 2;
  static opened: FakeEventSource[] = [];
  readyState = 1;
  onopen?: () => void;
  onerror?: () => void;
  onmessage?: (event: { data: string }) => void;
  constructor(readonly url: string) {
    FakeEventSource.opened.push(this);
  }
  close() {
    this.readyState = FakeEventSource.CLOSED;
  }
  send(envelope: unknown) {
    this.onmessage?.({ data: JSON.stringify(envelope) });
  }
}

describe("workspace live stream", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    FakeEventSource.opened = [];
    vi.stubGlobal("EventSource", FakeEventSource);
    vi.stubGlobal(
      "window",
      Object.assign(new EventTarget(), {
        setTimeout: (...args: Parameters<typeof setTimeout>) => setTimeout(...args),
        clearTimeout: (timer: number) => clearTimeout(timer),
      }),
    );
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("publishes events, and reopens and announces the gap after the stream closes", () => {
    const events = vi.fn();
    const reconnected = vi.fn();
    const problems: (string | null)[] = [];
    subscribeWorkspaceLiveEvents(events);
    subscribeWorkspaceReconnect(reconnected);
    const close = openWorkspaceLiveStream("org 1", (problem) => problems.push(problem));

    const [first] = FakeEventSource.opened;
    expect(first?.url).toBe("/api/notifications/stream?organizationId=org%201");
    first?.onopen?.();
    first?.send({ type: "ready" });
    first?.send({ type: "socket", event: "workflow:run_updated", payload: { id: 1 } });
    expect(events).toHaveBeenCalledWith({ event: "workflow:run_updated", payload: { id: 1 } });
    expect(reconnected).not.toHaveBeenCalled();
    expect(problems.at(-1)).toBeNull();

    first?.close();
    first?.onerror?.();
    expect(problems.at(-1)).toMatch(/disconnected/);
    vi.advanceTimersByTime(3_000);
    const second = FakeEventSource.opened[1];
    second?.send({ type: "ready" });
    expect(reconnected).toHaveBeenCalledTimes(1);
    expect(problems.at(-1)).toBeNull();

    close();
    expect(second?.readyState).toBe(FakeEventSource.CLOSED);
  });
});
