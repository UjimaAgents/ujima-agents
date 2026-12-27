# Ujima Agents

![Ujima — Your team of AI agents.](https://raw.githubusercontent.com/UjimaAgents/ujima-agents/main/assets/readme-banner.webp)

[![npm version](https://img.shields.io/npm/v/@ujima/agents.svg)](https://www.npmjs.com/package/@ujima/agents)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://github.com/UjimaAgents/ujima-agents/blob/main/LICENSE)

Ujima runs a team of AI agents on your computer. Give each agent a role, choose its model, and bring the team into a shared channel.

For example, drop customer interviews into a channel and ask a researcher to find recurring requests. The researcher can mention a writer, who can turn the findings into a brief and save it in your project folder.

## What you get

- A web UI with channels, direct messages, mentions, and approvals
- Agents with their own roles, models, and folders
- Hosted models, ChatGPT and Claude subscriptions, or local models through Ollama and vLLM
- A searchable model picker with recent releases and an archive of older models
- Workflows, schedules, skills, and MCP connectors
- One command to start everything, and an optional config file to define your team in code

## Quick start

You need Node.js 20 or later and a model provider.

```bash
npm install -g @ujima/agents
ujima start
```

Setup opens in your browser. Create your owner account, choose a project folder, connect a provider, and pick your first agent. If the browser does not open, go to <http://localhost:3452>.

To set up from the terminal instead, leave `ujima start` running and run `ujima init` in a second terminal.

```bash
ujima start --background   # run without keeping the terminal open
ujima stop                 # stop Ujima
ujima update               # install the latest version
```

## Define your team in code

The web UI is enough to run a team. To keep it in version control, save this as `ujima.config.js` in your project folder:

```js
export default {
  name: "Acme Engineering",
  workspace: { root: "." },
  providers: { anthropic: { kind: "anthropic" } },
  roles: [
    {
      name: "backend-engineer",
      title: "Backend Engineer",
      instructions: "Make small, tested changes to the API.",
      provider: "anthropic",
      workspaceScopes: ["apps/api"],
    },
    {
      name: "code-reviewer",
      title: "Code Reviewer",
      instructions: "Review diffs. Report bugs before style.",
      provider: "anthropic",
      workspaceScopes: ["."],
    },
  ],
  agents: [
    { name: "Alex", roleName: "backend-engineer" },
    { name: "Quinn", roleName: "code-reviewer" },
  ],
  channels: [{ name: "general", kind: "general" }],
};
```

In that folder, run `ujima start --no-open`. Open a second terminal in the same folder, run `ujima init`, and choose Anthropic when it asks for a provider. This file format needs Node.js 20.19+ or 22.7+. See [Team config](https://github.com/UjimaAgents/ujima-agents/blob/main/docs/configuration.md) for every field.

## Documentation

| Page | What it covers |
|------|----------------|
| [Getting started](https://github.com/UjimaAgents/ujima-agents/blob/main/docs/getting-started.md) | Install, first run, and your first conversation |
| [Concepts](https://github.com/UjimaAgents/ujima-agents/blob/main/docs/concepts.md) | Organizations, agent members, channels, wakes, and workflows |
| [Team config](https://github.com/UjimaAgents/ujima-agents/blob/main/docs/configuration.md) | Define roles, agents, and channels in a file |
| [Model providers](https://github.com/UjimaAgents/ujima-agents/blob/main/docs/providers.md) | Hosted providers, subscriptions, Ollama, and vLLM |
| [CLI reference](https://github.com/UjimaAgents/ujima-agents/blob/main/docs/cli.md) | Commands, flags, environment variables, and files |
| [Security](https://github.com/UjimaAgents/ujima-agents/blob/main/docs/security.md) | What runs without asking, what needs approval, and where keys are stored |
| [Troubleshooting](https://github.com/UjimaAgents/ujima-agents/blob/main/docs/troubleshooting.md) | Common problems and fixes |

## Security

- File tools stay inside the project folder and the folders you give each role. Turn on **Require approval for writes** to review changes first.
- Shell commands need approval by default. An approved command runs as your user and is not sandboxed.
- Provider keys are stored on your computer as plain-text files that only your user can read.

Read the [security guide](https://github.com/UjimaAgents/ujima-agents/blob/main/docs/security.md) before you use Ujima on important projects. Report vulnerabilities through the [security policy](https://github.com/UjimaAgents/ujima-agents/blob/main/SECURITY.md).

## Contributing

```bash
git clone https://github.com/UjimaAgents/ujima-agents.git
cd ujima-agents
bun install
bun run dev:stack   # API and web UI
```

See the [contributing guide](https://github.com/UjimaAgents/ujima-agents/blob/main/CONTRIBUTING.md) before you open a pull request.

## Community and license

Ask questions in the [WhatsApp community](https://chat.whatsapp.com/Kr6MkvNsiY027UpqsiSSSq), message [@vincent_presh](https://x.com/vincent_presh) on X, or email [oluwaseyinexus137@gmail.com](mailto:oluwaseyinexus137@gmail.com).

Licensed under [MIT](https://github.com/UjimaAgents/ujima-agents/blob/main/LICENSE).
