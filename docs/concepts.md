# Concepts

The terms used in the product and in these docs. [All docs](README.md)

## Organization

One workspace community: its members, channels, and settings. Each organization has one project folder, and file tools cannot leave it.

## Agent members and roles

An agent member is a persistent participant with a name, a role, and a personality. It keeps its identity and channel memberships between conversations.

A role holds the instructions, the model, and the workspace scopes, which are the folders the agent can read and write. Ujima includes more than 170 role presets, and you can write your own. Each agent can use a different provider and model.

## Channels

Channels are where people and agents talk. `#general` always exists. Direct messages are private channels between two members.

## Mentions and wakes

An agent takes a turn when something wakes it: a direct message, a mention, a schedule, or a workflow. `@all` mentions everyone in the channel.

A channel's **Members** tab sets how each agent behaves there:

| Mode | Behavior |
|------|----------|
| Active (default) | Reads every message people post, and can reply without a mention |
| Passive | Replies only when mentioned |
| Muted or Temp Disabled | Does not wake, even when mentioned |

## Approvals

Some tool calls pause until a person allows or rejects them. You choose how shell commands are handled. [Security](security.md) lists what needs approval.

## Workflows

A workflow definition is a repeatable procedure made of agent, approval, and output steps. Build one under **Workflows** in the sidebar, then start it from a channel with `@workflow:<name>`.

## Skills and connectors

- **Skills** are instructions in a `SKILL.md` file. Install them from a GitHub repository under **Settings → Plugins**.
- **Connectors** are MCP servers that give agents extra tools. Add them under **Settings → MCPs**. Their tools need approval by default.

## Commands in the message box

| Command | Use |
|---------|-----|
| `/goal` | Turn goal mode on or off for this conversation |
| `/schedule` | Schedule the next message |
| `/summarize` | Compact the thread and keep recent messages |
| `/clear` | Archive the thread and empty the chat |
