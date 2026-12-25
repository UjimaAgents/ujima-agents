# Ten-x goal: where the work stands (25 December 2026)

Rows are defined in `ten-x-with-less-code.md`. This branch, `feat/ten-x-less-code`, starts with a snapshot commit of the owner's uncommitted work (`b0f3aa39`).

## Merged here
Branches `tenx/roles`, `o4`, `providers`, `taskmode`, `delete`, `proxy`, `context`, `data`, `loop`, `wake`, plus R23 (daemon stops when its terminal is gone). Build, typecheck, lint and all tests pass (1,309).

## Finished on their own branch, not merged
1. `tenx/tools` (S1, S3-S7, S9, S10, M4, R10-R13, P4, P9, C7). Expected conflicts: `repository-reader.ts`, `settings.ts`, `run-transcript.test.ts`, `to-model-messages.ts`, `tool-output.ts`, `governance-rules.ts` (delete it), `repositories/index.ts`, `agent-prompt.ts`, `ujima/src/constants.ts`.
2. `tenx/web` (P6, R17, R20, R21, P11, M3, M14, N1-N4). Expected conflicts: `channels.int.test.ts`, `transport.int.test.ts`, `use-conversation-sync.ts`, `ujima-daemon.ts`, `conversation.ts`, `spirit-service-base.ts` (keep its rooms and the `restart` field), `repositories/index.ts`, `messages.ts`, `repositories.test.ts`. Delete `workflow-api-*` and `message-store.ts`. Its new daemon routes need a line in `apps/web/src/server/daemon-routes.ts`.

New repository functions go in the `databaseFunctions` list in `packages/runtime-core/src/repositories/index.ts`. New migrations go after 068.

## Not built
- D7: remove the `UJIMA_MCP_DISPATCH` legacy path (amend ADR 0003).
- O6: remove worker and supervisor task sessions (amend ADR 0004).
- N7: connector sign-in, using `packages/mcp-client/src/oauth.ts`.
- N6: optional `fallbackProvider`, used in `generateRunReply` before any output exists.
- M13: one repository type instead of `ApiRepository` beside `Repository`.
- Docker: browser setup returns 403 when `WEB_HOST=0.0.0.0` (`apps/web/src/app/api/onboarding`).
- Unused code: `recordUsage`, `shared/src/governance.ts`, `checkPermission`.

## Known problems still open
- Direct messages and approvals go to every member's browser through the organization socket room. Thread and channel rooms have no organization in their name.
- `agent.manage` always fails when a model calls it (empty `resourcePath`).
- An agent made from a preset role may have no workspace folder, so its file and shell tools fail (check again: the role presets now use `.`).
- S11: a role's `tools` list cannot withhold always-available tools.
- MCP path arguments are not checked against the workspace.

## Then
Independent review of the whole diff, browser check, benchmark and line count against the baseline (production 146,404 lines, tests 37,478), docs and ADR updates, status per row in the goal file.
