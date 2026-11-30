# OpenCode Copilot Plugin

An OpenCode plugin that delegates read-only reviews and focused coding tasks to the GitHub Copilot CLI. It follows the reference project's separation between slash-command entry points, job lifecycle controls, and an external coding agent, while using OpenCode's plugin tool API.

## Requirements

- OpenCode with local plugin and custom command support
- Node.js 20+
- GitHub Copilot CLI installed and authenticated (`copilot login`)

## Setup

Install dependencies and build the plugin:

```sh
npm install
npm run build
```

OpenCode discovers the plugin entry at `.opencode/plugins/copilot.ts` and the slash commands in `.opencode/commands/`. The plugin starts `copilot` from the current workspace. Set `COPILOT_CLI_PATH` if the executable is not named `copilot` or is not on `PATH`.

## Commands

| Command | Purpose |
| --- | --- |
| `/copilot-review [--base <ref>] [focus]` | Review workspace changes, or committed changes against `<ref>`; read-only |
| `/copilot-adversarial-review [--base <ref>] [focus]` | Challenge assumptions in workspace or branch changes; read-only |
| `/copilot-task <problem>` | Investigate a problem and attempt a focused fix |
| `/copilot-status [job-id]` | List recent jobs or inspect one job |
| `/copilot-result <job-id>` | Read current output or the completed result |
| `/copilot-cancel <job-id>` | Cancel a queued or running job |

Reviews and tasks run asynchronously. Each start command returns a job ID. Job records and output are stored outside the repository in `~/.opencode/copilot-plugin/`, partitioned by workspace.

## Permissions

Review jobs only allow Copilot's built-in file-read tool and a small set of read-only Git commands. Task jobs additionally allow file writes and common test commands. Both modes disable built-in MCP servers and do not grant unrestricted filesystem, URL, or tool access. Task jobs deny common destructive/remote Git operations, including commit, push, reset, clean, restore, and checkout.

The task runner does not bypass Copilot CLI's sandbox or organization policies. It inherits the current user's CLI authentication and environment. Review and task instructions also ask Copilot to preserve unrelated changes; as with any coding agent, inspect its final changes before keeping them.

## Development

```sh
npm test
```

The `advisor` capability is intentionally not implemented yet; the plugin exposes separate tools so a future conversational advisor can be added without changing existing slash-command contracts.
