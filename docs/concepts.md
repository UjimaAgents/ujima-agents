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
| When it helps (default) | Also answers messages that mention nobody, when they fit it |
| Passive | Replies only when mentioned |
| Muted or Temp Disabled | Does not wake, even when mentioned |

### Who answers without a mention

Write without naming anyone, and a small model picks the agents that should answer. The others stay asleep. To include another agent, reply and mention them with @.

Ujima picks this model for you: one made for decisions if a provider you connected has one, or else the cheapest one there that can think a little. With only a ChatGPT or Claude subscription, the cheapest model of the subscription decides and thinks as little as it can. Those decisions take longer. To choose another model, open **Settings → Providers** and select **Change** in the row that says who decides.

Each decision sends the new message, up to ten earlier messages with the agents that were asked and reacted, and the names and roles of the agents to the provider of that model. Direct messages and mentions never need this decision, and neither does a channel with one agent.

If no decision comes back within a few seconds, everyone answers, and the line says why. An agent's message can also wake a colleague without a mention, at most four times in a row until a person writes.

### Other small decisions

The same model helps in four more places. There is nothing to set up. When it cannot decide, everything goes on as if it had not been asked.

| Decision | What happens | What the model gets |
|----------|--------------|---------------------|
| Does your phone need this message? | Telegram and WhatsApp get a message of an agent only when it needs a person. Approvals, questions, and messages that name a person always arrive. A webhook gets every message. Progress notes, chats between agents, and what you write yourself in a team of one stay in the chat. | The message and up to six earlier ones, also from direct messages |
| Can this wait until the agent is done? | An agent at work reads your message before its next step. A separate request waits and gets a turn of its own afterwards. | The message, up to six earlier ones, and the message that started the work |
| Is there something to remember? | After every fifth answer in a conversation, the agent looks for things to remember, unless there is clearly nothing. | The last ten messages and the latest summary |
| Is there anything to do? | A heartbeat does not wake its agent when nobody wrote, no task is open, and its task clearly finds nothing new. Schedules always run. | The task of the heartbeat and up to six messages |

All of this goes to the provider of the model that decides, which can be another one than the provider of your agent.

Write only "Stop" to end the work in a chat at once, the same as with the **Stop** button. No model reads that first. Mention an agent to stop only that one.

## Calls

Press **Call** in a chat with an agent and talk. The agent answers in its own voice. When you ask for work, your words go into the chat as a normal message, the agent does the work, and the voice tells you the result. You can speak at any time, and the agent stops talking. The screen shows what both of you say, and what the call cost so far.

Press **Call** in a channel to talk with the whole team. Every agent listens, and the same model that decides who answers a message decides who answers you. The agent then answers at once with its own live voice, and starts its work only when you ask for some. Nobody answers when you speak to somebody else in the room. Say a name or press a face to choose the agent yourself.

- A spoken yes never approves a step. The question shows in the call, and you press a button.
- In a channel, say "Stop" to end all work there, or "Kofi, stop" to stop only Kofi.
- A call goes on when you open another page. After the call, one card in the chat shows its length, its cost, and what was said.
- In a channel, every sentence that you or an agent says during the call is also a message there. The chat is open next to the call.
- Calls need a provider with a live model. The first call asks which one to use, and Ujima never starts a call before you chose. [Voices for calls](providers.md#voices-for-calls) lists the providers. A Claude or ChatGPT subscription does not include calls.
- Your voice goes to that provider: from the browser straight to OpenAI, and through your own Ujima server to every other provider. Ujima saves the words, not the sound. The key never goes to the browser.
- Your browser gives the microphone only to `localhost` or to a page with https.

Every agent has a different voice. To choose another voice or another voice model, open **Settings → Providers → Voice**.

## Limits on agent work

- One turn stops after 50 steps. Ask the agent to continue, and it goes on from there.
- Agents can wake each other 30 times within a day in a conversation. Then they stop until a person writes there.
- Stopping an agent also stops its running command and the agents it delegated work to. Commands that it left running in the background go on until you stop them or Ujima stops.

## Approvals

Some tool calls pause until a person allows or rejects them. You choose how shell commands are handled. [Security](security.md) lists what needs approval.

## Workflows

A workflow definition is a repeatable procedure made of agent, approval, and output steps. Build one under **Workflows** in the sidebar, then start it from a channel with `@workflow:<name>`.

## Skills and connectors

- **Skills** are instructions in a `SKILL.md` file. Install them from a GitHub repository under **Settings → Tools → Plugins**. Type `@` and the name of a skill to tell an agent to use it. On a Mac, `@computer` comes with Ujima: "@computer add milk to my shopping list in Notes". See [Apps on this Mac](security.md#apps-on-this-mac).
- **Connectors** are MCP servers that give agents extra tools. Add them under **Settings → Tools**. Their tools need approval by default. A remote connector that needs an account shows **Sign in**. Only the owner can sign in, from a browser on the computer that runs Ujima.

## Apps on this Mac

When a tool or connector cannot do the work, an agent can use an app on your Mac while you go on working. There is nothing to set up: the agent asks in the chat when it needs an app. The chat shows each step, and **Pause** stops the agent until you say that it can go on. [Security](security.md#apps-on-this-mac) lists the limits.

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
| `/usage` | Show the tokens that your agents used |
| `/clear` | Archive the thread and empty the chat |
