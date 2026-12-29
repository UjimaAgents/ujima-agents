# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.1.0] - 2026-12-27

### Before you upgrade

- The database is upgraded on first start and cannot go back to an earlier version. Copy `~/.ujima` first.
- **Require approval for writes** now works. Organizations that saved it as on, which was the old default, will ask before every file change. Turn it off under **Settings → Policies** to keep the old behavior.
- The npm package no longer includes a Claude Code binary. Agents that use a Claude subscription need [Claude Code](https://code.claude.com/docs) installed.
- On Linux, run `ujima startup register` again. The earlier service file did not keep Ujima running.
- Shell commands and local connectors no longer receive API keys, tokens, and other secrets from Ujima's own environment. If a connector relied on one, add it to that connector under **Settings → MCPs**.
- Schedules now follow standard cron, so some run at other times than before. `0 9 1 * 1` runs on every Monday and on the 1st of every month, not only when both match. Weekday `7` is Sunday. Steps such as `*/3` count days and months from 1.

### Added

- Search finds files, tasks and settings too, and a message or file opens at its place in the chat.
- Chats show a line for each day, and a "New" line where you stopped reading.
- The sidebar shows the last message of your chat with each agent.
- Edit one of your messages and send it again, drop files anywhere on a chat, and press **Try again** when a step of the newest work failed.
- Give a goal from Tasks with **New goal**.
- Three ready-made workflows: Daily report, Review my code, and Research and write.
- Direct calls by name and clear follow-ups can start immediately. The decision model now sees who replied to whom, when, who reacted, and who was asked but stayed silent.
- "????" goes to the agents that have not answered yet, and "laugh again" to the agents that were asked to laugh. Neither waits for a model.
- `/usage` opens the token use of your agents. An unknown command shows a hint and no longer goes to the agents.
- The log says who was picked for each message, by which model, with which scores, and how long it took.
- Connect ChatGPT from setup or Settings with an existing login or a browser sign-in. Remote sessions can use a code.
- Chat keeps reactions visible without listing who will answer. You can review and save approval rules directly in the chat.

- Error messages link to the setting that fixes them. From a failed chat, add or reconnect a provider, change the agent’s model, or open the provider’s billing page.
- Agents decide when to answer. Write without naming anyone, and a small model wakes the agents that fit. Ujima picks the model: one made for decisions, or else a cheap one of a provider or subscription you connected. Choose another one in the last step of the setup or under **Settings → Providers**.
- Your phone gets fewer messages. A small model finds the ones that need a person now. Progress notes and chats between agents stay in the chat. Approvals and questions always arrive, and webhooks still get everything.
- An agent at work leaves a separate request for later and answers it in a turn of its own. Corrections and questions about the work still reach it before its next step.
- Write "Stop" to end the work in a chat at once, or mention an agent to stop only that one.
- Agents skip heartbeats and memory reviews when there is clearly nothing to do. Schedules always run.
- **Call an agent.** Press **Call** in a chat and talk. The agent answers in its own voice, does the work in the chat, and tells you the result. Press **Call** in a channel to talk with the whole team: everybody listens, and the right agent answers at once in its own live voice. The words appear as they are spoken. Calls work with the live models of OpenAI, Google Gemini, Meta, xAI, Zhipu AI, OpenRouter and Vercel AI Gateway. The first call asks which model your agents speak with, shows its price, and lets you search. The call shows what both sides say while they say it, moves the mouth of the agent that speaks, and shows the cost. Choose another model or other voices under **Settings → Providers → Voice**.
- **Sign in with OpenRouter** connects the account without copying an API key.
- **Meta** is a provider, with its Muse models.
- Five more services with one account for the models of many makers: Vercel AI Gateway, Requesty, Kilo, Poe, and Eden AI. See [Model providers](docs/providers.md#one-account-for-many-makers).
- `@computer` is a new default skill on a Mac. It tells an agent to do the work in one of your apps.
- Agents can use an app on your Mac in the background, while you keep your mouse and keyboard. An agent asks once for each app. If you allow it for one task, it asks again before a press that may send, pay, delete, install, or sign in. If you choose **Always allow**, it asks nothing more in that app. Say "open T3 Code and screenshot it": a part of the name is enough, and the picture arrives in the chat. Terminals, code editors, and browsers work too, and the question for them says what an agent can do there. Agents see the pictures that they take, click at any place, drag, and use every shortcut. They do a whole sequence of steps in one go, and they go on while you use the same app. Password managers stay closed. macOS must allow it once: Ujima shows the two switches when you allow the first app, and under **Settings → Tools**. After an update that changes the helper, press **Switch on** there once more. Take an app away on the same page.
- Watch an agent work: while it uses an app, the chat shows a live picture of that window with the agent's pointer in it, also when the window is covered. Click the picture to see it large. Nothing of it is saved.
- Using apps is much faster. An agent goes on as soon as a page or window is ready instead of waiting a fixed time, and works in several apps at the same time. Different agents can use different apps at once.
- In Chrome and similar browsers, agents now read the page itself, so they press links and buttons by name instead of guessing a place in a picture. If the window is covered when the agent starts, it comes to the front once. They also go on in the tab that shows a site already instead of opening a new one each time.
- See where an agent works in an app: a violet pointer with its name glides to every place where it presses, drags, scrolls, or types. Your own pointer stays yours, and the agent works as fast as before.
- Agents can acknowledge a message with an emoji reaction.
- The model picker suggests tool-compatible models released in the last six months. Older and undated models remain selectable under Archived.
- The picker links directly to provider settings when credentials need attention.
- Message search across the conversations you can read.
- Desktop alerts when an agent needs an approval or an answer.
- One list of all pending approvals, and token use per agent and per day.
- A fallback model for when an agent's own provider is down.
- Sign-in for remote connectors.
- `withheldTools` on a role takes tools such as `shell` away from its agents.
- Search in a provider's full model list, with context size and price, wherever you choose a model.

### Changed

- The redesigned workspace brings chat, tasks, files, approvals and tool calls together. Agent faces show when an agent is working or waiting for you.
- A message that mentions agents wakes only those agents.
- Agents stop after 30 turns within a day in a conversation without a message from a person, and one turn stops after 50 steps.
- Stopping an agent also stops its running command and the agents it delegated work to.
- Only the owner can start a ChatGPT sign-in from the web UI once the organization exists.
- Heartbeats that belong to a person pause and ask you to choose an agent.
- A shell command can keep running after the agent's turn. Typing into it needs approval.
- An agent's write to the team config or to `.git/` always needs approval, because those files can run commands.
- A workflow step no longer offers single connector tools. They never worked. The agent of a step uses the connectors attached to it. Remove such a tool from a saved workflow before you save it again.
- Direct messages, with their runs, approvals, goals, schedules, workflows, and files, reach only the people in them.
- Everything on a Claude subscription starts about 1.5 seconds sooner. Claude Code no longer waits before each run, and no longer asks for a title that nobody sees.
- When no agent clearly fits a message, the one that spoke last answers, or else the lead of the team. Before, it was the first agent in the list.
- After the upgrade, a message that names nobody no longer wakes every agent in the channel. The newest messages of the channel go to the provider of the model that decides. To hear from an agent for certain, mention it.
- The model that decides now also gets text from direct messages, the tasks of heartbeats, and the messages that an agent looks through for things to remember. [Concepts](docs/concepts.md) lists what it gets.
- The setup shows five providers first. **More** opens the others.
- When you connect the first provider, agents that have none start with it. You no longer choose it for each agent.
- **Reasoning** in a chat shows exactly the modes of the agent's model, with the names that Codex uses. A ChatGPT subscription offers what Codex offers, up to **Max**, **Ultra**, and **Persistent**. Claude offers **Low** to **Max**, as in Claude Code. Without a choice the model uses its own default, where Ujima sent **Medium** before.
- Settings has 6 pages instead of 15: General, Team, Providers, Tools, Policies, and Automation. The earlier pages are views at the top of these. Links to them still work.

### Fixed

- You can interrupt an agent on a call also when you speak softly. The voice model alone decides when you speak.
- On a call, an agent knows which tools it has, also that it can use the apps on your Mac, and starts the work instead of saying that it cannot. It also tells you a result that the voice provider did not take the first time.
- In a browser window that shows Ujima, agents can use the tabs, the address bar, and the menus, for example to open a new tab. The page of Ujima stays closed to them.
- The live picture of an app never shows Ujima inside itself again and again, and stands still while the agent does something else.
- A click on a file opens it in Ujima instead of downloading it: pictures, PDFs, text, sound, and video. **Files** shows a small picture of each image. A button in the preview downloads the file.
- Reply and copy stand under a message, and pictures that you send line up with it on the right.
- An agent that types a web address after a shortcut no longer opens extra tabs. The shortcut key counted as still held, so each "t" in the address opened a tab, and each "n" a window.
- An agent stays in its own window of an app, also when you use another one. Before, it moved to your window, and its keys could reach it. The green button makes a window larger and no longer full screen. In the background an agent uses no browser shortcuts such as `cmd+w` while they would reach your window.
- **Voice model** lists the models for calls that OpenRouter offers now. It could fall back to a short fixed list without a word before. Every model shows what it costs today.
- On a call, the voice knows what the agent does right now and says it, such as "opening Google Chrome". It says nothing of what the agent typed or got back.
- An open chat goes on showing new messages after Ujima restarted. Before, it stayed quiet until you reloaded the page.
- A click outside closes every open menu in the chat. The menus for `/` and `@` are smaller and show more at once.
- **Settings → Providers → Token use** now counts answers sent with the reply tool, and reactions. They were left out before, so the page often stayed empty. Those from before the upgrade cannot be added.
- Signing in from a chat link and returning from Settings now reopen the same conversation.
- When an agent has no provider, the chat keeps **Add provider** and **Try again** visible.
- **Install skills in Settings** in the workflow editor opens the plugins. It opened the connectors before.
- A question that an agent waits on now reaches Telegram, WhatsApp, and webhooks. Only approvals did before.
- The reasoning setting of an agent now works with GPT-6 models. It was left out of the request before.
- Agents that use a Claude subscription now work like all others. They see pictures and documents, wait for approvals and answers, hear new messages before their next step, follow the full description of each tool, and show their thinking. The reasoning setting **None** works too.
- A Claude subscription is no longer replaced by an `ANTHROPIC_API_KEY` from the environment of Ujima, which would cost money.
- **Test** under **Settings → Providers** asks Claude for an answer. Before, it only looked for a login, so an expired one passed.
- Agents on a ChatGPT subscription no longer stop when the sign-in gets old. Ujima renews it in time, also when Codex renews it too.
- The sign-in to Codex works with the Codex program again, which could not read the login that Ujima saved. **Reconnect** now waits for the new sign-in, and a short loss of the connection does not end it.
- Agents on a ChatGPT subscription answer faster in long runs: they keep one connection, and Codex can use its cache. They also show their thinking and remember it from step to step.
- When a ChatGPT plan is used up, the message says when it works again.
- A login of Codex with an API key works. Its agents use the OpenAI API.
- **Test** checks the sign-in to Codex with OpenAI, and the model list comes from there. Before, it only looked for a file.
- Paused runs, their approvals, and queued wakes survive a restart. A run that continues after an approval keeps the work it did before.
- "Always allow" covers each command in a chain, shows under **Settings → Policies**, and can be revoked there.
- Agents receive messages sent while they work, keep the output of failed commands, and retry a model stream that breaks.
- An approved tool that was running when Ujima stopped is not run a second time. The agent is told to check what it did.
- An approval no longer repeats a delegation whose agent waits for a person.
- **Allow once** covers one call. With **Full access**, it used to cover later calls of the same command in that run too.
- A symbolic link to a file that does not exist yet can no longer be used to write outside the project folder.
- Files such as `.ENV` need approval like `.env`.
- Connectors stop when you turn them off or delete them, and a connector test no longer undoes changes made while it runs.
- Failed downloads no longer overwrite a file.
- **Test connection** reports a wrong OpenRouter key. It used to pass with any key.
- Long conversations are cut to the real context size of OpenRouter models. The built-in sizes were wrong for most of them.
- Deleting a workspace also deletes its workflows, notification channels, provider keys, connector secrets, and uploaded files.
- An agent that you moved to another role in the web UI keeps that role after a restart.
- Copying a workspace includes the changes made in the web UI.
- The chat shows the model of an agent that uses the one of its role.
- You can type a comma in the scopes and skills fields when you edit an agent.
- Agents can no longer change the culture of the organization or of other agents by spelling the path in another way, and look-alike letters no longer open secret files on macOS without approval.
- A plugin can no longer read files outside its own folder, or run a command through the name of a branch.
- A failed plugin update keeps the installed version, and plugins with similar addresses no longer replace each other's files.
- A default skill that you remove stays removed. One that you removed before this version comes back once.
- A workflow step that writes nothing no longer passes with the file of an earlier run or attempt.
- A paused workflow sends at most three reminders, also with more than one workspace.
- A goal step in a workflow keeps its tasks when the text holds quotes or line breaks, and fails when its template is wrong.
- Agents can create an empty file.

### Removed

- The VS Code extension, the client SDK, task mode, and the `/api/task-sessions` endpoints.
- The `UJIMA_MCP_DISPATCH` and `UJIMA_MCP_DISPATCH_ORG_ALLOWLIST` variables.

## [0.0.72] - 2026-08-23

## [0.0.71] - 2026-08-21

## [0.0.70] - 2026-08-06

## [0.0.69] - 2026-07-28

### Fixed

- Load the ESM Claude Agent SDK outside the CommonJS release bundle so `ujima start` works on Node.

## [0.0.68] - 2026-07-28

### Fixed

- Preserve assistant text delivered by Codex Responses `output_item.done` events.
- Fall back to HTTP streaming when the Codex WebSocket cannot connect.
- Recover tool steps from interrupted runs and make background CLI log startup reliable.

## [0.0.67] - 2026-07-21

## [0.0.66] - 2026-07-11

## [0.0.65] - 2026-07-08

## [0.0.64] - 2026-07-06

## [0.0.63] - 2026-07-05

## [0.0.62] - 2026-07-04

## [0.0.61] - 2026-07-04

## [0.0.60] - 2026-07-03

## [0.0.59] - 2026-07-02

## [0.0.57] - 2026-07-01

## [0.0.56] - 2026-07-01

## [0.0.51] - 2026-06-27

## [0.0.49] - 2026-06-23

## [0.0.48] - 2026-06-21

## [0.0.47] - 2026-06-21

## [0.0.45] - 2026-06-20

## [0.0.42] - 2026-06-19

## [0.0.41] - 2026-06-19

## [0.0.40] - 2026-06-18

## [0.0.39] - 2026-06-18

## [0.0.38] - 2026-06-17

## [0.0.37] - 2026-06-16

## [0.0.36] - 2026-06-14

## [0.0.35] - 2026-06-14

## [0.0.34] - 2026-06-14

## [0.0.33] - 2026-06-14

## [0.0.32] - 2026-06-14

## [0.0.30] - 2026-06-13

## [0.0.29] - 2026-06-13

## [0.0.28] - 2026-06-12

## [0.0.27] - 2026-06-10

## [0.0.26] - 2026-06-10

## [0.0.25] - 2026-06-09

## [0.0.24] - 2026-06-08

## [0.0.23] - 2026-06-08

## [0.0.22] - 2026-06-08

## [0.0.21] - 2026-06-08

## [0.0.20] - 2026-06-07

## [0.0.19] - 2026-06-05

## [0.0.18] - 2026-06-05

## [0.0.17] - 2026-06-04

## [0.0.16] - 2026-06-03
- Removed the license requirement from CLI/runtime startup so `@ujima/agents` can be used directly after install.

## [0.0.15] - 2026-06-02

## [0.0.14] - 2026-06-01

## [0.0.13] - 2026-05-31

## [0.0.13] - 2026-05-31

## [0.0.12] - 2026-05-31

## [0.0.11] - 2026-05-30

## [0.0.10] - 2026-05-30

## [0.0.9] - 2026-05-30

## [0.0.8] - 2026-05-29

## [0.0.7] - 2026-05-28

## [0.0.6] - 2026-05-28

## [0.0.5] - 2026-05-28

## [0.0.4] - 2026-05-28

## [0.0.3] - 2026-05-28

## [0.0.3] - 2026-05-28

## [0.0.2] - 2026-05-28
### Added
- **Memory + context + compaction upgrade** (Bets 1–7, one push) — seven interlocking improvements to the wake-run path, all shipped together:
  - **Cache-stable system prompt** ([packages/orchestrator/src/utils/system-prompt-builder.ts](packages/orchestrator/src/utils/system-prompt-builder.ts)) — `BASE_WAKE_SCAFFOLD` is a frozen const; per-wake mutations (anti-mirror line for `gemini-*-flash`, self-followup publish contract) move OUT of `system: string` and INTO user-role messages via `buildWakeContextMessages`. The cacheable prefix is byte-identical across wake reasons for the same `(agent, channel)`. CI lint at [system-prompt-builder.test.ts](packages/orchestrator/src/utils/system-prompt-builder.test.ts) asserts the hash invariant and structurally refuses to accept a `wakeReason` parameter in the cacheable-system input type.
  - **Self-followup context injection** ([packages/orchestrator/src/utils/self-followup-context.ts](packages/orchestrator/src/utils/self-followup-context.ts)) — on `wakeReason === 'self-followup'`, splices the original commitment message body + artifact paths from `run_steps` + empty-wake counter into a `<self-followup-context>` block. Anchored on the `todos` row, not a salience scalar.
  - **`<workspace-state>` ground-truth block** ([packages/orchestrator/src/utils/workspace-state.ts](packages/orchestrator/src/utils/workspace-state.ts)) — companion to `<thread-state>`. Renders `<open-commitments>` (this agent's todos with empty_wake_count + age), `<recent-decisions>` (channel-scoped, from decision_log), and `<persistent-memory>` (top-K memory_entries).
  - **`channel.recall` FTS tool** ([packages/orchestrator/src/tools/channel-recall.ts](packages/orchestrator/src/tools/channel-recall.ts)) — BM25 search over the existing `messages_fts` index plus the new `workspace_files_fts`. Scopes: `channel | org | files | all`. Channel-visibility-aware via `conversations.readChannel`. No embeddings.
  - **`workspace_files_fts` virtual table** (migration `026_workspace_files_fts`) — backing `workspace_files` table populated by `write` / `edit` / `multiedit` tool hooks; per-file 100KB cap, per-org 50MB cap with oldest-first eviction. FTS5 triggers mirror the `messages_fts` pattern.
  - **`memory_entries` activated as flat KV** (migration `027_memory_entries_kv`) — three additive columns on the existing dormant table: `key`, `expires_at`, `source_message_id`, plus `last_recalled_at` for hot-key ordering. Three new tools: `memory.write({ key, value, kind, scope, expires_in_days })`, `memory.recall({ key_prefix, query, kind, limit })`, `memory.forget({ key, scope })`. Top-K most-recent-and-most-recalled entries auto-surface in `<workspace-state>`.
  - **Append-only `decision_log`** (migration `028_decision_log`) — new table with `decided_at`, `decided_by`, `decision_text`, `source_message_id`, `supersedes_id`. Populated by `extractDecision()` in `commitment-service.ts`, fired on the same publish hook as commitment extraction. Deterministic regex over `decided | decision | let's | we'll | we will | we should | we won't | we must | going to/with | use | keep | remove | rename | don't | do not | prefer`, idempotent via INSERT OR IGNORE on `source_message_id`.
  - **Procedural memory** ([packages/orchestrator/src/tools/self-procedure.ts](packages/orchestrator/src/tools/self-procedure.ts)) — per-agent `ai/memory-bank/agents/<member-id>/procedures.md` edited via `self.procedure.add({ when, then })` / `self.procedure.remove({ index })`. Loaded into the cache-stable Zone 2 of the system prompt so it's free at cache-hit time. 4KB cap with oldest-first eviction so the cacheable prefix stays bounded.
- **New ApiRepository surface** — `upsertMemoryEntry` / `recallMemoryEntries` / `deleteMemoryEntry` / `deleteExpiredMemoryEntries` (memory_entries); `upsertWorkspaceFile` / `deleteWorkspaceFile` / `searchWorkspaceFiles` (workspace_files); `appendDecisionLogEntry` / `listDecisionLogForChannel` / `findDecisionBySourceMessage` (decision_log). All optional on the interface so test repos can stub selectively.
- **Echo-loop kill** — new `channel.ack` silent terminator that satisfies the mandatory-reply contract without producing a wake-able channel message; vacuous-ack auto-mention suppression in `ConversationService.sendMessage`; per-pair mention back-pressure (`(org, thread, from, to)` window, 3 wakes / 90s) demotes runaway pairs to `channel-read`.
- **Mirror-loop runtime guard** (Bet 1.5) — `packages/orchestrator/src/services/mirror-guard.ts` exports `detectMirrorChain` (Jaccard ≥ 0.75 across 3 consecutive agent messages), `isVacuousAck`, `isMirrorFragileModel`, `shouldSuppressForMirror`. Wired into `channel.reply` / `channel.post` / `channel.dm` via `conversations.tryMirrorSuppress`. Provider-aware anti-mirror prompt line injected for `gemini-*-flash` only.
- **Durable commitment lifecycle** (Bet 4) — `packages/orchestrator/src/services/commitment-service.ts` extracts forward-looking commitments ("I'll draft X") from published agent messages, auto-promotes the channel into a `task_sessions` row, and parks a `todos` row with new fields (`channel_id`, `source_message_id`, `deliverable_summary`, `due_at`, `last_progress_at`). 60s sweeper re-wakes idle owners with `wakeReason: 'self-followup'` and posts a deadline-letter system message when `due_at` elapses.
- **Channel goals UI rail** (Bet 2) — `GET /api/channels/:id/open-goals` route + Next.js proxy + `ChannelGoalsStrip` React component rendering open commitments inline in the channel header. Pure projection of `task_sessions` + `todos` joined by `channel_id`; no LLM call, no per-channel orchestrator agent.
- **Read-only filesystem default-on** (Bet 1) — `ALWAYS_AVAILABLE_AGENT_TOOLS` now includes `view`, `ls`, `glob`, `grep`, `channel.ack`. `policy.ts` accepts baseline tools regardless of `role.tools`; empty `role.workspaceScopes` falls back to `['.']` for read actions (writes stay strict).
- **Role-class writability** — team-config v4 migration fills empty `role.tools: []` arrays with class-appropriate write tools (engineer/qa/pm/designer/analyst/reviewer); writer-class roles get `workspaceScopes: ['.']`. `shell`, `download`, and `filesystem` (raw) stay strict opt-in.
- **System prompt: action-protocol framing** — `Tools NOT available to you in this org:` line tells the model how to ROUTE missing-capability requests instead of inventing apologies. Wake-run scaffold replaces inline catchphrases ("noted / I will await") with function-first terminator definitions (`channel.ack` = no new info, `channel.pass` = not addressed, `channel.reply` = substantive content).

### Fixed
- **Commitment-sweeper stall (channel-9ufz1jk3 follow-up)** — three compounding gaps closed in a single bundle so a self-followup wake can no longer disappear without surfacing:
  - **Commitment dedup at extract.** `CommitmentService.onAgentMessagePublished` now consults `findOpenChannelCommitmentForMember(orgId, channelId, memberId, sinceIso)` before inserting. A near-identical restatement within `dedupWindowMs` (default 5 min) rolls `last_progress_at`/`source_message_id` forward on the existing row instead of spawning a parallel todo. Past-tense completions bypass dedup so delivered artifacts always land as their own `completed` row on the goals rail.
  - **Empty-wake counter + early escalation.** New `empty_wake_count` column on `todos` (migration `024_todos_empty_wake_count`). `SpiritService.setRunCompletedHook` lets `CommitmentService.onRunCompleted` map each finished self-followup run back to its todo via `source_message_id`; publishing terminators (`channel.reply` / `channel.post` / `channel.dm` / `channel.handoff` / `message`) reset the counter, acknowledged terminators (`channel.pass` / `channel.ack`) leave it alone, everything else (NULL, `self.note`-only, `view`-only) increments. After `maxEmptyWakes` (default 3) consecutive empties the service short-circuits `due_at` to "now" so the deadline-letter fires on the next `sweepExpired` tick — no more 24h of silent cycling.
  - **Self-followup publish-contract scaffold.** When `wakeReason === 'self-followup'` the wake-run prompt now opens with: *"You are waking on a commitment you made earlier in this channel. Before you stop, do one of: (a) call channel.post/channel.reply with concrete progress; (b) call channel.pass with a real reason; (c) call supervisor.todo.update. self.note alone is NOT a valid termination."* The mandatory-reply contract stays OFF for self-followup (so `channel.pass` and `self.note` remain in the palette) but the scaffold tells the model that ending the turn with only inner-monologue tools is the failure mode that surfaces as `member.empty_wake`.
  - **Delivery-resolves-commitment for path-bearing and inline deliveries.** Previously when an agent posted "I have drafted the BRD and saved it to ai/memory-bank/brd.md", the path-bearing completion extractor created a NEW completed row but left the original "I will draft the BRD" commitment open — the rail showed both. Now both branches first look up an open commitment for `(channel, member)` and flip it to `completed`, upgrading its `deliverableSummary` to the artifact path when present. New `looksLikeInChannelDelivery` predicate ("I have compiled…", "Here is the X…", "Below is the Y…") also closes matching open commitments even when the agent pastes the deliverable inline with no file path (≥0.3 deliverable-token overlap required to avoid false positives on unrelated substantive posts).
  - **Self-followup token budget bump (1200 → 4096).** Multi-section deliverables (task lists, BRDs, PRDs) routinely exceeded the per-turn cap when pasted inline, producing markdown cut off mid-bullet. The bump matches the scaffold update that nudges agents to `write` long artifacts to a file first; the higher cap is a safety net for when the model ignores that nudge.
  - **Scaffold update — prefer file writes for long deliverables.** Self-followup scaffold now appends: *"For ANY deliverable longer than ~10 lines (task lists, BRDs, PRDs, specs, multi-section docs): use the `write` tool to save the artifact to a file in the workspace FIRST, then post a short channel.post that says 'Delivered — see `<path>`'. Pasting long markdown inline gets truncated at the token cap and the reader sees a half-written document."*
- New `SocketEventNames.memberEmptyWake` event (`member.empty_wake`) carries `{ memberId, todoId, emptyWakeCount, escalated }` so the UI can surface the stall in real time and so audit consumers can count empties per `(channel, member)` pair.
- **Wake-run MCP role detection** — `AiService.generateRunReply` was hardcoding `role: 'worker'`; now resolves the actual `SpiritRole` via `getSpiritByRunId` so supervisor-scoped MCP attachments aren't silently dropped.
- **Self-DM idempotency on first send** — `resolveDirectMessageThreadId` checks `recipientId === 'self'` before `parentMessageId`, and the dedupe/access preflight skips when the thread doesn't exist yet (DMs lazily create on first send).
- **Provider fallback short-circuit** — `SpiritService.advanceRun` no longer fails a run when the preferred provider's key is missing; the runtime fallback in `resolveSpiritModel` walks every configured provider with a key.
- **Provider-aware `member.model` on fallback** — when `resolveSpiritModel` falls back to a different provider, `member.model` (which is provider-specific to the original) is ignored, falling through to the provider's `defaultModel`.
- **Terminator overwrite on mirror-suppress** — `advanceRun` now preserves the silent terminator (`channel.ack` / `channel.pass`) that mid-run side-effects wrote onto the run row, instead of clobbering it with the model's original publishing toolcall.
- **Supervisor ack-loophole** — `runSupervisorAlertTurn.publishedViaTool` now excludes `channel.ack`; a supervisor that acks a mention emits `member.must_reply_failed` so the human sees the missing reply.
- **`channel.handoff` runId metadata** — handoff messages now carry `metadata.runId` so run-detail views associate the message with its originating run.
- **MCP test endpoint HTTP status** — `POST /settings/mcps/:id/test` returns `502` (with full diagnostic `TestMcpResponse` body) when the upstream MCP runtime fails, instead of a misleading `200 OK { ok: false }`.
- **`isVacuousAck` over-suppressed substantive bodies** — "Got it, here's the file at /tmp/spec.pdf" was being treated as vacuous, dropping the auto-re-mention and sending the counterparty a soft `channel-read` wake. Residue check now allows action verbs (sending, drafting, deploying, …) and path/numeric tokens to mark the body substantive.
- **`pairMentionWindows` unbounded growth** — per-pair mention back-pressure map never evicted empty keys; now sweeps expired entries when map size crosses 1024.
- **`isSensitiveWorkspacePath` expanded** — covers `credentials.json`, `service-account.json`, `secrets.yaml`, `*.tfvars`, `*.kubeconfig`, `*.pgpass`, `*.htpasswd`, `*.keystore`, `*.jks`, `*.gpg`, `id_rsa*` (and its DSA/ECDSA/Ed25519 siblings), `.gcloud` / `.azure` / `.docker` / `.kube` / `.codex` directories. Read-only default-on was previously surfacing these to agents under workspace-root scope.
- **Past-tense completion extraction** — `commitment-service.ts` adds `extractCompletion(body)`: agents that announce delivered work past-tense ("I have drafted the BRD and saved it to `ai/memory-bank/site-setup.md`") now land as `completed` todos with the artifact path. The goals rail surfaces these (last 24h) with a green ✓ badge so humans see what was actually produced, not just what was promised.
- **Cross-cutting terminator preservation** — same silent-terminator preservation that landed in `SpiritService.run()` now also mirrors into `SpiritService.advanceRun`; mid-run mirror-suppression (`channel.ack`) won't be clobbered by the model's original publishing toolcall on either path.

### Tests
- Added `system-prompt-builder.test.ts` (10 cases) — cache-stability invariant: hash determinism, scaffold inclusion, procedures.md inclusion behaviour, `buildWakeContextMessages` mention/anti-mirror/self-followup combinations, structural assertion that the cacheable-system input type cannot accept a `wakeReason` parameter.
- Added `self-procedure.test.ts` (7 cases) — write→read round-trip, dedup of exact duplicates, paraphrased entries kept distinct, remove by index + out-of-range rejection, eviction at the 4KB cap.
- Added `decision-log-extractor.test.ts` (14 cases) — positive matches across the keyword set, leading `@First Last,` mention strip, fenced/quoted-block rejection, length floor, multi-line "first match wins".
- Updated `channel.test.ts` for the expanded `ALWAYS_AVAILABLE_AGENT_TOOLS` (channel.recall + memory.* + self.procedure.*).
- Updated `db.test.ts` legacy-migration fixture to include the dormant `memory_entries` table so migration 027's `ALTER TABLE` doesn't fail against the pre-006 schema baseline.
- Added `mirror-guard.test.ts` (33 cases): `isMirrorFragileModel` matching, `isVacuousAck` positive + substantive-rejection regressions, `detectMirrorChain` short-window / empty-body / pair-mirror / substantive-content cases, `shouldSuppressForMirror` end-to-end.
- Extended `commitment-service.test.ts` to **44 cases** (was 30): adds runtime-behaviour coverage for the post-stall fixes — `onAgentMessagePublished` dedup (single insert + restatement updates existing + per-member isolation + past-tense bypass + path-bearing completion closes matching open), and `onRunCompleted` empty-wake handling (reset on publishing terminator, untouched on `channel.pass`, increment on NULL terminator, `due_at` short-circuit on threshold hit, no-op on non-self-followup wake reasons), plus 4 in-channel delivery cases (resolves open commitment on past-tense inline, on "Here is the X" shape, token-overlap floor rejects unrelated content, length floor rejects 1-line "I have done it" vacuous claims).
- Total suite: **283 passing** in `@ujima/orchestrator` (was 269); 755+ across the monorepo (excluding the two test-less packages `@ujima/webview` and `ujima-vscode-extension`).

### Changed
- **Schema migrations** — `022_todos_commitment_fields` adds commitment columns + two indexes; `023_todos_idle_progress_index` adds the partial covering index for the idle sweeper hot path; `024_todos_empty_wake_count` adds the empty-wake counter used by the early-escalation path; `026_workspace_files_fts` adds `workspace_files` + FTS5 virtual + triggers for the new artifact recall path; `027_memory_entries_kv` activates the dormant `memory_entries` table with `key` / `expires_at` / `source_message_id` / `last_recalled_at`; `028_decision_log` adds the append-only decision log.
- **`ALWAYS_AVAILABLE_AGENT_TOOLS`** grows from 14 → 20 entries: adds `channel.recall`, `memory.write` / `memory.recall` / `memory.forget`, `self.procedure.add` / `self.procedure.remove`.
- **`AiService.constructor` repo type** widened from `RepositoryReader` to `ApiRepository` — the new ground-truth blocks (`<workspace-state>`, `<self-followup-context>`) read from optional methods only exposed on the wider interface (todos, decision_log, memory_entries).
- **Schema additions in `@ujima/shared`** — new exports: `MemoryEntrySchema` + `MemoryEntryKindSchema` + `MemoryEntry` + `MemoryEntryKind`; `WorkspaceFileSchema` + `WorkspaceFile`; `DecisionLogEntrySchema` + `DecisionLogEntry`.
- **`TodoSchema`** adds `emptyWakeCount` (non-negative integer, default 0). Reset by publishing terminators on self-followup wakes; incremented by NULL/`self.note`-only terminators; short-circuits `due_at` after `maxEmptyWakes`.
- **`TodoStatus` enum** adds `expired` and `blocked`.
- **`WakeReason` enum** adds `self-followup` (scheduler-originated wake; mandatory-reply contract is NOT active for this reason).
- **`SocketEventNames`** adds `agentAck`, `mirrorSuppressed`, `echoSuppressed`, `commitmentCreated`, `commitmentUpdated`, `commitmentExpired`, `memberEmptyWake`.
- **`team.config` version bumped to 4** — auto-fills empty `role.tools: []` by role class on next daemon restart; users who deliberately want a narrower surface can edit via settings UI after migration.

### Operational notes
- Sweeper safety: 60s tick uses `claimIdleCommitment` (atomic `UPDATE` keyed on prior `last_progress_at`) so two overlapping sweeps or a daemon restart mid-sweep don't double-wake the same row. `apiServices.stop()` is `Promise<void>` and awaits any in-flight sweep before resolving — daemon shutdown should call it BEFORE closing the DB handle.
- Single-daemon assumption today: there is no leader lease (`sweeper_leases` table). If running multiple daemons against the same DB, expect duplicate deadline-letters until the lease is added.

### Initial setup
- Initial setup and scaffolding for Ujima Agents monorepo.
- Defined `packages/shared`, `packages/ujima`, and core CLI package outlines.
- Established Phase 1 plan and documentation.
- Integrated `SKILL.md` standard for the Agent Skills Library.
- Standardized open-source repository files (LICENSE, Issue/PR templates, Badges).
