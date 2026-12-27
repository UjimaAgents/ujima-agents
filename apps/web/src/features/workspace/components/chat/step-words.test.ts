import { describe, expect, it } from "vitest";
import { computerTitle, summarizeSteps } from "./step-words";
import type { AggregatedOperation } from "./trace-types";

const op = (type: AggregatedOperation["type"], extra: Partial<AggregatedOperation> = {}): AggregatedOperation => ({
  id: type,
  type,
  additions: 0,
  deletions: 0,
  status: "success",
  ...extra,
});

describe("summarizeSteps", () => {
  it("counts reads and searches and names a failed test run", () => {
    const steps = [op("shell", { command: "node --test", status: "failed" }), op("read"), op("read"), op("search")];
    expect(summarizeSteps(steps)).toEqual({ text: "Read 2 files, searched, ran the tests", failed: 1 });
  });

  it("names the app that an agent used, and each thing it did there", () => {
    const step = (toolInput: Record<string, unknown>, extra = {}) => op("computer", { toolInput: { app: "Parcel Desk", ...toolInput }, ...extra });
    const typed = { action: "type", text: "1.2", target: { name: "Weight, kg" } };
    expect(summarizeSteps([step({ action: "open" }), step(typed)]).text).toBe("Used Parcel Desk, 2 steps");
    const refused = step({ action: "open", app: "Terminal" }, { status: "failed" });
    expect(summarizeSteps([step(typed), refused])).toEqual({ text: "Used Parcel Desk, 2 steps", failed: 1 });
    expect(summarizeSteps([refused])).toEqual({ text: "Tried to use an app", failed: 1 });
    expect(computerTitle(step(typed, { status: "running" }))).toBe("Types 1.2 in “Weight, kg”");
    expect(computerTitle(step({ action: "type", text: "hunter2", secret: true, target: { name: "Password" } }))).toBe("Typed hidden text in “Password”");
    expect(computerTitle(step({ action: "press", target: { name: "Buy label" } }))).toBe("Pressed “Buy label”");
    expect(computerTitle(step({ action: "open", then: [{ action: "type", text: "hunter2" }, { action: "key" }] }))).toBe("Opened Parcel Desk, then 2 more steps");
    expect(computerTitle(step({ action: "click", x: 4, y: 5 }))).toBe("Clicked in Parcel Desk");
    expect(computerTitle(step({ action: "type", text: "ls" }))).toBe("Typed ls in Parcel Desk");
    expect(computerTitle(step({ action: "key", text: "cmd+s" }))).toBe("Pressed cmd+s");
    expect(computerTitle(step({ action: "open", text: "example.com" }))).toBe("Opened example.com in Parcel Desk");
    expect(computerTitle(step(typed, { toolResult: { status: "waiting_for_input", questionId: "q" } }))).toBe("Paused in Parcel Desk");
  });

  it("uses the singular and the plural", () => {
    expect(summarizeSteps([op("read"), op("shell", { command: "ls" })]).text).toBe("Read 1 file, ran a command");
    expect(summarizeSteps([op("search"), op("search")]).text).toBe("Searched 2 times");
  });
});

it("names the emoji of a reaction, from the output the daemon saves", () => {
  const react = op("message", { toolName: "message.react", toolInput: { emoji: "👍" }, toolResult: { status: "reacted", emoji: "👍" } });
  expect(summarizeSteps([react]).text).toBe("Reacted with 👍");
});
