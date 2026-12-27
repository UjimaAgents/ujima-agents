# ujima CLI

Source of the `ujima` command: `start`, `stop`, `init`, `reset-password`, `startup`, and `update`. Internal package, published as part of [`@ujima/agents`](https://www.npmjs.com/package/@ujima/agents).

Commands, flags, and environment variables are in the [CLI reference](../../docs/cli.md).

`src/main.ts` parses commands and runs them. `src/init-flow.ts` holds the `ujima init` questions.

```bash
bun run --cwd packages/cli build
```

In this repository, `ujima update` does not install anything, so it cannot replace a development build.
