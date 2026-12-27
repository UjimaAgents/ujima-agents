# Troubleshooting

Common problems and how to fix them. [All docs](README.md)

| Problem | Fix |
|---------|-----|
| `ujima init` says no token was found | Run `ujima start` first and leave it running. |
| "Missing provider keys" from `ujima init` | Your team config uses a provider that has no key. Choose that provider when asked, or pass `--provider <name>=<key>`. |
| A port is already in use | Run `ujima stop`, or choose another port: `UJIMA_PORT=8080 ujima start` or `WEB_PORT=3500 ujima start`. `lsof -i :7511` shows what is using it. |
| The browser does not open | Go to <http://localhost:3452>. |
| "non-loopback bind requires TLS" | `UJIMA_BIND_HOST` is not a loopback address. Unset it, or set `UJIMA_TLS_CERT` and `UJIMA_TLS_KEY`. |
| An agent does not reply in a channel | Check that it is listed under the channel's **Members** tab and is not muted. |
| An agent reports a provider error | Update the key or address under **Settings → Providers**, then select **Retry** on the failed message. |
| An Ollama agent does not reply | Check that `ollama serve` is running, and that the agent's model is one you pulled. |
| "OpenAI Codex rejected your sign-in" | Edit the provider under **Settings → Providers**, choose **Use another account** or **Sign in with ChatGPT**, and select **Retry** on the failed message. |
| "Claude Code is not installed on this computer" | Install [Claude Code](https://code.claude.com/docs), run `claude auth login`, and retry. |
| "This Claude Code is too old for Ujima" | Run `claude update`, and retry. |
| Agents stopped replying to each other | They reached the [limit](concepts.md#limits-on-agent-work) of 30 turns within a day. Write a message in the conversation. |
| Agents ask before every file change | Turn off **Require approval for writes** under **Settings → Policies**. |
| A connector says it needs sign-in | The owner selects **Sign in** under **Settings → Tools**, at <http://localhost:3452>. |
| Ujima does not start with a Linux computer | Run `ujima startup register` again. Version 0.0.72 and earlier wrote a service file that systemd stops at once. |
| An agent cannot read or write files | Set `workspaceScopes` on its role, for example `["."]`. |
| `ujima init` ignored your team config | Run it in the folder that holds the file, or check the `--config` path. A missing file is skipped without an error. |
| You forgot the owner password | Run `ujima reset-password --email <email>` on the computer that runs Ujima. |

## Logs

In background mode, logs are in `~/.ujima/logs/api.log` and `web.log`. For more detail, start with `UJIMA_LOG_LEVEL=debug ujima start`.

## Get help

Ask in the [WhatsApp community](https://chat.whatsapp.com/Kr6MkvNsiY027UpqsiSSSq), or [open an issue](https://github.com/UjimaAgents/ujima-agents/issues) with your Ujima version, your Node.js version, and the log output.
