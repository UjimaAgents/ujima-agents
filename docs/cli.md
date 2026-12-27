# CLI reference

Every `ujima` command, flag, and environment variable. [All docs](README.md)

`ujima help <command>` prints a short version in your terminal.

| Command | What it does |
|---------|--------------|
| `ujima --version` or `ujima -v` | Print the installed Ujima version |
| [`ujima start`](#ujima-start) | Start the API and web UI |
| `ujima stop` | Stop Ujima, whether it runs in the foreground or background |
| [`ujima init`](#ujima-init) | Set up an organization from the terminal |
| [`ujima reset-password`](#ujima-reset-password) | Set a new password for a member |
| [`ujima startup`](#ujima-startup) | Start Ujima when your computer starts |
| [`ujima update`](#ujima-update) | Check for and install updates |

## `ujima start`

Runs until you press Ctrl+C or run `ujima stop`. If Ujima is already running, it prints the address and exits.

| Flag | Effect |
|------|--------|
| `--no-open` | Do not open the browser |
| `--background`, `-b` | Run without keeping the terminal open |
| `--register-startup` | Also register Ujima to start with your computer |
| `--unregister-startup` | Remove that registration |
| `--no-update-check` | Do not check npm for a newer version |

## `ujima init`

Sets up an organization. `ujima start` must be running. In a terminal it asks for anything you leave out, and hides passwords and keys as you type.

| Flag | Value |
|------|-------|
| `--name`, `-n` | Organization name |
| `--owner`, `-o` | Owner display name |
| `--owner-email`, `-e` | Owner email |
| `--owner-password`, `-p` | Owner password, at least 8 characters. `-p -` reads it from standard input. |
| `--prompt-password` | Ask for the password with hidden input |
| `--workspace`, `-w` | Project folder. It must exist. |
| `--config`, `-c` | Path to a [team config](configuration.md) |
| `--provider` | A provider key as `name=key`. Repeat for more. |

Without a terminal, the name, owner, email, password, and project folder are required:

```bash
printf '%s' "$OWNER_PASSWORD" | ujima init -n "Acme" -o "Sam" -e "sam@example.com" -p - -w "$PWD"
```

Passwords and keys passed as flags stay in your shell history.

## `ujima reset-password`

```bash
ujima reset-password --email sam@example.com
```

Asks for the new password twice, or reads it from standard input. Run it on the computer that runs Ujima, while Ujima is running. It signs out the member's existing sessions.

## `ujima startup`

`ujima startup register`, `unregister`, or `status`. Uses launchd on macOS, a systemd user unit on Linux, and the Run registry key on Windows. On macOS, `register` also starts Ujima if it is not running.

## `ujima update`

Installs the latest version with npm. `--check-only` reports without installing. `--force` reinstalls the current version.

## Environment variables

| Variable | Default | Purpose |
|----------|---------|---------|
| `UJIMA_HOME` | `~/.ujima` | Data folder |
| `UJIMA_PORT` | `7511` | API port |
| `UJIMA_BIND_HOST` | `127.0.0.1` | API address. A non-loopback address needs TLS. |
| `UJIMA_TLS_CERT`, `UJIMA_TLS_KEY` | None | TLS certificate and key files for the API |
| `UJIMA_TOKEN` | Read from the data folder | API token |
| `UJIMA_TEAM_CONFIG` | None | Path to a team config |
| `UJIMA_LOG_LEVEL` | `info` | `debug`, `info`, `warn`, or `error` |
| `UJIMA_NO_OPEN` | None | Set to `1` to never open the browser |
| `WEB_PORT` | `3452` | Web UI port |
| `WEB_HOST` | `127.0.0.1` | Web UI address |

For example, `UJIMA_PORT=8080 WEB_PORT=3500 ujima start` uses custom ports.

## Files

Ujima keeps its data in `~/.ujima`, or in `UJIMA_HOME`:

| Path | Contents |
|------|----------|
| `token` | API token |
| `secrets/` | Provider keys |
| `logs/` | `api.log` and `web.log`, written in background mode |
| `archives/` | Channel messages older than 90 days |

While Ujima is running, the API reference is at <http://localhost:7511/docs>.
