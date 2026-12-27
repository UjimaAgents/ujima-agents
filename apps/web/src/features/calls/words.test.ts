import { describe, expect, it } from "vitest";
import { callSummary, clock, priceWords, wordsUntil } from "./words";

describe("the words of a call", () => {
  it("says how long it was and what it cost, and never a zero", () => {
    expect(callSummary({ seconds: 242, cents: 20.2 })).toBe("4 minutes, 20 cents");
    expect(callSummary({ seconds: 0, cents: 0 })).toBe("1 second");
    expect(callSummary({ seconds: 61, cents: 0.4 })).toBe("1 minute, less than 1 cent");
    expect(callSummary({ seconds: 3_600, cents: 312, problem: "The connection broke." })).toBe("60 minutes, $3.12. The connection broke.");
    expect(clock(125.4)).toBe("2:05");
    expect(
      [{ centsPerMinute: 5 }, { centsPerMinute: 1 }, { centsPerMinute: 1.75, priceRises: true }, { centsPerMinute: 0.04 }, { audioTokens: { heard: 6.4, spoken: 24 } }, {}].map(priceWords),
    ).toEqual(["5 cents per minute", "1 cent per minute", "from 1.8 cents per minute", "less than 0.1 cents per minute", "$6.40 heard, $24 spoken per million audio tokens", ""]);
  });

  it("shows the words that the voice reached, and never half a word", () => {
    const text = "Two reviews are left.";
    expect([0, 0.3, 0.45, 1, 2].map((share) => text.slice(0, wordsUntil(text, 0, share)))).toEqual(["", "Two", "Two", text, text]);
    // What stood there before stays.
    expect(text.slice(0, wordsUntil(text, 11, 0.1))).toBe("Two reviews");
  });
});
