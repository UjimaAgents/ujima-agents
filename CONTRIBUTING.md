# Contributing to Ujima Agents

Thanks for helping. Keep changes small and direct: we prefer a plain implementation over an abstraction, and removing code over keeping it.

## Set up

You need [Bun](https://bun.sh) and Node.js 20 or later.

```bash
bun install
bun run dev:stack   # API on 7511, web UI on 3452
```

| Folder | Contents |
|--------|----------|
| `packages/shared` | Schemas and contracts used everywhere |
| `packages/ujima` | Team config, roles, and prompts |
| `packages/orchestrator` | Agent turns, tools, and approvals |
| `packages/cli` | The `ujima` command |
| `apps/api` | Local API |
| `apps/web` | Web UI |

[CONTEXT.md](CONTEXT.md) defines the project vocabulary. [docs/adr](docs/adr) records design decisions.

## Before you open a pull request

```bash
bun run verify                                          # lint, typecheck, build, and test
bun run test:ci packages/ujima/src/index.test.ts        # one test file, after a build
```

- Explain what changed, why, and what users will notice.
- Include the commands you ran.
- Update the matching page in [docs](docs/README.md) when behavior changes.
- Aim for under 500 added lines. CI blocks a pull request that adds more than 2,000 lines net of deletions. Lockfiles do not count. To check:

  ```bash
  BASE_SHA=origin/main bash .github/scripts/check-pr-size.sh
  ```

- Do not add fallbacks or defensive layers unless they solve a real problem.
- Report security problems through the [security policy](SECURITY.md), not a public issue.

## Release

Pushing a `v*` tag publishes `@ujima/agents` to npm. The version is in [`packages/distribution/package.json`](packages/distribution/package.json).

1. Check that CI passes on `main`, and add user-facing notes under `[Unreleased]` in [`CHANGELOG.md`](CHANGELOG.md).
2. Set the version. This also moves the changelog notes:

   ```bash
   bun run release:prepare 0.2.0
   ```

3. Commit, tag, and push. The tag must be `v` plus the exact package version:

   ```bash
   git add packages/distribution/package.json CHANGELOG.md
   git commit -m "chore(release): v0.2.0"
   git tag v0.2.0
   git push origin main && git push origin v0.2.0
   ```

The tag must be on `main`. The [release workflow](.github/workflows/release.yml) runs all CI checks, builds the package and every platform bundle, and publishes only when all of that passes: first npm, then the GitHub release, the Docker image, and the website. If a publishing step fails, run the failed jobs again; a version that is already on npm is skipped. It needs the `NPM_TOKEN`, `FIREBASE_PROJECT_ID`, and `FIREBASE_SERVICE_ACCOUNT` repository secrets.

A version with a suffix, such as `0.2.0-beta.1`, goes to the `next` channel on npm and does not replace `latest`.

Pull requests that change release files run the same workflow as a rehearsal, which publishes nothing. After the workflow is on `main`, you can also start a rehearsal by hand: **Actions**, **Release**, **Run workflow**.

The npm page shows the root `README.md`, which the build copies into `packages/distribution`. Use absolute links there, because npm does not have the rest of the repository.

To test a release locally:

```bash
bun run release:dist     # build packages/distribution/dist
bun run release:smoke    # pack, install, and start it
bun run release:check    # compare the tag with the version; set TAG=v0.2.0 if you are not on a tag
```
