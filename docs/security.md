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
| Asking another agent to do it | `agent.delegate`, `agent.manage` |

An agent can still mention a colleague whose role has the tool. The `tools` list on a role only adds tools.

## Where secrets are stored

- Provider keys, connector secrets, and connector sign-ins are plain-text files in `~/.ujima/secrets`, readable only by your user. They are not encrypted.
- Signing out of a connector deletes its tokens here. It does not cancel them at the provider.
- Shell commands and connectors do not receive the secrets in Ujima's own environment. A connector gets only the secrets you add to it.
- Agents on a ChatGPT subscription share the Codex login of your computer. In the web UI, only the owner can replace it.
- The browser sends a key to the local API once and does not store it.
- Owner sign-in uses a session cookie that page scripts cannot read. The API token stays on the server.

## Open the web UI to other computers

`WEB_HOST=0.0.0.0 ujima start` makes the web UI reachable from your network over plain HTTP. Anyone who can sign in can direct agents that act as your user. Put it behind a VPN or a proxy with TLS, and set `UJIMA_WEB_SECURE_COOKIES=1` when you use HTTPS.

Finish setup first. Until an owner account exists, whoever opens the page can create it. Setup works only through `localhost` or an IP address, not through a host name.

## Report a vulnerability

Follow the [security policy](../SECURITY.md). Do not open a public issue.
