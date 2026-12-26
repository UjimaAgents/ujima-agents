import type { CallRecord } from "@ujima/shared/browser";

const count = (value: number, one: string) => `${value} ${one}${value === 1 ? "" : "s"}`;

export const perMinute = (cents: number) => `about ${count(cents, "cent")} per minute`;

/** "4 minutes, 20 cents", with only what is known. */
export function callSummary({ seconds, cents = 0, problem }: Pick<CallRecord, "seconds" | "cents" | "problem">): string {
  const length = seconds < 60 ? count(Math.max(seconds, 1), "second") : count(Math.round(seconds / 60), "minute");
  const cost = cents >= 100 ? `$${(cents / 100).toFixed(2)}` : cents >= 1 ? count(Math.round(cents), "cent") : cents > 0 ? "less than 1 cent" : "";
  return `${[length, cost].filter(Boolean).join(", ")}${problem ? `. ${problem}` : ""}`;
}

export function clock(seconds: number): string {
  const total = Math.max(0, Math.floor(seconds));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
}

const SHOWN = 170;
/** The end of a long answer, from the start of a sentence, so that the newest words stay in view. */
export function lastWords(text: string): string {
  if (text.length <= SHOWN) return text;
  const sentences = text.match(/[^.!?]+(?:[.!?]+(?=\s|$)|[.!?]*)/g) ?? [text];
  let shown = "";
  for (const sentence of sentences.reverse()) {
    if (shown && shown.length + sentence.length > SHOWN) break;
    shown = sentence + shown;
  }
  return shown.trim();
}
