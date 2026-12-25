import { describe, expect, it, vi } from "vitest";
import { createLiveLoader } from "./live-loader";

function deferred() {
  let resolve!: () => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<void>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

describe("createLiveLoader", () => {
  it("applies events that arrive during a load after its result, so old data cannot replace them", async () => {
    const log: string[] = [];
    const load = deferred();
    const loader = createLiveLoader<string>({
      load: async () => {
        await load.promise;
        log.push("history");
      },
      apply: (event) => log.push(event),
      onError: () => undefined,
    });

    loader.load();
    loader.receive("run completed");
    loader.receive("new message");
    expect(log).toEqual([]);

    load.resolve();
    await vi.waitFor(() => expect(log).toEqual(["history", "run completed", "new message"]));
    loader.receive("later");
    expect(log.at(-1)).toBe("later");
  });

  it("keeps events when a load fails or a newer load replaces it", async () => {
    const applied: string[] = [];
    const errors: unknown[] = [];
    const loads = [deferred(), deferred()];
    const signals: AbortSignal[] = [];
    const loader = createLiveLoader<string>({
      load: (signal) => loads[signals.push(signal) - 1]!.promise,
      apply: (event) => applied.push(event),
      onError: (error) => errors.push(error),
    });

    loader.load();
    loader.receive("one");
    loader.load();
    expect(signals.map((signal) => signal.aborted)).toEqual([true, false]);
    loads[0]!.reject(new Error("aborted"));
    loader.receive("two");
    await Promise.resolve();
    expect(applied).toEqual([]);

    loads[1]!.reject(new Error("offline"));
    await vi.waitFor(() => expect(applied).toEqual(["one", "two"]));
    expect(errors).toEqual([new Error("offline")]);
  });

  it("does nothing more after it is stopped", async () => {
    const applied: string[] = [];
    const load = deferred();
    const loader = createLiveLoader<string>({
      load: () => load.promise,
      apply: (event) => applied.push(event),
      onError: () => applied.push("error"),
    });
    loader.load();
    loader.receive("one");
    loader.stop();
    load.reject(new Error("aborted"));
    await new Promise((resolve) => setTimeout(resolve));
    expect(applied).toEqual([]);
  });
});
