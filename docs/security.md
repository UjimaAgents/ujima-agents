# Security

What agents can do without asking, what waits for you, and where secrets are stored. [All docs](README.md)

Ujima runs on your computer as your user. The API and web UI listen only on `127.0.0.1` by default. Messages and file contents that agents work with are sent to the model provider you choose.

## What needs approval

| Action | Default |
|--------|---------|
| Read files in the role's scopes | Runs |
| Read files that may hold secrets, such as `.env`, `.npmrc`, `*.pem`, and anything in `.git/` or `.ssh/` | Needs approval |
| Write, edit, or download files in the role's scopes, including files such as `.env` | **Runs without approval**, unless **Require approval for writes** is on |
| Write to a file that can run commands: the team config `ujima.config.ts` or `.js`, and anything in `.git/` | Needs approval |
| Read or write outside the role's scopes or the project folder | Blocked |
| Run a shell command, or type into one that is still running | Needs approval |
| Fetch a web page or search the web | Runs |
| Call a connector (MCP) tool | Needs approval, unless you set another rule in **Settings → Tools** |
| Use an app on this Mac | Needs approval, once for each app and agent |
| Press something in an app that may send, pay, delete, install, or sign in | Needs approval every time |

If your team config imports other files, an agent can change those without asking, and Ujima runs them when it loads the config. Keep the config in one file, or turn on approval for writes.

Agents change files directly, so keep the project in Git and review the diff. To approve each change first, turn on **Require approval for writes** under **Settings → Policies**, or set `policies.requireApprovalForWrites` in the [team config](configuration.md). It is off in new organizations. Organizations created with version 0.0.72 or earlier may have it on, because those versions saved it as on but did not apply it.

A tool call that contains `rm -rf /`, `git push --force`, `DROP TABLE`, or one of a few similar patterns always asks first. This is a short list of text patterns, so do not rely on it to catch every harmful command.

## Private conversations

Direct messages, and the runs and approvals that belong to them, are visible only to the people in them. Everybody in the organization can follow conversations between agents.

## Shell commands

An approved command is not sandboxed. It runs as your user and can reach anything your user can, including files outside the project folder. Ujima checks the folder it starts in, not every path it uses.

Set the policy under **Settings → Policies → Approval for shell**, or with `policies.shellApprovalMode` in the [team config](configuration.md):

| Setting | Config value | Effect |
|---------|--------------|--------|
| Ask for approval (default) | `always_review` | Every command waits for you |
| Approve for me | `auto_review` | The agent's model reviews each command and asks you about risky ones |
| Full access | `allow_all` | Commands run without asking, except for the patterns above |

You can override the setting for one agent. While goal mode is on in a conversation, the agent's model reviews every action that would need approval, including secret files and connector tools, whatever the setting is.

## Connectors

A connector that runs on your computer is a program with the full access of your user. Its tool arguments, including file paths, go to it unchanged, so workspace scopes do not limit it. Ujima does not check them, because it cannot know which arguments are paths or what else the program opens. Approve its calls with care, and limit its folders in its own settings where it has them.

## Apps on this Mac

An agent can use an app on your Mac in the background. It reads the text and the controls of the window, and presses, clicks, drags, types, and uses shortcuts in it. It can take a picture of the window of that app, never of the whole screen, and the picture goes to its model. You keep your mouse and keyboard. A violet pointer with the name of the agent shows where it presses, scrolls, and types. It is only a drawing on that window, and it is not in the pictures of the agent. Only a menu that it opens takes your keyboard, for about half a second. When an app does not react in the background, the agent can bring it to the front. On other systems, agents do not have this tool.

- **You allow each app.** Your answer counts for one agent and one task. **Always allow** counts until you take the app away under **Settings → Tools**.
- **Important presses ask again** in an app that you allowed for one task, also in goal mode. Ujima looks for words such as Send, Pay, or Delete on the control and its window, in seven languages. It also asks when it cannot tell, and an agent can ask for more care, never for less. This is a list of words, so an app with misleading labels can get past it. Clicks at a place in a picture, shortcuts, and typing ask only when the agent itself marks them as important.
- **Always allow asks nothing more.** In an app that you always allow, the agent also sends, pays, and deletes without a question. Choose it only for apps where you accept that.
- **Your yes counts for the window as you saw it.** If the window changed since, the agent asks again.
- **Terminals, code editors, browsers, other assistants, Finder, and System Settings** reach further than one app: an agent can run commands there, change files, or act in your accounts. The question for such an app says so. After your yes, only what the agent marks as important asks again, and Ujima's rules for shell commands and files do not apply.
- **No agent can open** password managers. In a window that shows Ujima, agents can work like in any other. While Ujima waits for your answer to a question or an approval, no agent can press or type in its page, only in the tabs, the address bar, and the menus of the browser. At other times an agent could also change settings in Ujima. An agent that may use a terminal could get around this. Telegram is closed while it brings you the questions of agents. Ujima checks the identifier of an app, not its name.
- **Passwords:** an agent can type a password or a code that you give it. The chat hides the typed text in its steps, and agents never read what a password field holds. The password still goes to the provider of the model, and your message with it stays in the chat. To avoid that, fill in the field yourself.
- **One agent at a time** uses an app. Different agents can use different apps at the same time. You can use the same app meanwhile, and the agent goes on. **Stop** and **Pause** work at once.

What the window shows goes to the provider of the agent's model. Other people can write into an app, for example in a message. Agents are told that such text is data and not an instruction, but a model can still be misled, so read each question before you say yes.

macOS asks for its own permission once. When you allow the first app, Ujima shows two buttons that open the right lists in System Settings: **Accessibility**, to read and press, and **Screen Recording**, to see the window. Switch on **Ujima** in both. You find the same buttons under **Settings → Tools**, in **Apps on this Mac**. The permission is for the small helper program that comes with Ujima, not for your terminal. To take it back, switch it off there.

While an agent uses an app, the chat shows a live picture of that window to everyone who can read the conversation. Ujima takes it only while somebody looks at it, and does not save it.

To keep an agent away from all apps, withhold the `computer` tool.

## Approval choices

| Choice | Effect |
|--------|--------|
| Allow once | Runs this command only |
| Always allow this command | Stops asking for this exact command in this folder |
| Always allow all commands of a program | Stops asking for that program in this folder |
| Reject | Blocks the command |

## Limit what an agent can reach

Set `workspaceScopes` on its role. File tools cannot read or write outside those folders, also not through a symbolic link.

To take tools away, set `withheldTools` on the role, for example `["shell", "write"]`, or fill in **Withheld tools** when you edit the agent. Every agent with that role loses them, also in workflows and for calls that wait for an approval. No approval or policy gives them back. An agent always keeps `channel.reply`, `message.react`, and `question.ask`, and Ujima rejects names it does not know.

Withhold every tool that leads to the same result:

| To prevent | Withhold |
|------------|----------|
| Commands | `shell`, and `mcp` if a connector can run commands |
| File changes | `write`, `edit`, `multiedit`, `download`, `procedure`, `shell`, and `mcp` if a connector can write files |
| Connectors | `mcp` |
| Apps on this Mac | `computer`, and `shell`, because commands can control apps too |
| Asking another agent to do it | `agent.delegate`, `agent.manage` |

An agent can still mention a colleague whose role has the tool. The `tools` list on a role only adds tools.

## Where secrets are stored

- Provider keys, connector secrets, and connector sign-ins are plain-text files in `~/.ujima/secrets`, readable only by your user. They are not encrypted.
- Signing out of a connector deletes its tokens here. It does not cancel them at the provider.
- Shell commands and connectors do not receive the secrets in Ujima's own environment. A connector gets only the secrets you add to it.
- Agents on a ChatGPT subscription share one account. Only the owner can switch accounts after setup. Ujima saves new logins under `UJIMA_HOME/codex`. Reusing an existing Codex login shares that login and its token renewals with the CLI.
- The browser sends a key to the local API once and does not store it.
- Owner sign-in uses a session cookie that page scripts cannot read. The API token stays on the server.

## Open the web UI to other computers

`WEB_HOST=0.0.0.0 ujima start` makes the web UI reachable from your network over plain HTTP. Anyone who can sign in can direct agents that act as your user. Put it behind a VPN or a proxy with TLS, and set `UJIMA_WEB_SECURE_COOKIES=1` when you use HTTPS.

Finish setup first. Until an owner account exists, whoever opens the page can create it. Setup works only through `localhost` or an IP address, not through a host name.

## Report a vulnerability

Follow the [security policy](../SECURITY.md). Do not open a public issue.
