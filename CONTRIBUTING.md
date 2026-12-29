# Contributing

## Development

Requires Node.js 22.15 or later and git.

```sh
npm install
npm test             # compile, then run unit and end-to-end tests
npm run smoke        # install the npm tarball into an empty environment and run every command
npm run smoke git    # the same through a git install, like "npx github:..."
```

To try your build without touching your own data, set `DEVTALLY_HOME` to a temporary directory and run `node dist/cli.js`.

**Commit `dist/`.** It is checked in so that `npx github:2kviyan/devtally` works without a build. Run `npm run compile` before committing; CI fails if `dist/` is out of date. For the same reason, do not add scripts named `build`, `prepare`, `prepack` or `install` to `package.json`: npm would then install all development dependencies on every git install.

## Source layout

| File | Purpose |
| --- | --- |
| `cli.ts` | Commands |
| `mcp.ts` | MCP server and tools |
| `tracking.ts`, `sessions.ts` | Starting and stopping sessions |
| `wrapped.ts`, `assets/wrapped.html` | The year in code and its cards |
| `usage.ts` | Token counts from agent logs |
| `watcher.ts`, `scan.ts` | Background watcher and file metadata snapshots |
| `analytics.ts` | All statistics, trends and reports |
| `git.ts`, `languages.ts` | Git history and language detection |
| `db.ts` | SQLite schema and migrations |
| `render.ts`, `export.ts` | Text, Markdown, JSON and CSV output |

Privacy rules for changes: never read source files, store nothing from agent logs except counts, times, models and folders, never make network requests, and document every new kind of stored data in the README.

## Releasing

One-time setup:

1. Publish the first version by hand: `npm login`, then `npm publish --access public`.
2. On npmjs.com, open the package settings and add a trusted publisher: this repository, workflow `publish.yml`.

For each release:

1. Run `npm version patch` (or `minor` or `major`) and push the commit and tag.
2. Publish a GitHub release for that tag. The workflow tests the package and publishes it to npm.
