import type { AggregatedOperation } from "./trace-types";

type OpType = AggregatedOperation["type"];

export const MESSAGE_TITLES: Record<string, string> = {
  "channel.reply": "Replied",
  "channel.dm": "Sent a direct message",
  "channel.post": "Posted a message",
  "message.react": "Reacted",
  // Removed tools, in stored runs.
  "channel.close": "Ended without a reply",
  "channel.pass": "Ended without a reply",
  "channel.ack": "Ended without a reply",
  "channel.handoff": "Handed off",
  "memory.write": "Wrote to memory",
  "memory.recall": "Recalled from memory",
  "memory.forget": "Forgot a memory",
};

/** The words for one message step, with the emoji of a reaction. */
export function messageTitle(op: AggregatedOperation): string | undefined {
  const emoji = op.toolName === "message.react" && (op.toolResult as { emoji?: unknown } | undefined)?.emoji;
  return typeof emoji === "string" ? `Reacted with ${emoji}` : MESSAGE_TITLES[op.toolName ?? ""];
}

export function isTestCommand(command = ""): boolean {
  return /^\s*((npm|pnpm|yarn|bun)( run)? test|((bunx|npx) )?(vitest|jest)|pytest|node --test|(go|cargo|deno) test)\b/.test(command);
}

/** The words for one kind of work: [one, several]. Their order is the order in the sentence. */
const SUMMARY: Record<OpType, [string, string]> = {
  read: ["read 1 file", "read # files"],
  search: ["searched", "searched # times"],
  edit: ["edited 1 file", "edited # files"],
  delete: ["deleted 1 file", "deleted # files"],
  shell: ["ran a command", "ran # commands"],
  skill: ["read a skill", "read # skills"],
  memory: ["used memory", "used memory # times"],
  goal: ["updated the goal", "updated goals # times"],
  question: ["asked a question", "asked # questions"],
  procedure: ["updated a procedure", "updated procedures # times"],
  schedule: ["updated the schedule", "updated schedules # times"],
  message: ["sent a message", "sent # messages"],
  delegate: ["delegated work", "delegated # times"],
  tool: ["used a tool", "used # tools"],
};

/** Finished work in plain words, "Read 2 files, ran the tests", and how much of it failed. */
export function summarizeSteps(operations: AggregatedOperation[]): { text: string; failed: number } {
  const only = operations.length === 1 && operations[0].type === "message" ? operations[0] : undefined;
  const parts = (Object.keys(SUMMARY) as OpType[]).flatMap((type) => {
    const ofType = operations.filter((op) => op.type === type);
    if (ofType.length === 0) return [];
    if (type === "shell" && ofType.every((op) => isTestCommand(op.command))) return ["ran the tests"];
    const words = SUMMARY[type][ofType.length === 1 ? 0 : 1].replace("#", String(ofType.length));
    // An edit that waits for an approval has not changed the file yet.
    const editing = type === "edit" && ofType.some((op) => op.status === "running");
    return [editing ? words.replace("edited", "editing") : words];
  });
  const text = (only && messageTitle(only)) || parts.join(", ") || "used tools";
  return {
    text: text.charAt(0).toUpperCase() + text.slice(1),
    failed: operations.filter((op) => op.status === "failed").length,
  };
}
