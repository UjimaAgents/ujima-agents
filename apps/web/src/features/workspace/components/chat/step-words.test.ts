import { describe, expect, it } from "vitest";
import { summarizeSteps } from "./step-words";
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

  it("uses the singular and the plural", () => {
    expect(summarizeSteps([op("read"), op("shell", { command: "ls" })]).text).toBe("Read 1 file, ran a command");
    expect(summarizeSteps([op("search"), op("search")]).text).toBe("Searched 2 times");
  });
});

it("names the emoji of a reaction, from the output the daemon saves", () => {
  const react = op("message", { toolName: "message.react", toolInput: { emoji: "👍" }, toolResult: { status: "reacted", emoji: "👍" } });
  expect(summarizeSteps([react]).text).toBe("Reacted with 👍");
});
