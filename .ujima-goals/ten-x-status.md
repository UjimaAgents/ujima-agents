# Ten-x goal: where the work stands (25 December 2026)

Rows are defined in `ten-x-with-less-code.md`. This branch, `feat/ten-x-less-code`, starts with a snapshot commit of the owner's uncommitted work (`b0f3aa39`).

## Merged here
All twelve work branches: `tenx/roles`, `o4`, `providers`, `taskmode`, `delete`, `proxy`, `context`, `data`, `loop`, `wake`, `tools` and `web`, plus R23 (daemon stops when its terminal is gone). Build, typecheck, lint and all tests pass (1,515 passed, 6 skipped).

Checked in a browser on the merged build with a fake model: sign-in, a message to one agent of two, the streamed reply. Checked through the web server: message search, token use, role presets, and 401 without a session. The workspace page is 127 KB in a new workspace with two agents.

New repository functions go in the `databaseFunctions` list in `packages/runtime-core/src/repositories/index.ts`. New web routes that only pass JSON on are a line in `apps/web/src/server/daemon-routes.ts`. New migrations go after 068.

## Not built
- D7: remove the `UJIMA_MCP_DISPATCH` legacy path (amend ADR 0003).
- O6: remove worker and supervisor task sessions (amend ADR 0004).
- N7: connector sign-in, using `packages/mcp-client/src/oauth.ts`.
- N6: optional `fallbackProvider`, used in `generateRunReply` before any output exists.
- M13: one repository type instead of `ApiRepository` beside `Repository`.
- Docker: browser setup returns 403 when `WEB_HOST=0.0.0.0` (`apps/web/src/app/api/onboarding`).
- Unused code: `recordUsage`, `shared/src/governance.ts`, `checkPermission`.

## Known problems still open
- Direct messages and approvals go to every member's browser through the organization socket room. Thread and channel rooms have no organization in their name. Streamed text and token counts (`run:chunk`, `run:tokens`) go only to run and thread rooms, so those rooms must stay and need the organization in their name.
- An agent made from a preset role had no workspace folder, so its file and shell tools failed. Not checked again after the merge.
- S11: a role's `tools` list cannot withhold always-available tools.
- MCP path arguments are not checked against the workspace.

## Then
Independent review of the whole diff, a longer browser check, benchmark and line count against the baseline (production 146,404 lines, tests 37,478), docs and ADR updates, status per row in the goal file.
