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

An agent takes a turn when something wakes it: a direct message, a mention, a schedule, or a workflow. A message that mentions agents wakes only those agents. `@all` mentions everyone in the channel.

A channel's **Members** tab sets how each agent behaves there:

| Mode | Behavior |
|------|----------|
| Active (default) | Also reads messages from people that mention nobody, and can reply to them |
| Passive | Replies only when mentioned |
| Muted or Temp Disabled | Does not wake, even when mentioned |

### Let agents decide when to answer

Without a mention, every active agent in the channel reads your message. Turn on **Settings → Team → Agents decide when to answer**, and a small model picks who answers instead. The others stay asleep. The line under each message shows who takes it. Open that line to ask another agent too.

The switch uses a provider you already connected and picks a small, cheap model there. Select **Change** to choose another provider or model. OpenRouter has models made for decisions, and any chat model of another provider works too. Each decision sends the new message, up to six earlier messages, and the names and roles of the agents to that provider. Direct messages and mentions never need a decision.

If no decision comes back within a few seconds, everyone answers, and the line says why. With decisions on, an agent's message can also wake a colleague without a mention, at most four times in a row until a person writes.

## Limits on agent work

- One turn stops after 50 steps. Ask the agent to continue, and it goes on from there.
- Agents can wake each other 30 times within a day in a conversation. Then they stop until a person writes there.
- Stopping an agent also stops its running command and the agents it delegated work to. Commands that it left running in the background go on until you stop them or Ujima stops.

## Approvals

Some tool calls pause until a person allows or rejects them. You choose how shell commands are handled. [Security](security.md) lists what needs approval.

## Workflows

A workflow definition is a repeatable procedure made of agent, approval, and output steps. Build one under **Workflows** in the sidebar, then start it from a channel with `@workflow:<name>`.

## Skills and connectors

- **Skills** are instructions in a `SKILL.md` file. Install them from a GitHub repository under **Settings → Tools → Plugins**.
- **Connectors** are MCP servers that give agents extra tools. Add them under **Settings → Tools**. Their tools need approval by default. A remote connector that needs an account shows **Sign in**. Only the owner can sign in, from a browser on the computer that runs Ujima.

## Find messages and follow the cost

- **Search** in the sidebar finds channels, agents, and messages in the conversations you can read.
- **Settings → General → Notifications → Desktop alerts in this browser** shows an alert when an agent needs you. It works while a Ujima tab is open.
- **Settings → Providers → Token use** shows how many tokens each agent used, and how many were used per day.

## Commands in the message box

| Command | Use |
|---------|-----|
| `/goal` | Turn goal mode on or off for this conversation |
| `/schedule` | Schedule the next message |
| `/summarize` | Compact the thread and keep recent messages |
| `/clear` | Archive the thread and empty the chat |
