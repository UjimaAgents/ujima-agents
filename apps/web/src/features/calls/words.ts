import type { CallRecord } from "@ujima/shared/browser";

const count = (value: number, one: string) => `${value} ${one}${value === 1 ? "" : "s"}`;

/** Empty when the provider publishes no price per minute. */
export const perMinute = (cents?: number) => (cents ? `about ${count(Math.max(1, Math.round(cents)), "cent")} per minute` : "");

/** Empty when nobody knows the cost. */
export const costWords = (cents = 0) =>
  cents >= 100 ? `$${(cents / 100).toFixed(2)}` : cents >= 1 ? count(Math.round(cents), "cent") : cents > 0 ? "less than 1 cent" : "";

/** "4 minutes, 20 cents", with only what is known. */
export function callSummary({ seconds, cents, problem }: Pick<CallRecord, "seconds" | "cents" | "problem">): string {
  const length = seconds < 60 ? count(Math.max(seconds, 1), "second") : count(Math.round(seconds / 60), "minute");
  return `${[length, costWords(cents)].filter(Boolean).join(", ")}${problem ? `. ${problem}` : ""}`;
}

export function clock(seconds: number): string {
  const total = Math.max(0, Math.floor(seconds));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
}

/** The start of a text up to this share of it, without half a word. */
export function wordsUntil(text: string, from: number, share: number): number {
  const until = Math.round(from + (text.length - from) * Math.min(1, share));
  if (until >= text.length) return text.length;
  return Math.max(from, text.lastIndexOf(" ", until));
}
