# MCP integration

`devtally mcp` is a [Model Context Protocol](https://modelcontextprotocol.io) server on stdin and stdout. Your agent starts it when needed. It reads the same local database as the CLI.

## Setup

Installing the command first (`npm install -g --allow-git=all github:2kviyan/devtally`) is recommended: the server starts faster and works offline. To use `npx` instead, replace `devtally mcp` with `npx -y --allow-git=all github:2kviyan/devtally mcp`.

### Claude Code

```sh
claude mcp add --scope user devtally -- devtally mcp
```

Use `--scope project` to write the server to the repository's `.mcp.json` instead, or copy [the example](../examples/claude-code/.mcp.json). Check the connection with `/mcp`.

#### Automatic session tracking

Hooks can start and stop sessions together with Claude Code. Merge [this example](../examples/claude-code/settings.json) into `~/.claude/settings.json` for all projects, or `.claude/settings.json` for one:

```json
{
  "hooks": {
    "SessionStart": [
      { "hooks": [{ "type": "command", "command": "devtally start --quiet --source claude-code", "timeout": 30 }] }
    ],
    "SessionEnd": [
      { "hooks": [{ "type": "command", "command": "devtally stop --quiet", "timeout": 30 }] }
    ]
  }
}
```

- This needs the global install.
- Each start also saves new token counts for your Wrapped, before Claude Code deletes old logs.
- In the user settings file, it registers every directory you open Claude Code in, except your home directory.
- A project has one session at a time. If two Claude Code windows share a project, closing one stops the session for both.
- Claude Code gives `SessionEnd` hooks little time. If `stop` is cut off, the session ends itself later, and idle time is not counted.

### Codex

```sh
codex mcp add devtally -- devtally mcp
```

Or edit `~/.codex/config.toml` ([example](../examples/codex/config.toml)):

```toml
[mcp_servers.devtally]
command = "npx"
args = ["-y", "--allow-git=all", "github:2kviyan/devtally", "mcp"]
startup_timeout_sec = 60
```

The longer timeout matters with `npx`, because the first start downloads the package.

### Other clients

Most clients accept this format, also printed by `devtally mcp --print-config json`:

```json
{
  "mcpServers": {
    "devtally": { "command": "npx", "args": ["-y", "--allow-git=all", "github:2kviyan/devtally", "mcp"] }
  }
}
```

## Tools

Every tool returns one JSON object, as `structuredContent` and as text. Durations are in seconds, timestamps are ISO 8601 in UTC, and dates are local. Errors, such as an unknown project, set `isError` and explain the problem.

Shared parameters, all optional:

| Parameter | |
| --- | --- |
| `project` | Name, id or absolute path. Default: all projects. |
| `period` | `today`, `yesterday`, `week`, `last-week`, `month`, `year` or `all` |
| `days` | Last N days, including today. Overrides `period`. |
| `from`, `to` | `YYYY-MM-DD`, inclusive. Override `period` and `days`. |
| `all_authors` | Count everyone's commits, not only yours |

| Tool | Parameters | Default period |
| --- | --- | --- |
| `get_wrapped` | `year`; `agent`: `claude`, `codex` or `all` (default: the agent asking) | this year |
| `get_coding_stats` | shared | `week` |
| `get_project_stats` | shared; `project` defaults to the current directory | `week` |
| `get_language_breakdown` | shared | `month` |
| `get_weekly_report` | `weeks_ago`, `project`, `all_authors` | current week |
| `get_session_history` | shared except `all_authors`; `limit` (default 20, at most 500) | `all` |
| `get_productivity_trends` | `days` (2 to 365), `project`, `all_authors` | 30 days |
| `get_tracking_status` | none | |
| `start_session` | `path`, `note` | |
| `stop_session` | `path` | |

`get_wrapped` answers "What's my AI wrapped?" with the year's token, model, streak, commit and language totals. Codex gets your Codex Wrapped and Claude gets your Claude Wrapped, as entries in `wrapped`; they are never added together. For each, it also writes the page of shareable cards and returns it as `link`, a `file://` address that opens on your own computer.

`start_session` and `stop_session` change data. Run `devtally mcp --read-only` to leave them out; `get_wrapped` then writes no page.

### Sample: `get_language_breakdown`

```json
{
  "period": { "label": "this month", "from": "2026-12-01", "to": "2026-12-29" },
  "project": null,
  "languages": [
    {
      "language": "Python",
      "active_seconds": 5400,
      "percent": 75,
      "files_changed": 6,
      "lines_added": 210,
      "lines_deleted": 34
    }
  ]
}
```

### Sample: `get_session_history`

```json
{
  "count": 1,
  "sessions": [
    {
      "id": 12,
      "project": "my-app",
      "status": "ended",
      "started_at": "2026-12-29T09:00:00.000Z",
      "ended_at": "2026-12-29T10:30:00.000Z",
      "duration_seconds": 5400,
      "active_seconds": 4320,
      "files_changed": 9,
      "languages": ["TypeScript", "CSS"],
      "branch": "main",
      "source": "claude-code",
      "mode": "watch",
      "note": null,
      "end_reason": "stopped"
    }
  ]
}
```

## Try it without an agent

From a clone of this repository, after `npm install`:

```sh
node examples/mcp-client.mjs
node examples/mcp-client.mjs get_coding_stats '{"period": "month"}'
```

## Privacy

The server makes no network requests, but whatever a tool returns becomes part of your conversation with the agent and is sent to its model provider. That can include project names and paths, notes, branch names and commit titles. It never includes file contents.
