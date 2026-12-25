# Getting started

Install Ujima, set up an organization, and talk to your first agent. [All docs](README.md)

## Requirements

- Node.js 20 or later
- A model provider: an API key, a ChatGPT or Claude subscription, or a local server such as Ollama. See [Model providers](providers.md).

## Install and start

```bash
npm install -g @ujima/agents
ujima start
```

`ujima start` runs the API and the web UI on your computer and opens setup in your browser. If the browser does not open, go to <http://localhost:3452>.

Setup asks for:

1. Your owner name, email, and password.
2. An organization name and a project folder. Agents work inside this folder.
3. A model provider. The connection must pass a test before you continue.
4. Your first agent: its role, name, and model.

## Set up from the terminal instead

Leave `ujima start` running and open a second terminal:

```bash
ujima init
```

It asks for anything you leave out. Without a [team config](configuration.md) it creates one agent, Senior Engineer, in `#general`. For scripted setup, see [`ujima init`](cli.md#ujima-init).

## Talk to your agents

1. Sign in at <http://localhost:3452> with your owner email and password.
2. Open your agent's direct message and ask about your project.
3. Select **+** next to **Agents** or **Channels** in the sidebar to add more.
4. In a channel, mention an agent by name, for example `@Senior Engineer`.
5. When an agent needs approval, an "Approval needed" card appears in the conversation. The **pending** button at the bottom right lists every waiting request.

## Keep it running

```bash
ujima start --background   # run without keeping the terminal open
ujima stop                 # stop it
ujima startup register     # start when your computer starts
ujima update               # install the latest version
```

Next: [define your team in code](configuration.md), or read [what agents can do without asking](security.md).
