# @ujima/shared

Schemas, realtime event contracts, and workspace path checks shared by the API, web UI, CLI, and framework. Internal package, not published to npm.

- `@ujima/shared`: Zod schemas and types
- `@ujima/shared/browser`: the subset that is safe in a browser
- `@ujima/shared/workspace`: path helpers such as `resolveWorkspacePath`

Keep this package independent of any framework, and keep the path checks strict.

```bash
bun run --cwd packages/shared build
```
