# @ujima/framework

Validates and normalizes the [team config](../../docs/configuration.md), and holds the role and personality presets, the tool catalog, and the agent system prompt. Internal package, not published to npm.

| Export | Use |
|--------|-----|
| `AgentTeam(config)` | Validate a config and get a team handle |
| `loadAgentTeamFromFile(path)` | Load a `.ts`, `.js`, or `.json` config |
| `ROLE_PRESETS`, `PERSONALITY_PRESETS` | Built-in presets |
| `DEFAULT_TOOL_CATALOG` | Tools a role can name |
| `buildAgentSystemPrompt` | Build the system prompt for an agent |

Role presets are in `roles/<industry>/`, one Markdown file per role: title and description on top, then the prompt.

```bash
bun --cwd packages/ujima run build
```
