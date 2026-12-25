# @ujima/api

The local API that runs agents and stores all organization data. The [web UI](../web), the [VS Code extension](../vscode-extension), and the CLI are its clients.

| Path | Contents |
|------|----------|
| `src/main.ts` | Startup |
| `src/transport/server.ts` | Fastify app, authentication, and TLS |
| `src/transport/routes/` | HTTP routes |
| `src/transport/realtime.ts` | Realtime events |
| `test/` | Integration tests |

Agent turns, tools, and approvals are in `packages/orchestrator`. Storage is in `packages/context-store`. While the API runs, its reference is at <http://localhost:7511/docs>.

## Behavior to preserve

- Clients authenticate with the bearer token in `$UJIMA_HOME/token`. The web server also sends the member's session in the `x-ujima-session` header.
- Session tokens are stored as SHA-256 hashes. The browser never receives the bearer token.
- File paths are resolved through symbolic links, then checked against the project folder and the role's workspace scopes.
- Changes to an organization without a project folder return `409` with `ERR_NO_WORKSPACE_ROOT`.
- The [team config](../../docs/configuration.md) owns the fields it sets. Removing an agent retires it, and removing a channel archives it.
- `general`, `group`, and `task-run` channels move messages older than 90 days to `$UJIMA_HOME/archives/channels/`.

## Develop

```bash
bun --cwd apps/api run dev
bun --cwd apps/api run typecheck
bun --cwd apps/api run test
```
