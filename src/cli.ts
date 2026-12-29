#!/usr/bin/env node
import { writeFileSync } from 'node:fs';
import { join, parse } from 'node:path';
import { Command, InvalidArgumentError, Option } from 'commander';
import { buildReport, codingStats, describeSession, type ReportKind } from './analytics.js';
import { loadConfig, dataDir, INSTALL_SPEC, VERSION } from './config.js';
import { openDb, type Db, type Project } from './db.js';
import { UserError } from './errors.js';
import { DATASETS, exportCsv, exportJson, type Dataset } from './export.js';
import { ensureProject, findProjectAt, initProject, listProjects, removeProject, resolveProject } from './projects.js';
import { bar, bold, cyan, dim, green, renderMarkdown, renderReport, renderStats, table, yellow } from './render.js';
import { isGitProject, languageComposition, takeSnapshot } from './scan.js';
import { openSession, openSessions, stopSession } from './sessions.js';
import { formatDuration, formatTime, parseDate, PERIODS, resolveRange } from './time.js';
import { beginTracking, trackingStatus } from './tracking.js';
import { agentsUsed, callingAgent } from './usage.js';
import { buildAll, defaultYear, openInBrowser, renderWrapped, slug, writePage } from './wrapped.js';

const print = (text: string): void => void process.stdout.write(text.endsWith('\n') ? text : `${text}\n`);
const printJson = (data: unknown): void => print(JSON.stringify(data, null, 2));

function positiveInt(text: string): number {
  const n = Number(text);
  if (!Number.isInteger(n) || n < 1 || n > 3660) throw new InvalidArgumentError('Expected a whole number from 1 to 3660.');
  return n;
}

/** Runs a command with an open database and always closes it. */
function withDb<A extends unknown[]>(fn: (db: Db, ...args: A) => void | Promise<void>) {
  return async (...args: A) => {
    const db = openDb();
    try {
      await fn(db, ...args);
    } finally {
      db.close();
    }
  };
}

function save(content: string, output: string | undefined): void {
  if (!output) return print(content);
  try {
    writeFileSync(output, content.endsWith('\n') ? content : `${content}\n`);
  } catch (e) {
    throw new UserError(`Cannot write ${output}: ${(e as Error).message}`);
  }
  console.error(`${green('Saved')} ${output}`);
}

interface RangeFlags {
  period?: string;
  days?: number;
  from?: string;
  to?: string;
  project?: string;
  allAuthors?: boolean;
}

function withRange(command: Command, defaultPeriod: string): Command {
  return command
    .addOption(new Option('-p, --period <period>', `time period (default: ${defaultPeriod})`).choices(PERIODS))
    .option('-d, --days <n>', 'last N days, including today', positiveInt)
    .option('--from <date>', 'start date, YYYY-MM-DD')
    .option('--to <date>', 'end date, YYYY-MM-DD, inclusive')
    .option('--project <project>', 'limit to one project (name, id or path)')
    .option('--all-authors', "count everyone's commits, not only yours");
}

const selected = (db: Db, ref: string | undefined): Project | undefined => (ref ? resolveProject(db, ref) : undefined);

const program = new Command()
  .name('devtally')
  .description('Your year in code and AI tokens. Run without a command to see your Wrapped.')
  .version(VERSION)
  .showHelpAfterError('(run with --help for usage)');

program
  .command('wrapped', { isDefault: true })
  .description('show your year in code and open a page with shareable cards')
  .addOption(new Option('-y, --year <year>', 'year to show (default: this year, or last year in January)').argParser((v) => {
    const year = Number(v);
    if (!Number.isInteger(year) || year < 2000 || year > 2200) throw new InvalidArgumentError('Expected a year such as 2026.');
    return year;
  }))
  .addOption(new Option('-a, --agent <agent>', 'whose Wrapped to show (default: the agent running this command, or each one)').choices(['claude', 'codex', 'all']))
  .option('-o, --output <file>', 'where to write the page')
  .option('--no-open', 'do not open the page in your browser')
  .option('--json', 'print JSON and do not write a page')
  .action(
    withDb((db, opts: { year?: number; agent?: 'claude' | 'codex' | 'all'; output?: string; open: boolean; json?: boolean }) => {
      if (process.stderr.isTTY) console.error(dim('Reading Claude Code, Codex and git history...'));
      const year = opts.year ?? defaultYear();
      const agent = opts.agent ? ({ claude: 'Claude Code', codex: 'Codex', all: null } as const)[opts.agent] : callingAgent();
      const wrapped = buildAll(db, year, agent ?? undefined);
      if (opts.json) return printJson({ year, wrapped });
      for (const w of wrapped) {
        if (!w.has_data) {
          print(`Nothing to show for ${year}: no ${w.agent ? `${w.agent} logs` : 'Claude Code or Codex logs, commits or sessions'} found.`);
          continue;
        }
        const file = opts.output && parse(opts.output);
        const output = file && wrapped.length > 1 ? join(file.dir, `${file.name}-${slug(w.agent!)}${file.ext}`) : opts.output;
        const page = writePage(w, output);
        print(`${renderWrapped(w)}\n\n${bold('Share it:')} ${page}\n`);
        if (opts.open && process.stdout.isTTY && !process.env.CI && !process.env.SSH_CONNECTION) openInBrowser(page);
      }
      if (agent) {
        const others = agentsUsed(db, new Date(year, 0, 1).getTime(), new Date(year + 1, 0, 1).getTime()).filter((a) => a !== agent);
        for (const other of others) print(dim(`You also have a ${other} Wrapped: devtally --agent ${slug(other)}`));
      }
    }),
  );

program
  .command('init')
  .description('register a project (default: the current git repository or directory)')
  .argument('[path]', 'project directory')
  .option('-n, --name <name>', 'project name')
  .option('--json', 'print JSON')
  .action(
    withDb((db, path: string | undefined, opts: { name?: string; json?: boolean }) => {
      const { project, created } = initProject(db, path, opts.name);
      const git = isGitProject(project.path);
      const languages = languageComposition(takeSnapshot(project.path, git) ?? new Map());
      if (opts.json) return printJson({ created, project, git, languages });
      print(`${green(created ? 'Registered' : 'Already registered')} ${bold(project.name)}  ${dim(project.path)}`);
      print(`  Git repository: ${git ? 'yes' : 'no'}`);
      for (const l of languages.slice(0, 6)) {
        print(`  ${l.language.padEnd(16)} ${cyan(bar(l.percent, 100, 20))} ${l.percent}% ${dim(`${l.files} files`)}`);
      }
      print(`\nData is stored in ${dataDir()}. Run ${bold('devtally start')} to begin a session.`);
    }),
  );

program
  .command('start')
  .description('start a coding session and its background file watcher')
  .argument('[path]', 'project directory (default: current directory)')
  .option('-m, --note <note>', 'note to store with the session')
  .option('--no-watch', 'only time the session, without a background process')
  .option('-q, --quiet', 'print nothing on success')
  .option('--json', 'print JSON')
  .addOption(new Option('--source <name>', 'what started the session').default('cli').hideHelp())
  .action(
    withDb(async (db, path: string | undefined, opts: { note?: string; watch: boolean; quiet?: boolean; json?: boolean; source: string }) => {
      const { project } = ensureProject(db, path);
      const { session, created } = await beginTracking(db, project, {
        mode: opts.watch ? 'watch' : 'manual',
        source: opts.source,
        note: opts.note,
      });
      if (opts.json) return printJson({ started: created, session: describeSession(db, session, project.name) });
      if (opts.quiet) return;
      if (!created) {
        return print(`${yellow('Already tracking')} ${bold(project.name)} since ${formatTime(session.started_at)}`);
      }
      print(`${green('Tracking')} ${bold(project.name)}  ${dim(project.path)}`);
      print(
        opts.watch
          ? '  Recording names and times of changed files, never their contents.'
          : '  Timing only: the whole session counts as active time.',
      );
      print(`  Run ${bold('devtally stop')} when you are done.`);
    }),
  );

program
  .command('stop')
  .description('stop the running session')
  .argument('[path]', 'project directory (default: current directory, or the only running session)')
  .option('-a, --all', 'stop every running session')
  .option('-q, --quiet', 'print nothing on success')
  .option('--json', 'print JSON')
  .action(
    withDb((db, path: string | undefined, opts: { all?: boolean; quiet?: boolean; json?: boolean }) => {
      const open = openSessions(db);
      const projects = new Map(listProjects(db).map((p) => [p.id, p]));
      let targets: Project[];
      if (opts.all) {
        targets = open.map((s) => projects.get(s.project_id)!);
      } else {
        const here = findProjectAt(db, path ?? process.cwd());
        if (here && openSession(db, here.id)) targets = [here];
        else if (path === undefined && !here && open.length === 1) targets = [projects.get(open[0]!.project_id)!];
        else targets = [];
      }
      const stopped = targets.flatMap((project) => {
        const session = stopSession(db, project, loadConfig());
        return session ? [describeSession(db, session, project.name)] : [];
      });
      if (opts.json) return printJson({ stopped });
      if (opts.quiet) return;
      if (!stopped.length) {
        print('No running session here.');
        if (open.length && !opts.all) {
          print(`Running elsewhere: ${open.map((s) => projects.get(s.project_id)!.name).join(', ')}. Use --all to stop them.`);
        }
        return;
      }
      for (const s of stopped) {
        print(`${green('Stopped')} ${bold(s.project)}`);
        print(`  Active ${formatDuration(s.active_seconds)} of ${formatDuration(s.duration_seconds)}, ${s.files_changed} files changed`);
        if (s.languages.length) print(`  Languages: ${s.languages.join(', ')}`);
        if (s.end_reason === 'watcher-lost') {
          print(yellow('  The watcher had stopped earlier, so the session ends at its last report.'));
        }
      }
    }),
  );

program
  .command('status')
  .description('show running sessions')
  .option('--json', 'print JSON')
  .action(
    withDb((db, opts: { json?: boolean }) => {
      const status = trackingStatus(db);
      if (opts.json) return printJson(status);
      if (!status.active_sessions.length) return print(`Not tracking. Run ${bold('devtally start')} to begin a session.`);
      for (const s of status.active_sessions) {
        print(`${green('●')} ${bold(s.project)}  ${dim(s.project_path)}`);
        print(`  Started ${formatTime(Date.parse(s.started_at))} by ${s.source}${s.branch ? ` on ${s.branch}` : ''}`);
        print(`  Active ${formatDuration(s.active_seconds)} of ${formatDuration(s.duration_seconds)}, ${s.files_changed} files changed`);
        if (s.note) print(`  Note: ${s.note}`);
        if (s.watcher === 'running') print(dim(`  Watcher running (pid ${s.watcher_pid})`));
        if (s.watcher === 'not responding') {
          print(yellow('  The watcher is not responding. Run "devtally start" to begin a new session.'));
        }
      }
    }),
  );

withRange(program.command('stats').description('show coding statistics and charts'), 'week')
  .option('--heatmap', 'show a calendar heatmap (default period: last 84 days)')
  .option('--json', 'print JSON')
  .action(
    withDb((db, opts: RangeFlags & { heatmap?: boolean; json?: boolean }) => {
      const unset = !opts.period && !opts.days && !opts.from && !opts.to;
      const range = resolveRange(opts.heatmap && unset ? { days: 84 } : opts, 'week');
      const stats = codingStats(db, range, { project: selected(db, opts.project), allAuthors: opts.allAuthors });
      if (opts.json) return printJson(stats);
      print(renderStats(stats, { heatmap: opts.heatmap ?? false }));
      if (!listProjects(db).length) print(`\nNo projects yet. Run ${bold('devtally init')} in a project directory.`);
    }),
  );

program
  .command('report')
  .description('create a daily or weekly report')
  .addArgument(program.createArgument('[kind]', 'report type').choices(['daily', 'weekly']).default('weekly'))
  .option('--date <date>', 'a day inside the reported period, YYYY-MM-DD (default: today)')
  .option('--project <project>', 'limit to one project (name, id or path)')
  .option('--all-authors', "count everyone's commits, not only yours")
  .addOption(new Option('-f, --format <format>', 'output format').choices(['text', 'markdown', 'json']).default('text'))
  .option('-o, --output <file>', 'write to a file')
  .action(
    withDb((db, kind: ReportKind, opts: { date?: string; project?: string; allAuthors?: boolean; format: string; output?: string }) => {
      const report = buildReport(db, kind, opts.date ? parseDate(opts.date) : Date.now(), {
        project: selected(db, opts.project),
        allAuthors: opts.allAuthors,
      });
      if (opts.output) process.env.NO_COLOR = '1';
      const render = { text: renderReport, markdown: renderMarkdown, json: (r: object) => JSON.stringify(r, null, 2) };
      save(render[opts.format as keyof typeof render](report), opts.output);
    }),
  );

const projectsCommand = program
  .command('projects')
  .description('list projects with all-time totals')
  .option('--json', 'print JSON')
  .action(
    withDb((db, opts: { json?: boolean }) => {
      const totals = new Map(codingStats(db, resolveRange({}, 'all')).projects.map((p) => [p.id, p]));
      const running = new Set(openSessions(db).map((s) => s.project_id));
      const rows = listProjects(db).map((p) => ({
        id: p.id,
        name: p.name,
        path: p.path,
        registered_at: new Date(p.created_at).toISOString(),
        tracking: running.has(p.id),
        active_seconds: totals.get(p.id)?.active_seconds ?? 0,
        sessions: totals.get(p.id)?.sessions ?? 0,
        commits: totals.get(p.id)?.commits ?? 0,
      }));
      if (opts.json) return printJson({ projects: rows });
      if (!rows.length) return print(`No projects yet. Run ${bold('devtally init')} in a project directory.`);
      print(
        table(
          ['>Id', 'Project', '>Time', '>Sessions', '>Commits', 'Path'],
          rows.map((r) => [
            r.id, r.tracking ? `${r.name} (tracking)` : r.name, formatDuration(r.active_seconds), r.sessions, r.commits, r.path,
          ]),
        ),
      );
    }),
  );

projectsCommand
  .command('remove')
  .description('delete a project and its recorded history (your files are not touched)')
  .argument('<project>', 'project name, id or path')
  .option('-y, --yes', 'confirm the deletion')
  .action(
    withDb((db, ref: string, opts: { yes?: boolean }) => {
      const project = resolveProject(db, ref);
      if (!opts.yes) {
        throw new UserError(`This permanently deletes the history of "${project.name}" (${project.path}). Add --yes to confirm.`);
      }
      removeProject(db, project.id);
      print(`${green('Removed')} ${project.name}`);
    }),
  );

withRange(program.command('export').description('export your data as JSON or CSV'), 'all')
  .addOption(new Option('-f, --format <format>', 'output format').choices(['json', 'csv']).default('json'))
  .addOption(new Option('-t, --type <type>', 'table to export as CSV (default: sessions)').choices(DATASETS))
  .option('-o, --output <file>', 'write to a file')
  .action(
    withDb((db, opts: RangeFlags & { format: string; type?: Dataset; output?: string }) => {
      if (opts.format === 'json' && opts.type) throw new UserError('--type only applies to CSV. JSON contains every table.');
      const range = resolveRange(opts, 'all');
      const filter = { project: selected(db, opts.project), allAuthors: opts.allAuthors };
      save(
        opts.format === 'json' ? exportJson(db, range, filter) : exportCsv(db, opts.type ?? 'sessions', range, filter),
        opts.output,
      );
    }),
  );

program
  .command('mcp')
  .description('run the MCP server on stdio (started by your AI agent)')
  .option('--read-only', 'leave out the tools that start and stop sessions')
  .addOption(new Option('--print-config <agent>', 'print setup instructions and exit').choices(['claude', 'codex', 'json']))
  .action(async (opts: { readOnly?: boolean; printConfig?: 'claude' | 'codex' | 'json' }) => {
    const args = ['-y', '--allow-git=all', INSTALL_SPEC, 'mcp'];
    if (opts.printConfig === 'claude') {
      return print(`claude mcp add --scope user devtally -- npx ${args.join(' ')}`);
    }
    if (opts.printConfig === 'codex') {
      return print(`# ~/.codex/config.toml\n[mcp_servers.devtally]\ncommand = "npx"\nargs = ${JSON.stringify(args)}\nstartup_timeout_sec = 60`);
    }
    if (opts.printConfig === 'json') return printJson({ mcpServers: { devtally: { command: 'npx', args } } });
    const { serveStdio } = await import('./mcp.js');
    await serveStdio(openDb(), { readOnly: opts.readOnly ?? false });
  });

program.command('watch-session', { hidden: true }).argument('<id>').action(
  withDb(async (db, id: string) => {
    const { watchSession } = await import('./watcher.js');
    await watchSession(db, Number(id), loadConfig());
  }),
);

process.stdout.on('error', (e: NodeJS.ErrnoException) => {
  if (e.code === 'EPIPE') process.exit(0); // e.g. piped into "head"
  throw e;
});

try {
  await program.parseAsync();
} catch (e) {
  if (!(e instanceof UserError)) throw e;
  console.error(`error: ${e.message}`);
  process.exitCode = 1;
}
