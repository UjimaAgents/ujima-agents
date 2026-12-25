# Ujima web UI

The Next.js app for onboarding, channels, approvals, workflows, and settings. It holds no state of its own: the local [API](../api) is the source of truth.

The Next.js server reads the API token and forwards requests to the API. The browser only holds an `HttpOnly` session cookie.

```bash
bun run dev:stack   # from the repository root: API on 7511, web UI on 3452
```

Set `WEB_PORT` or `UJIMA_PORT` to change the ports. Use the existing UI components before adding new ones.
