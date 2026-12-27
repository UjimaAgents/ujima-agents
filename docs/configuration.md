# Team config

Define your organization in a file instead of the web UI. [All docs](README.md)

The team config is optional. Use it to keep roles, agents, and channels in version control.

## Example

Save this as `ujima.config.js` in your project folder:

```js
// ujima.config.js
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
      model: "claude-sonnet-4-6",
      workspaceScopes: ["apps/api"],
      channels: ["general", "engineering"],
    },
    {
      name: "code-reviewer",
      title: "Code Reviewer",
      instructions: "Review diffs. Report bugs before style.",
      provider: "anthropic",
      model: "claude-sonnet-4-6",
      workspaceScopes: ["."],
      channels: ["general", "engineering"],
    },
  ],
  agents: [
    { name: "Alex", roleName: "backend-engineer" },
    { name: "Quinn", roleName: "code-reviewer", personalityName: "skeptical" },
  ],
  organizationChart: { reportsTo: { Alex: "Quinn" } },
  channels: [
    { name: "general", kind: "general" },
    { name: "engineering", kind: "group", topic: "Reviews and test runs" },
  ],
  policies: { shellApprovalMode: "always_review" },
};
```

Then, from the same folder:

```bash
ujima start --no-open
ujima init              # in a second terminal, in the same folder
```

Choose the provider your roles use when `ujima init` asks. The menu takes one of Anthropic, OpenAI, Meta, DeepSeek, or Ollama. For another provider, or more than one, pass `--provider <name>=<key>` for each. That flag saves the key in your shell history.

`ujima init` stops with "Missing provider keys" if a provider your roles use has no key. Ollama and subscription logins do not need one.

## Fields

| Field | Required | Notes |
|-------|----------|-------|
| `name` | No | Organization name. On restart it replaces the name given to `ujima init`. |
| `workspace.root` | No | Project folder. Default `"."`, the folder you start from. |
| `providers.<name>.kind` | Yes | `anthropic`, `openai`, `google`, `meta`, `openrouter`, `vercel`, `requesty`, `kilo`, `poe`, `edenai`, `ollama`, `deepseek`, `xai`, `mistral`, `kimi`, `zhipu`, `openai-codex`, or `anthropic-claude-code`. |
| `providers.<name>.baseUrl` | No | Address of your own server. |
| `fallbackProvider` | No | `{ provider, model }` to use while an agent's own provider is down. See [Fallback model](providers.md#fallback-model). |
| `roles[].name`, `title`, `instructions` | Yes | At least one role is required. |
| `roles[].workspaceScopes` | Set it | Folders this role can read and write. Without it, the role cannot use file tools or the shell. Use `["."]` for the whole project. |
| `roles[].withheldTools` | No | Built-in tools this role does not get, such as `["shell"]`. See [Limit what an agent can reach](security.md#limit-what-an-agent-can-reach). |
| `roles[].provider`, `model` | No | `provider` must be a name from `providers`. |
| `roles[].channels` | No | Default `["general"]`. Each name must exist in `channels`. |
| `agents[].name`, `roleName` | Yes | Names must be unique. |
| `agents[].personalityName` | No | `direct` (default), `thoughtful`, `precise`, `warm`, `skeptical`, or `pragmatic`. |
| `organizationChart.reportsTo` | No | Maps an agent to its manager. |
| `channels[].name`, `kind` | Yes | `kind` is `general` for `#general` and `group` for other channels. |
| `policies.shellApprovalMode` | No | `always_review` (default), `auto_review`, or `allow_all`. See [Shell commands](security.md#shell-commands). |
| `policies.requireApprovalForWrites` | No | `true` asks before an agent changes a file. Default `false`. |
| `policies.decider` | No | `provider` and `model` that pick which agents answer a message. `provider` is an entry in `providers`. Ujima chooses a model when absent. See [Mentions and wakes](concepts.md#mentions-and-wakes). |
| `policies.voiceModel` | No | `provider` and `model` of the voice on a call. When absent, the first call asks for it. See [Calls](concepts.md#calls). |
| `policies.voices` | No | Maps the ID of an agent to the name of its voice. When absent, or when the voice model has no voice with that name, Ujima chooses one. |

API keys do not go in this file. Enter them with `ujima init` or in the web UI.

## How the file is loaded

- Ujima looks for `ujima.config.ts`, then `ujima.config.js`, in the folder where you run the command. To use another file, set `UJIMA_TEAM_CONFIG` or pass `ujima init --config <path>`.
- `export default` in a `.js` file needs Node.js 20.19+ or 22.7+, or `"type": "module"` in your `package.json`. On other versions use `module.exports = { ... }`.
- A `.ts` file needs Node.js 22.18 or later.
- A `.json` file works when you name it explicitly.

## What happens when you edit it

Ujima applies the file at startup and again each time you save it.

- The web UI cannot change the organization name, project folder, or organization chart while the file sets them.
- What you save in the web UI for a role or an agent wins over the file. `withheldTools` is different: each time the file is loaded, the tools it withholds are withheld again.
- Removing an agent retires it. Removing a channel archives it. Removing a provider deletes its stored key. Messages are kept.
- The file sets the members of the channels it defines. After a restart, those channels list only agents.
