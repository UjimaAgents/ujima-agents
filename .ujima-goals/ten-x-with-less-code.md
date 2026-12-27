# 10x Ujima With Less Code

**Status:** built on the local branch `feat/ten-x-less-code`, not pushed.
**Owner:** unassigned
**Requested by:** Precious Vincent
**Created:** 2026-12-25
**Supersedes:** the findings list in `ujima-end-to-end-systems-audit.md`

## Goal

Make Ujima agents much more reliable, faster and cheaper to run, and end with less code than we started with. Every change should delete more than it adds. Where a change must add lines, the reason is stated.

## Result (25 December 2026)

All owner decisions follow the recommendation in the table below. All rows are done. M7 (expired events are never removed) is closed instead, because nothing uses the queue any more; its empty table stays.

Rows found during the work, also done: S11 (a role can take tools away from its agents with `withheldTools`, as the owner decided), S10 (short forms such as `rm -r -f` and `git push -f` ask too), R23 (the daemon stops when its terminal is gone), M15 (the database is saved on shutdown under Bun), M16 (`ujima init` stops when the config file is missing), M17 (an unused provider field), private conversations reach only their members, browser setup accepts the addresses that Docker uses, and agents made in the browser get the project folder.

Four independent reviews covered the change by area, and a fifth covered the fixes that followed. What they confirmed is fixed, except one case left on purpose: a message that an agent has taken into a run which then fails is not answered, but the failure shows in the conversation.

Two later reviews covered what was new or had no review before: `withheldTools` (9 findings), and plugins, procedures, workflows and file paths (12 findings). All 21 are resolved. The code fixes have tests that fail on the older code, apart from the time limit for Git, which was checked by hand. One was resolved by removal: connector tools on a workflow step never worked, so the editor no longer offers them. Nobody has reviewed these fixes.

Added at the owner's request: search in a provider's full model list, and a fallback model for summaries and automatic reviews.

### Measured

Both versions ran the same script on the same computer: the daemon with eight agents and a local model that only follows a script. "Before" is commit `b0f3aa39`.

| What | Before | After | Change |
|---|---|---|---|
| Model requests for "@Ava fix this" in a channel with 8 agents | 8 | 1 | 8 times fewer |
| Text sent to models for that message | 368,256 characters | 32,121 characters | 11 times less |
| Text sent for a direct message that takes 5 steps | 222,125 characters | 161,761 characters | 27% less |
| The same 5 steps on Claude, weighted with its cache prices | 222,125 | about 54,400 | about 75% less (calculated, not measured at the provider) |
| Text sent for a message that mentions nobody (8 agents read it) | 397,816 characters | 258,650 characters | 35% less |
| Role presets loaded with the workspace page | 2,279,966 bytes | 74,695 bytes | 30 times less |
| Loading a page of channel history (50,000 messages) | 5.6 ms | 0.2 ms | 28 times faster |
| Loading a page of thread history (50,000 messages) | 0.25 ms | 0.23 ms | no real change |
| Production lines | 146,404 | 113,201 | 33,203 fewer (23%) |
| Test lines | 37,478 | 39,109 | 1,631 more |

A single model reply is not faster, as expected. The audit's figure for history (6.40 ms) holds for channels, not for threads.

About 19,200 of the removed production lines come from the owner decisions O4, O5, O6, O8 and O10, and about 13,800 from the other rows.

| "Done when" | Result |
|---|---|
| Safety and "Agents finish the work" rows fixed or closed | Yes |
| An addressed message starts one run | Yes |
| At least 50% fewer input tokens at full price per turn | Yes by calculation: about 85% fewer over 5 steps on Claude |
| Under 200 KB of role data per workspace page | Yes, 75 KB |
| At least 8,500 production lines fewer before owner decisions | Yes, about 13,800 |
| Unit, integration, lint and type checks pass | Yes: 1,582 tests pass, 6 are skipped because `rg` and `fd` are not installed here |

### Known limits

- A connector that runs on this computer gets its path arguments unchecked, so workspace scopes do not limit it. This stays: Ujima cannot know which arguments are paths or what else the program opens. Connector calls need approval by default.
- Connector sign-in was tested with a provider written for the test, not with a real one. It needs a provider with dynamic client registration and PKCE. Tokens are plain-text files that only the owner's user can read, like all other secrets.
- Not run: Docker, real model providers, a real Codex sign-in, a daemon that listens on `0.0.0.0`, plugins from private or SSH repositories, and anything on Windows or Linux. Look-alike letters in file names were checked on APFS, the usual macOS disk format, and not on HFS+ or NTFS.
- Not reviewed: the web screens for plugins, workflows and culture, and how workflows behave with many parallel steps.
- An approved shell command is not limited to the workspace.
- A database upgraded by this branch (migrations 065 to 069) cannot go back to an earlier version.

## What "10x" can and cannot mean

Some paths can improve tenfold or more, because today they do work nobody needs. A single model reply cannot: most of its time is the model thinking.

| Path | Today | After | Basis |
|---|---|---|---|
| Runs started by "@Ava fix this" in a channel with 8 agents, none muted or passive | 8 | 1 | Code reading |
| Role presets sent with each workspace page render | 2.27 MB | about 0.07 MB | Size measured; how often it is sent comes from reading |
| Loading a page of history (50,000 messages, 50 threads) | 6.40 ms | 0.31 ms | Measured on synthetic data |
| Cost of the repeated prompt prefix over a 10-step Claude turn | 100% | about 22% | Estimated from cache pricing |
| Production lines | about 145,000 | about 135,000 to 136,000, or about 117,000 with every owner decision | Counted today; reductions are estimates |

## Scope

Included: agent loop, context, tools and approvals, wakes and scheduling, workflows, web app, data layer, providers and install, dead code.

Line baseline: 144,949 production lines and 36,092 test lines in tracked `packages`, `apps`, `scripts` and `tools`, without the generated role prompts.

Not included: the visual redesign, new providers, and the documentation rewrite, which runs separately.

## Method

Eight read-only audits covered the tree at `f4dca481` plus the uncommitted work. The unit suite (929 passed) and the integration suite (221 passed) were green, so none of the bugs below is caught by a test today. Lint, typecheck, build and end-to-end tests were not run.

**Proof** column: *Checked* means the code path was confirmed a second time, by reading or by a small probe. *Reported* means one auditor traced it and it needs a second look before work starts. None was reproduced in a running daemon.

**Lines** column: estimated production lines, then test lines. **Effort:** S is under a day, M is a few days, L is a week or more.

## Task breakdown

### 1. Safety

| # | Problem and fix | Impact | Effort | Lines | Proof |
|---|---|---|---|---|---|
| S1 | The "require approval for writes" switch is saved and shown but never enforced (`services/policy.ts`, last return). Enforce it or remove it. | High: people believe file edits are gated | S | +3 / +20 | Checked |
| S2 | Any agent can approve a workflow gate meant for a person. `workflow.transition` skips both permission layers, using a flag documented as reserved for replaying approved calls, and the engine never looks at the caller. Pass the caller and allow only the named approver. | High | S | +8 / +20 | Checked |
| S3 | "Always allow git" also allows `git status && <any command>`. Match each command in the chain. | High | S | -8 / +20 | Checked (probe) |
| S4 | "Always allow" grants work but never appear in Policies, so they cannot be revoked. The screen reads `governance_rules`, which nothing writes. Read the approvals instead. | High | S | 0 to -90 / +20 | Checked |
| S5 | A goal opened by an agent changes "always review" to automatic review. Keep the stricter setting. | High | S | +4 / +15 | Checked |
| S6 | `fetch` and `download` report success on failed requests, can overwrite a file with nothing, and check for private addresses only on the first URL. Use one shared request path. | High | S-M | -45 / +30 | Checked |
| S7 | Full prompts are written unencrypted to `~/.ujima/agent-loop` by default and never pruned. Log only when asked. | High | S | 0 | Checked |
| S8 | Five run routes on the daemon have no organization check. The web proxy is their only guard. Move the check to the daemon. | Medium; required before D1 | S | 0 | Checked |
| S9 | Shell commands and connector servers receive the daemon's whole environment, including provider keys exported there (`tools/shell.ts:258`, `mcp-client/src/transport.ts:55`). Remove secrets before passing it on. | High for anyone who sets keys as environment variables | S | +8 / +15 | Checked |

### 2. Agents finish the work

| # | Problem and fix | Impact | Effort | Lines | Proof |
|---|---|---|---|---|---|
| R1 | A reply that fails to send still ends the run, so the user sees nothing. Stop only on a successful reply. | High | S | +10 / +30 | Checked |
| R2 | Runs stop at 12 steps without saying so. Raise the cap, then continue within a limit. | High | S | +12 / +25 | Checked |
| R3 | A second approval in one run replays the first tool. Mark a replayed step finished, and await the resumed run. | High | S | +8 / +40 | Checked |
| R4 | "Non-blocking" delegation blocks, its timeout cannot fire, and a delegate waiting for approval is marked failed. Do not await the wake; check for a final state. | High | S-M | +13 / +50 | Checked |
| R5 | Restarting fails every paused run and deletes its approvals. Queued wakes are not resumed, and stopping one agent drops wakes queued for others. | High | S-M | +10 / +70 | Checked, except the start-up drain |
| R6 | Stop does not stop. Delegate stop, `agent.manage kill` and workflow abort change a status while the model keeps running. Send all three through `cancelRun`. | High | S | 0 / +50 | Checked |
| R7 | Heartbeats and agent-made schedules never do the work: they run as a person, drop the prompt, or post text nobody reads. The first preset, `*/30`, is rejected. Post the prompt, then wake a chosen agent. | High | M | +20 / +30 | Checked |
| R8 | A message sent during a run never reaches the running agent. The cursor points the wrong way. | High; saves up to one full run | S | -25 / 0 | Checked |
| R9 | A final reply written as plain text never wakes the agent it mentions. | High when it happens | S | +2 / +25 | Checked |
| R10 | `shell` discards output when a command fails and stops everything at 30 seconds. Return the output, allow a longer limit. | High: agents fix failures blind | S | +5 / +15 | Checked |
| R11 | `edit` corrupts text containing `$$` or `$&` and refuses to delete text. Use a literal replace. | High | S | -45 / +20 | Checked (probe) |
| R12 | `agent.manage` can never be approved: its approval record is invalid. | High | S | +3 / +20 | Checked (probe) |
| R13 | A connector that crashes while idle stays dead until restart. | High | S | -20 / 0 | Checked by reading |
| R14 | A second approval in the same workflow run does nothing, because its key repeats. | High | S | 0 / +15 | Checked |
| R15 | Starting a delegate or workflow thread overwrites the parent channel's member list. | High | S | -20 / +30 | Checked |
| R16 | Workspaces share the thread id `general`, so one can take another's history. Make the key per organization. Needs a migration. | High with more than one workspace | M | +45 / +30 | Checked; the visible effect is Reported |
| R17 | Direct messages to agents outside the starter team show Offline and block typing. | High | S | -18 / +20 | Checked in part; touches uncommitted work |
| R18 | Ollama added in the browser without a key fails on the first message. | High for local-model users | S | +1 / +10 | Checked |
| R19 | Config sync can remove the owner from a channel, and it deletes a broken saved team without saying why. | High for config users | S | +5 / +15 | Checked |
| R20 | The workflow run page does not update live, and unread badges count internal events. | Medium | S | +13 / +20 | Checked |
| R21 | Connectors attached with the "supervisor" scope reach no agent. Remove the option. | Medium | S | -60 / 0 | Checked |
| R22 | A model stream that breaks midway is not retried. | Medium | M | +10 / +25 | Reported |

### 3. Speed and cost

| # | Problem and fix | Impact | Effort | Lines | Proof |
|---|---|---|---|---|---|
| P1 | No cache markers are sent to Claude, so about 31,000 characters are paid for in full at every step. | High: about 78% off that prefix (estimate) | S | +8 / 0 | Checked |
| P2 | Mentioning one agent wakes the whole channel. Wake only the mentioned agent. | High: N runs become 1 | S | +2 / +15 | Checked; owner decision |
| P3 | Agent-to-agent chatter has no ceiling, and stuck tasks are nudged every 10 minutes without end, even before a plan is approved. Replace five throttles with one budget per thread. | High | M | -225 / -50 | Checked in part |
| P4 | Tool output has no useful limit (up to 5 MB), and running out of context throws instead of trimming. | High | S-M | +30 / +20 | Checked |
| P5 | Automatic compaction ignores tool output, the largest part of a long thread. | High | S-M | -20 / +20 | Checked |
| P6 | Every workspace render, including each conversation switch, makes three daemon calls in a row and sends every role's full prompt. Send names only and load a prompt when needed. | High | S | +15 / 0 | Size measured, the rest read in code; both files have uncommitted edits |
| P7 | The message table lacks the index that history needs. | High for large workspaces | S | +14 / 0 | Checked and measured |
| P8 | Each turn reads the whole thread, and each streamed chunk triggers two database reads. | Medium to high | S | +3 / +15 | Checked. Do after R6 |
| P9 | Connectors start one after another before every turn. Start them together and reuse them. | High with several connectors | S-M | -15 / +15 | Checked |
| P10 | The Claude Code provider shows nothing until the whole answer is finished. Stream it. | High for those users | M | +15 / +30 | Checked |
| P11 | Every open tab polls each active run every 3 seconds, and stream chunks go to the whole organization. | Medium | S | +5 / 0 | Checked |
| P12 | The npm install includes a 240 MB Claude binary. Make it optional. | Medium | M | to be sized | Size measured; fix untested |

### 4. Better agent context

| # | Problem and fix | Impact | Effort | Lines | Proof |
|---|---|---|---|---|---|
| C1 | In a direct message with a person, the agent is told it is talking to "ANOTHER AGENT, not a human". Being named in a channel is never detected. | High | S | -10 / +20 | Checked |
| C2 | Compaction hides the two most recent turns, the ones `compaction-summarization-improvements.md` set out to keep. | High | S | 0 / +15 | Checked |
| C3 | Other people's messages have no name, and other agents' tool calls look like the agent's own. | High | S | +8 / +15 | Checked |
| C4 | Memory instructions never load, because the code looks for `memory.write` and the tool is `memory_write`. Prompts also name tools that do not exist. | High: 0 of 63 recorded prompts had them | S | -35 / 0 | Checked in logs |
| C5 | Memory search still misses words after about 50 characters and full-sentence questions, after the work in `fix-memory-recall.md`. | High | S | +4 / +15 | Checked (probe) |
| C6 | Mandatory procedures are dropped when the prompt budget is tight. | Medium to high | S | 0 / +10 | Checked |
| C7 | Prompts repeat rules (one mentions `channel.close` 19 times), and seven tools have no description. Cut the first, write the second. | Medium | M | -55 / +15 | Reported |

### 5. Delete code

| # | What goes | Lines | Effort | Proof |
|---|---|---|---|---|
| D1 | 75 web proxy files become table rows, which also removes an extra session check from 26 of them. Needs S8 first. | -2,500 to -2,950 | M | Pattern checked, each route not |
| D2 | Second copy of the landing page in `apps/web`. Commit the new `app/page.tsx` first. **Ask first:** `content.ts` and `hero-section.tsx` in this folder have uncommitted edits. | -1,529 | S | Checked |
| D3 | Unused web components, including a toast system nothing calls. `run-card.tsx` has uncommitted edits. | -1,370 | S | Checked in part |
| D4 | License package and tools; the requirement was dropped in 0.0.16. Check that the Cloudflare Worker is retired. | -683 / -394 | S | Checked |
| D5 | Unused functions, one-sided socket events, and removed tools that still have code. | -1,278 or more | S | Reported; let `tsc` confirm |
| D6 | Uncalled routes and repository methods. | -300 | S | Reported |
| D7 | Old connector start path, kept behind a kill switch that ADR 0003 said would go. | -350 / -230 | S | Reported |
| D8 | About 220 one-line forwards in the repository index. | -900 | M | Checked; file has uncommitted edits |
| D9 | Tracked junk: `diff.txt`, `test-zod.ts`, `playwright-report/`, `test-results/`, `.tmp-vitest-junit.xml`. | -1,929 (not source) | S | Checked |

### 6. Smaller items

All Reported unless marked. Each is S unless stated.

| # | Problem | Lines |
|---|---|---|
| M1 | One long scheduled job blocks all other jobs, and saving it afterwards undoes edits made while it ran (Checked). Fix with R7. | in R7 |
| M2 | If two parallel workflow branches fail and one is retried, the run stays "running" with no buttons. | +4 |
| M3 | Events that arrive while a conversation opens can be missed, and the whole thread is then reloaded. | -12 to +25 |
| M4 | Raw tool input is stored in the audit log. | small |
| M5 | Codex errors from the server are hidden, and its request code is duplicated. | -110 |
| M6 | History loads every member again for each message without stored mention names (Checked). | +2 |
| M7 | Expired pending events are never removed; `purgeExpired` has no caller (Checked). The queue also drops events above 256. | -32 |
| M8 | The model picker offers model ids that do not work. | +3 |
| M9 | Linux start-up service type, reused process ids, and an update check without a timeout. | +7 |
| M10 | Five release test files never run (Checked), Playwright points to a missing `e2e` folder (Checked), and `verify:full` runs end-to-end tests twice (Checked). | small |
| M11 | About ten workspace dependencies are declared but unused. | manifests only |
| M12 | Role prompts are 2.4 MB of TypeScript; load them from Markdown files. M | 0 |
| M13 | The repository interface is written by hand twice. L | about -1,000 |
| M14 | Conversation view builds the same trace twice and discards its Markdown cache. | -20 |

### 7. Features worth adding

| # | Feature | Why | Effort | Proof |
|---|---|---|---|---|
| N1 | Message search | The database query exists; only a route and a box are missing | S | Reported |
| N2 | Desktop alerts for approvals and questions | Agents wait silently when nobody is looking | S | Reported |
| N3 | One list of all pending approvals | The workspace-wide count sees only the open thread | S, -12 lines | Checked |
| N4 | Team-wide token and spend view | Cost is invisible today | M | Reported |
| N5 | Cheaper model for summaries and reviews | They use the same expensive model as the main work | S | Reported |
| N6 | Fall back to a second provider during an outage | One provider failing stops its agents | M | Reported |
| N7 | Sign-in for connectors | Agents can propose Notion or Linear, but nobody can sign in to them | M | Checked: the code exists and nothing calls it |

## Owner decisions

| # | Question | Recommendation | Lines |
|---|---|---|---|
| O1 | Should "require approval for writes" work or go? It defaults to on, so enforcing it adds a prompt to every edit. | Enforce it, and default it to off | +3 |
| O2 | Should a message that mentions one agent wake the others? | No | +2 |
| O3 | May an agent-opened goal relax "always review"? | No | +4 |
| O4 | Keep the VS Code extension? It is not released and runs its own copy of the agent runtime. | Delete; rebuild later as a thin client | -10,300 |
| O5 | Remove the older task-mode runtime? Its product callers are the extension and the client SDK. ADR 0002 must change. | Delete after O4 | -4,390 / -2,200 |
| O6 | Remove worker and supervisor task sessions? No screen or command uses them, but the HTTP route is public. ADR 0004 covers this. | Delete | -1,940 to -3,000 / about -2,600 |
| O7 | Homebrew, Docker and Winget builds look unable to start, because the runtime folder is packed in the wrong place. You chose these channels in June and that goal is 5 of 8 done. Still wanted? | If yes, fix the layout; if no, delete | +8 to fix, or -650 / -145 |
| O8 | Messages are never archived. Schedule it or delete it? | Delete | -250 to -375 |
| O9 | Finish connector sign-in or delete it? | Finish it (N7) | -394 / -238 if deleted |
| O10 | The ChildTask layer from `child-task-orchestration-redesign.md` was never given storage, so it is lost on restart and reports finished delegates as "no reply". Finish it or delete it? | Delete; the message-based path beside it already works | -280 |

## Plan

1. **Baseline.** Record runs per message, tokens per turn, time to first visible text and page payload for three scripted scenarios. Without this no speed claim can be proven.
2. **First week: small fixes with the largest effect.** S1-S4, S7, S9, R1-R4, R6, R8, R10, R11, P1, P6, P7, C1, C2, C4. Nearly all are under a day.
3. **Easy deletions.** D2-D6 and D9, after the current uncommitted work is committed.
4. **Recovery and scheduling.** R5, R7, R9, R15, R16, then P2 and P3 together, because R9 adds wakes and P3 limits them.
5. **Context and cost.** P4, P5, P8, P9, C3, C5-C7.
6. **Large deletions.** S8 then D1; then O4, O5, O6, O10, D7 and D8 as decided.
7. **Features and smaller items.** N1-N7, M1-M14.

One change per pull request. Each bug fix starts with a failing test. Each pull request states its line count.

## Done when

- Every Safety and "Agents finish the work" row is fixed with a test, or closed with a reason.
- An addressed message in a channel starts one run.
- The baseline scenarios show at least 50% fewer input tokens billed at full price per turn.
- A workspace page sends under 200 KB of role data.
- Production code is at least 8,500 lines smaller, before any owner decision, counted against the baseline above.
- Unit, integration, lint and typecheck runs pass.

## Related goals

| Goal file | How it connects |
|---|---|
| `agent-core-strangler-refactor.md` (Implementing) | Wants one agent runtime. O4, O5 and O6 removed the other two. |
| `child-task-orchestration-redesign.md`, `multi-delegate-agent-tool.md` | R4 fixes the "non-blocking" mode they introduced. O10 decides the storage they left open. |
| `ujima-heartbeat-self-improvement-v1.md` | R7 makes its heartbeats run. |
| `claude-code-provider.md` | P10 adds the missing streaming. |
| `distribution-channels-homebrew-docker-winget.md` (5 of 8) | O7. |
| `policy-record-list.md` (marked Completed) | S4: its screen read a table nothing wrote. It now lists the real grants. |
| `emergence-first-prompt-tool-boundaries.md` | C7 follows the same principle. |

## Progress notes

- 2026-12-25: Audit complete. The tables below the result describe the code before the work, not today.
- 2026-12-25: All rows built, reviewed and measured. The token cap is removed: after O5 nothing recorded usage for it, so it could never fire.
- New repository functions go in the `databaseFunctions` list in `packages/runtime-core/src/repositories/index.ts`. Web routes that only pass JSON on are a line in `apps/web/src/server/daemon-routes.ts`. New migrations go after 069.
