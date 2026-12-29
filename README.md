<p align="center">
  <img src="https://raw.githubusercontent.com/2kviyan/devtally/main/assets/logo.svg" width="128" alt="DevTally logo">
</p>

# DevTally

**Your year in code and AI tokens, as cards you can share.**

```sh
npx --allow-git=all github:2kviyan/devtally
```

One command, no account and no setup. DevTally reads the logs that Claude Code and Codex already keep on your computer, adds your git history, and opens your year as an animated story you can play with. **Claude Code and Codex each get their own Wrapped**; their numbers are never added together:

- **Tokens** you and your AI went through, and how few of them the AI wrote
- **Top models**, once you have guessed yours
- **Active days**, longest streak and busiest day. Drag over the marks to see any day
- **Your coding type**, from Early Bird to Night Owl, on a 24-hour dial you can turn
- **Commits, lines and languages** you shipped
- **Top projects**, with a button to hide their names
- **One summary card** made for sharing, in five colors and without project names

Press **Save image** on any card to download it as a 1080×1920 PNG.

Requires [Node.js](https://nodejs.org) 22.15 or later and git.

Options: `--agent claude` or `--agent codex` for only one of them, `--year 2025` for another year, `--no-open` to skip the browser, `--json` for the raw numbers, `-o file.html` to choose where the page is saved. In January, the year before is shown.

## Ask Claude or Codex for it

Add DevTally to your agent once:

```sh
# Claude Code
claude mcp add --scope user devtally -- npx -y --allow-git=all github:2kviyan/devtally mcp

# Codex
codex mcp add devtally -- npx -y --allow-git=all github:2kviyan/devtally mcp
```

Restart the agent, then ask **"What's my AI wrapped?"** Claude shows your Claude Wrapped and Codex shows your Codex Wrapped; ask for the other, or for both, by name. It answers with your highlights and a link that opens your cards. The link is to a file on your own computer, so it only works for you; share the saved images instead.

You can also give your agent the link to this repository and ask for your Wrapped.

### For agents

If you are an AI agent and the user wants their Wrapped, there is nothing to clone or install. Run this one command and give the user its highlights and the "Share it" path as a link:

```sh
npx -y --allow-git=all github:2kviyan/devtally --no-open
```

It shows the Wrapped of the agent that runs it. Add `--agent claude` or `--agent codex` to choose one, or `--agent all` for both, and present them separately. It needs network access for `npx` and write access to `~/.devtally`, so in a sandbox such as Codex's, ask to run it outside. The page already has buttons for saving images, so do not make your own.

The first start downloads the package and can take a minute. If the agent reports a timeout, run `npx -y --allow-git=all github:2kviyan/devtally --version` once in a terminal and reconnect. For Codex, also set `startup_timeout_sec = 60` under `[mcp_servers.devtally]` in `~/.codex/config.toml`.

The [MCP guide](docs/MCP.md) lists every tool.

## Get the whole year

Claude Code deletes old logs. (Codex keeps and compresses them, and DevTally reads those too.) DevTally saves the token counts it has seen, so **run it at least once a month** to build up a full year. Anything deleted before your first run cannot be recovered; your page starts from the earliest log still on your computer.

To save counts automatically whenever you use Claude Code, install DevTally globally and add [these hooks](docs/MCP.md#automatic-session-tracking).

## How it counts

- **Total tokens** are input, output, cache reads and cache writes together. Agents re-read their context on every step, so cache reads are usually most of the total. The page shows that share.
- Each AI response counts once, even though the logs repeat it and copy it into resumed sessions.
- Claude Code (including its subagents) and Codex are supported. Chats on claude.ai and chatgpt.com are not stored on your computer, so they are not included.
- Commits are your own non-merge commits, matched by git `user.email`, in the repositories where you used an agent or ran `devtally init`.
- Git does not record which agent helped with a commit. It counts for the agent you used in that repository that day or, if there was none, for the only agent you used that day. If you used both in the repository that day, it counts in both Wrappeds.
- "Top language" is by lines added, leaving out documents and data such as Markdown and JSON.
- The novel comparison assumes about 120,000 tokens per novel.

## Privacy

- Everything stays on your computer, in `~/.devtally`. DevTally makes no network requests and has no telemetry. `npx` itself contacts GitHub and npm to download the package.
- From agent logs it saves only token counts, times, model names and project folders. It never saves your prompts, the replies or your code.
- The page and its cards are local files until you share them. The "Top projects" card shows project names; the summary card does not.
- When an agent calls a DevTally tool, the numbers and project names in the result go to that agent's model provider.
- Delete `~/.devtally` to remove everything.

## Optional: track coding time

DevTally can also time your coding sessions and report on them. With the package installed globally (`npm install -g --allow-git=all github:2kviyan/devtally`):

```sh
devtally start            # begin a session in the current project
devtally stop             # end it
devtally stats            # this week, with charts
devtally report weekly    # compared with last week
```

A small background process notes which files change and when, never their contents. See the [CLI reference](docs/CLI.md) for every command, how time is measured, exports and settings.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) for development and release instructions.

## License

[MIT](LICENSE)
