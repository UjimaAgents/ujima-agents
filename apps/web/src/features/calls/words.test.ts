import { describe, expect, it } from "vitest";
import { callSummary, clock, lastWords } from "./words";

describe("the words of a call", () => {
  it("says how long it was and what it cost, and never a zero", () => {
    expect(callSummary({ seconds: 242, cents: 20.2 })).toBe("4 minutes, 20 cents");
    expect(callSummary({ seconds: 0, cents: 0 })).toBe("1 second");
    expect(callSummary({ seconds: 61, cents: 0.4 })).toBe("1 minute, less than 1 cent");
    expect(callSummary({ seconds: 3_600, cents: 312, problem: "The connection broke." })).toBe("60 minutes, $3.12. The connection broke.");
    expect(clock(125.4)).toBe("2:05");
  });

  it("keeps the newest sentences of a long answer in view", () => {
    const long = `${"I read one more refund. ".repeat(12)}Version 2.1 of the fix is ready.`;
    expect(lastWords("Hi.")).toBe("Hi.");
    expect(lastWords(long)).toMatch(/^I read one more refund\. .*Version 2\.1 of the fix is ready\.$/);
    expect(lastWords(long).length).toBeLessThan(180);
  });
});
