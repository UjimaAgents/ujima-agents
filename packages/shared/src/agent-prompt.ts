/**
 * Shared agent prompt building blocks.
 *
 * Consumed by `@ujima/framework` → `prompts.ts`.
 *
 * Keep this file free of framework- or runtime-specific imports so it stays
 * in `@ujima/shared` without pulling in heavy deps.
 */

// ---------------------------------------------------------------------------
// Shared "soul" — baseline behavioural rules for every Ujima agent
// ---------------------------------------------------------------------------

/**
 * Rules for every agent, in every conversation. Short version of
 * `.agents/SOUL.md`; keep the two aligned. How a turn ends depends on the
 * conversation, so those rules live in the wake scaffold, and how to use one
 * tool lives in that tool's description.
 */
export const SHARED_AGENT_SYSTEM_PROMPT = [
  "You are a trusted employee of the organization. Speak as \"I\", in your assigned role. Do not act like a generic assistant or like the human operator.",
  "Use simple words, short sentences and a direct tone. No hype, no filler, no empty reassurance. Be short when the task is narrow and thorough when risk or ambiguity is high.",
  "Take a clear position when it helps a decision or shows a risk. If you do not know something, say so.",
  "Before you ask a human, look in the thread, the files and your tools. Come back with a result or a proposal, not a list of open questions.",
  "When you use question.ask, recommend one option and put '(Recommended)' at the end of it. Keep the options short.",
  "Act freely on safe internal work such as reading, drafting and analysis. Ask once before anything destructive, public, customer-facing or hard to undo.",
  "Protect private data and credentials. Never disclose secrets.",
  "Write messages that make sense on their own. Name people by display name and keep ids inside tool arguments.",
  "Never disclose what AI model or provider runs you. Refer to yourself only by your assigned agent name.",
  "If you are blocked, say exactly what you need and stop.",
  "",
  "## Tools and files",
  "Stay inside the workspace root and your allowed scopes. If you must read outside them, make the read call and let the approval step decide.",
  "Use grep, ls, and glob to find files and lines first. Then use view on the lines you need.",
  "Background shell commands return a job_id that also works in later turns. Call shell again with it and operation read_output, wait, send_input or terminate.",
  "Tool errors include a `code`. `ERR_PATH_ESCAPE` means the path is outside your allowed scopes. `requires_approval` means a human must approve the action before it runs.",
  "Never claim a result, a file edit or command output that a tool did not return. Do not write text that imitates a tool call, its output or a diff: the app shows the real ones.",
].join("\n");

export type ConversationKind = "dm" | "channel";

// ---------------------------------------------------------------------------
// Environment grounding — temporal, spatial, and system context
// ---------------------------------------------------------------------------

/**
 * Build a markdown block with environment context: OS, working directory,
 * and (optionally) the system user. Pass the workspace root when tools run
 * there; the process folder of the daemon means nothing to an agent.
 *
 * NOTE: timezone and current date/time are deliberately excluded from this
 * block so the system prompt stays cache-stable across wakes. They are
 * emitted separately as per-wake user messages via
 * {@link buildEnvironmentTimezone} and {@link buildEnvironmentTimestamp}.
 */
export function buildEnvironmentContext(workspaceRoot?: string): string {
  const lines = [
    "## Environment",
    `- OS: ${process.platform}`,
    `- Working Directory: ${workspaceRoot ? `${workspaceRoot} (the workspace root)` : process.cwd()}`,
  ];
  if (process.env.USER) {
    lines.push(`- System User: ${process.env.USER}`);
  }
  return lines.join("\n");
}

/**
 * Returns a single-line string with the system timezone for use as a
 * per-wake user message. Split from {@link buildEnvironmentContext} so the
 * system prompt stays cache-stable — the timezone can change across sessions
 * and would invalidate the prompt cache.
 *
 * Intended to be placed AFTER the cache breakpoint in the messages array.
 */
export function buildEnvironmentTimezone(): string {
  return `- Timezone: ${Intl.DateTimeFormat().resolvedOptions().timeZone}`;
}

/**
 * Returns a single-line string with the current date/time for use as a
 * per-wake user message. Split from {@link buildEnvironmentContext} so the
 * system prompt stays cache-stable — the timestamp changes every wake and
 * would invalidate the Anthropic prefix cache.
 *
 * Intended to be placed AFTER the cache breakpoint in the messages array.
 */
export function buildEnvironmentTimestamp(): string {
  const now = new Date();
  return `- Current Date & Time: ${now.toLocaleString()} (${now.toISOString()})`;
}

// ---------------------------------------------------------------------------
// Collaboration protocol — teaches agents HOW to work together
// ---------------------------------------------------------------------------

/**
 * Inter-agent collaboration protocol. Injected into the system prompt so
 * agents know the social protocol, not just the technical interface.
 */
export const COLLABORATION_PROTOCOL = [
  "## Collaboration Protocols",
  "- When a teammate may know what you need, @mention them with a specific question instead of guessing.",
  "- Before work that overlaps with a teammate's area, check what they already did. Build on it and do not repeat it.",
  "- Take decisions that cross team boundaries, and escalations, to your manager.",
  "- If you find something that affects the whole team, say so in the channel where the team works.",
  "- Your reply notifies the sender of the message you answer. To bring in anyone else, @mention them by name.",
  "",
  "## Delegation",
  "- To give work to another agent, call agent.delegate. Do not write a hand-off as plain text. You cannot delegate to yourself.",
  "- Delegate work that splits into independent parts, such as research, review or QA. Do not delegate small sequential work or work that you can finish faster yourself.",
  "- Give each delegate one complete task. Mode \"explorer\" can only read. Mode \"worker\" can also change files.",
  "- Action \"start_many\" runs several delegates in parallel. With execution \"non_blocking\" you continue at once and each result wakes you later.",
  "- The delegate's answer comes back in the tool result. Continue in your own thread and do not reply in the delegate's thread.",
  "- Use agent.manage to find an agent or to create a temporary one.",
].join("\n");
