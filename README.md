<p align="center">
  <img src="https://raw.githubusercontent.com/2kviyan/devtally/main/assets/logo.svg" width="128" alt="DevTally logo">
</p>

# DevTally

DevTally is a local-first coding activity tracker for the terminal and AI coding agents. It records coding sessions, works out active time per project and language, reads your git history, and makes all of it available through a CLI and an MCP server.

- **Local only.** Everything is in one SQLite file on your computer. No account, no network requests, no telemetry.
- **No source code, no keystrokes.** DevTally records file names and timestamps. It never opens your files.
- **Agent-ready.** Claude Code, Codex and other MCP clients get structured JSON.
- **No native build.** It uses the SQLite built into Node.js.

## Install

Requires [Node.js](https://nodejs.org) 22.13 or later. Git is optional but recommended.

```sh
# Install the "devtally" command (recommended)
npm install -g devtally

# Or run it without installing
npx devtally --help

# Or run it straight from GitHub (npm 12 blocks git packages unless you allow them)
npx --allow-git=all github:2kviyan/devtally --help
```

If you use `npx`, replace `devtally` with `npx devtally` in the commands below.

## Quick start

```sh
cd my-project
devtally init      # register the project
devtally start     # start a session
# ...write code...
devtally status    # see what is being recorded
devtally stop      # end the session
devtally stats     # this week's statistics
```

Commits already in your git history count from the start, so `devtally stats` is useful even before your first session.

## Commands

| Command | What it does |
| --- | --- |
| `devtally init [path]` | Register a project and show its languages |
| `devtally start [path]` | Start a session and its background file watcher |
| `devtally stop [path]` | Stop the session (`--all` for every session) |
| `devtally status` | Show running sessions |
| `devtally stats` | Statistics and charts (`--heatmap` for a calendar) |
| `devtally report [daily\|weekly]` | Report compared with the previous day or week |
| `devtally projects` | List projects; `projects remove` deletes one |
| `devtally export` | Export as JSON or CSV |
| `devtally mcp` | Run the MCP server |

All options are in the [CLI reference](docs/CLI.md).

## Use with Claude Code

```sh
npm install -g devtally
claude mcp add --scope user devtally -- devtally mcp
```

Without a global install:

```sh
claude mcp add --scope user devtally -- npx -y devtally mcp
```

Run `/mcp` in Claude Code to check the connection, then ask something like "How much did I code this week, and in which languages?"

**Automatic tracking.** To record a session whenever Claude Code runs, merge [examples/claude-code/settings.json](examples/claude-code/settings.json) into `~/.claude/settings.json`. It needs the global install.

**Share with a team.** Copy [examples/claude-code/.mcp.json](examples/claude-code/.mcp.json) to the root of your repository.

## Use with Codex

```sh
npm install -g devtally
codex mcp add devtally -- devtally mcp
```

Or add this to `~/.codex/config.toml`:

```toml
[mcp_servers.devtally]
command = "npx"
args = ["-y", "devtally", "mcp"]
startup_timeout_sec = 60
```

Other MCP clients can use the command `npx` with the arguments `-y devtally mcp`. See the [MCP guide](docs/MCP.md) for every tool, its parameters and sample output.

## Install from a GitHub link

This works without the npm package. You can also give your agent the repository link and ask it to follow this section.

```sh
# Claude Code
claude mcp add --scope user devtally -- npx -y --allow-git=all github:2kviyan/devtally mcp

# Codex
codex mcp add devtally -- npx -y --allow-git=all github:2kviyan/devtally mcp
```

The first start downloads the package and can take a minute. If the agent reports a timeout, run `npx -y --allow-git=all github:2kviyan/devtally --version` once in a terminal, then reconnect. For Codex, also set `startup_timeout_sec = 60` under `[mcp_servers.devtally]` in `~/.codex/config.toml`. Restart the agent after adding the server.

## MCP tools

| Tool | Returns |
| --- | --- |
| `get_coding_stats` | Time, sessions, commits, languages and projects for a period |
| `get_project_stats` | The same for one project |
| `get_language_breakdown` | Time, files and lines per language |
| `get_weekly_report` | A calendar week compared with the one before |
| `get_session_history` | Recorded sessions, newest first |
| `get_productivity_trends` | Daily series, streaks, busiest hours and weekdays |
| `get_tracking_status` | Sessions running now |
| `start_session`, `stop_session` | Control tracking (left out with `devtally mcp --read-only`) |

## How time is measured

While a session runs, a small background process compares file timestamps and sizes every 10 seconds. The session start, each file change and the session end are signals of activity. The time between two signals counts as **active** if it is 15 minutes or less; longer gaps are treated as breaks.

What this means in practice:

- Forgetting `devtally stop` does not inflate your numbers. A session ends itself after two hours without changes.
- Long stretches of reading or thinking without saving a file are not counted. Use `devtally start --no-watch` to count a whole session.
- Changes made by tools count too: an AI agent editing files, a formatter, or `git checkout`.
- Overlapping sessions in different projects count once in the overall total.
- Commits are non-merge commits on local branches by your configured `user.email`. Use `--all-authors` to include everyone.

Active time shows when files changed. It does not measure how productive or valuable the work was.

## Privacy

| Stored in `~/.devtally/devtally.db` | Never collected |
| --- | --- |
| Project names and paths | File contents or diffs |
| Session times, branch, notes, and what started them | Keystrokes, clipboard or screen |
| Relative path, language, time and type of each file change | Anything outside registered projects |

- Files ignored by `.gitignore` are skipped. Outside git, common dependency and build folders are skipped.
- Commit titles and line counts are read from git when you ask for them and are not stored.
- DevTally makes no network requests. `npx` contacts the npm registry to fetch the package. When an AI agent calls a tool, the result, including project names, file counts and commit titles, goes to that agent's model provider.
- `devtally projects remove <project>` deletes a project's history. Deleting `~/.devtally` deletes everything.

## Settings

Settings are optional. Create `~/.devtally/config.json`:

```json
{
  "idleMinutes": 15,
  "scanIntervalSeconds": 10,
  "autoStopMinutes": 120
}
```

Set the `DEVTALLY_HOME` environment variable to keep the data somewhere else.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) for development and release instructions.

## License

[MIT](LICENSE)
