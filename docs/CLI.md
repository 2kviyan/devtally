# CLI reference

Run `devtally <command> --help` for a summary of any command. Commands exit with code 0 on success and 1 on error; errors go to stderr. Commands with `--json` print one JSON document to stdout, with durations in seconds.

## `devtally` or `devtally wrapped`

Shows your year in code and opens a page with shareable cards, one page for each agent you used. It reads Claude Code logs (`~/.claude`), Codex logs (`~/.codex`) and git history.

| Option | |
| --- | --- |
| `-y, --year <year>` | Year to show (default: this year, or last year in January) |
| `-a, --agent <agent>` | `claude`, `codex` or `all`. Default: the agent running the command, or `all` in your own terminal |
| `-o, --output <file>` | Where to write the page (default: `~/.devtally/wrapped-<agent>-<year>.html`). With several pages, the agent is added to the name |
| `--no-open` | Do not open the browser |
| `--json` | Print `{ year, wrapped: [...] }`, with one entry per agent, and do not write a page |

The browser opens only from an interactive terminal.

The cards play by themselves. Tap the right or left side, swipe, or use the arrow keys to move; press and hold, or press Space, to pause. Sound is off until you turn it on. With reduced motion set in your system, nothing moves or plays by itself.

## `devtally init [path]`

Registers a project and shows its languages by file size. Without a path, it uses the root of the current git repository, or the current directory outside git.

| Option | |
| --- | --- |
| `-n, --name <name>` | Project name (default: directory name). Run `init` again to rename. |
| `--json` | Print JSON |

## `devtally start [path]`

Starts a session for the project containing the path, registering it if needed. If one is already running, it is left as it is.

| Option | |
| --- | --- |
| `-m, --note <note>` | Note to store with the session |
| `--no-watch` | No background process; the whole session counts as active time |
| `-q, --quiet` | Print nothing on success |
| `--json` | Print JSON |

The watcher is a separate process that keeps running when you close the terminal. It exits on `devtally stop`, or after two hours without file changes. If the computer restarts, the session ends at the watcher's last report the next time you run `start` or `stop`.

## `devtally stop [path]`

Stops the session of the project containing the path. Outside any project, it stops the only running session, if there is exactly one.

| Option | |
| --- | --- |
| `-a, --all` | Stop every running session |
| `-q, --quiet` | Print nothing on success |
| `--json` | Print JSON |

## `devtally status`

Shows running sessions and whether their watchers are alive. Option: `--json`.

## `devtally stats`

Shows active time, sessions, commits, languages and projects, with charts by day and hour. The default period is this week.

| Option | |
| --- | --- |
| `-p, --period <period>` | `today`, `yesterday`, `week`, `last-week`, `month`, `year` or `all`. Weeks start on Monday. |
| `-d, --days <n>` | Last N days, including today |
| `--from <date>`, `--to <date>` | Explicit dates, `YYYY-MM-DD`, both inclusive |
| `--project <project>` | One project, by name, id or path |
| `--all-authors` | Count everyone's commits |
| `--heatmap` | Calendar heatmap; the default period becomes 84 days |
| `--json` | Print JSON |

Explicit dates take precedence over `--days`, which takes precedence over `--period`.

```sh
devtally stats --days 30 --project my-app
devtally stats --heatmap --period year
```

## `devtally report [daily|weekly]`

Creates a report (default: weekly) with a comparison to the previous day or week. An unfinished day or week is compared with the same part of the previous one.

| Option | |
| --- | --- |
| `--date <date>` | Any day inside the period (default: today) |
| `--project <project>` | One project |
| `--all-authors` | Count everyone's commits |
| `-f, --format <format>` | `text`, `markdown` or `json` |
| `-o, --output <file>` | Write to a file |

```sh
devtally report weekly --format markdown --output week.md
devtally report daily --date 2026-03-11
```

## `devtally projects`

Lists projects with all-time totals. Option: `--json`.

`devtally projects remove <project> --yes` permanently deletes a project's recorded history. Your files are not touched.

## `devtally export`

Exports session data, or a period chosen with the same range options as `stats`.

| Option | |
| --- | --- |
| `-f, --format <format>` | `json` (default) or `csv` |
| `-t, --type <type>` | CSV table: `sessions` (default), `activity`, `daily`, `languages` or `projects` |
| `-o, --output <file>` | Write to a file |

JSON contains every table. Token counts are not included; use `devtally --json` for those. CSV follows RFC 4180, with a header row.

```sh
devtally export -o devtally.json
devtally export -f csv -t daily --period year -o days.csv
```

## `devtally mcp`

Runs the MCP server on stdin and stdout. Your agent starts this for you; see the [MCP guide](MCP.md).

| Option | |
| --- | --- |
| `--read-only` | Leave out `start_session` and `stop_session` |
| `--print-config <agent>` | Print setup for `claude`, `codex` or generic `json`, then exit |

## How time is measured

While a session runs, a small background process compares file timestamps and sizes every 10 seconds. The session start, each file change and the session end are signals of activity. The time between two signals counts as **active** if it is 15 minutes or less; longer gaps are treated as breaks.

- Forgetting `devtally stop` does not inflate your numbers. A session ends itself after two hours without changes.
- Reading or thinking for a long time without saving a file is not counted. Use `devtally start --no-watch` to count a whole session.
- Changes made by tools count too: an AI agent editing files, a formatter, or `git checkout`.
- Overlapping sessions in different projects count once in the overall total.
- Files ignored by `.gitignore` are skipped. Outside git, common dependency and build folders are skipped.
- Commits are non-merge commits on local branches by your configured `user.email`, read from git when needed and not stored.

## Settings

Settings are optional. Create `~/.devtally/config.json`:

```json
{
  "idleMinutes": 15,
  "scanIntervalSeconds": 10,
  "autoStopMinutes": 120
}
```

## Environment variables

| Variable | |
| --- | --- |
| `DEVTALLY_HOME` | Data directory (default: `~/.devtally`) |
| `CLAUDE_CONFIG_DIR` | Claude Code directory (default: `~/.claude`) |
| `CODEX_HOME` | Codex directory (default: `~/.codex`) |
| `NO_COLOR` | Disable colors |
| `FORCE_COLOR` | Force colors when output is not a terminal |
