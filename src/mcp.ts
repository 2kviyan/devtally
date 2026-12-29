import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { pathToFileURL } from 'node:url';
import { z } from 'zod';
import { buildReport, codingStats, describeSession, productivityTrends, sessionHistory } from './analytics.js';
import { loadConfig, VERSION } from './config.js';
import type { Db, Project } from './db.js';
import { UserError } from './errors.js';
import { ensureProject, findProjectAt, resolveProject } from './projects.js';
import { beginTracking, trackingStatus } from './tracking.js';
import { stopSession } from './sessions.js';
import { callingAgent, type Agent } from './usage.js';
import { buildAll, defaultYear, writePage } from './wrapped.js';
import { PERIODS, resolveRange, startOfDay } from './time.js';

const project = z.string().optional().describe('Project name, id or absolute path. Omit for all projects.');
const allAuthors = z.boolean().optional().describe("Count everyone's commits, not only the configured git user's.");
const rangeInput = {
  period: z.enum(PERIODS).optional().describe('Named period; weeks start on Monday. Default: week.'),
  days: z.number().int().min(1).max(3660).optional().describe('Last N days including today. Overrides period.'),
  from: z.string().optional().describe('Start date, YYYY-MM-DD. Overrides period and days.'),
  to: z.string().optional().describe('End date, YYYY-MM-DD, inclusive.'),
};

/** Claude Code tells servers the project directory; other agents start them inside it. */
const currentDirectory = () => process.env.CLAUDE_PROJECT_DIR || process.cwd();

/** Every tool returns the same JSON object as structured content and as text. */
async function respond(fn: () => object | Promise<object>): Promise<CallToolResult> {
  try {
    const data = (await fn()) as Record<string, unknown>;
    return { structuredContent: data, content: [{ type: 'text', text: JSON.stringify(data) }] };
  } catch (e) {
    if (!(e instanceof UserError)) console.error(e);
    return { isError: true, content: [{ type: 'text', text: (e as Error).message }] };
  }
}

export function createServer(db: Db, opts: { readOnly?: boolean } = {}): McpServer {
  const server = new McpServer(
    { name: 'devtally', version: VERSION },
    {
      instructions:
        'DevTally shows the user\'s "AI wrapped", their year in code and tokens (get_wrapped). It also reports local coding activity: time, sessions, languages and git history. Durations are in seconds. ' +
        'active_seconds is time with evidence of work; do not present it as a measure of performance.',
    },
  );
  const find = (ref: string | undefined): Project | undefined => (ref ? resolveProject(db, ref) : undefined);
  const readOnly = { readOnlyHint: true, openWorldHint: false };

  server.registerTool(
    'get_wrapped',
    {
      title: 'Year in code',
      description:
        "The user's AI wrapped or year in code: tokens, top models, busiest day, streaks, commits and languages. " +
        'Use it when they ask for their wrapped, AI wrapped, year in review or yearly token usage. ' +
        'Claude Code and Codex each have their own Wrapped. Never add them together. Without "agent", you get the one for the agent you are running in.' +
        (opts.readOnly ? '' : ' Always give the user each returned "link" as a clickable link: it opens their shareable cards.'),
      inputSchema: {
        year: z.number().int().min(2000).max(2200).optional().describe('Default: this year, or last year in January.'),
        agent: z.enum(['claude', 'codex', 'all']).optional().describe('Whose Wrapped to show. "all" returns one for each agent. Default: the agent asking.'),
      },
      annotations: { readOnlyHint: opts.readOnly ?? false, destructiveHint: false, openWorldHint: false },
    },
    (a) =>
      respond(() => {
        const client = server.server.getClientVersion()?.name ?? '';
        const asking = /codex/i.test(client) ? 'Codex' : /claude/i.test(client) ? 'Claude Code' : callingAgent();
        const agent: Agent | null = a.agent ? { claude: 'Claude Code' as const, codex: 'Codex' as const, all: null }[a.agent] : asking;
        const year = a.year ?? defaultYear();
        return {
          year,
          wrapped: buildAll(db, year, agent ?? undefined).map((w) => {
            // The page needs every day; an agent does not, and a full year of them is long.
            const { days: _, ...summary } = w;
            return { link: opts.readOnly || !w.has_data ? null : pathToFileURL(writePage(w)).href, ...summary };
          }),
        };
      }),
  );

  server.registerTool(
    'get_coding_stats',
    {
      title: 'Coding stats',
      description:
        'Overall coding activity for a period: active time, sessions, files changed, commits, languages, projects, and activity by day, hour and weekday.',
      inputSchema: { ...rangeInput, project, all_authors: allAuthors },
      annotations: readOnly,
    },
    (a) => respond(() => codingStats(db, resolveRange(a, 'week'), { project: find(a.project), allAuthors: a.all_authors })),
  );

  server.registerTool(
    'get_project_stats',
    {
      title: 'Project stats',
      description:
        "Activity for one project. Without a project, uses the one containing the agent's project directory.",
      inputSchema: {
        ...rangeInput,
        project: z.string().optional().describe('Project name, id or absolute path. Default: current directory.'),
        all_authors: allAuthors,
      },
      annotations: readOnly,
    },
    (a) =>
      respond(() => {
        const target = find(a.project) ?? findProjectAt(db, currentDirectory());
        if (!target) {
          throw new UserError('The current directory is not a tracked project. Pass a project, or run "devtally init".');
        }
        const { projects, project: _name, ...stats } = codingStats(db, resolveRange(a, 'week'), {
          project: target,
          allAuthors: a.all_authors,
        });
        const { id, name, path } = projects[0]!;
        return { project: { id, name, path }, ...stats };
      }),
  );

  server.registerTool(
    'get_language_breakdown',
    {
      title: 'Language breakdown',
      description: 'Active time, files changed and committed lines per programming language.',
      inputSchema: { ...rangeInput, project, all_authors: allAuthors },
      annotations: readOnly,
    },
    (a) =>
      respond(() => {
        const stats = codingStats(db, resolveRange(a, 'month'), { project: find(a.project), allAuthors: a.all_authors });
        return { period: stats.period, project: stats.project, languages: stats.languages };
      }),
  );

  server.registerTool(
    'get_weekly_report',
    {
      title: 'Weekly report',
      description:
        'Report for one calendar week (Monday to Sunday), compared with the week before, with its sessions and commits.',
      inputSchema: {
        weeks_ago: z.number().int().min(0).max(520).optional().describe('0 is the current week (default), 1 the last.'),
        project,
        all_authors: allAuthors,
      },
      annotations: readOnly,
    },
    (a) =>
      respond(() =>
        buildReport(db, 'weekly', startOfDay(Date.now(), -7 * (a.weeks_ago ?? 0)), {
          project: find(a.project),
          allAuthors: a.all_authors,
        }),
      ),
  );

  server.registerTool(
    'get_session_history',
    {
      title: 'Session history',
      description: 'Recorded coding sessions, most recent first.',
      inputSchema: {
        ...rangeInput,
        period: z.enum(PERIODS).optional().describe('Named period. Default: all.'),
        project,
        limit: z.number().int().min(1).max(500).optional().describe('Maximum number of sessions. Default: 20.'),
      },
      annotations: readOnly,
    },
    (a) =>
      respond(() => {
        const sessions = sessionHistory(db, resolveRange(a, 'all'), { project: find(a.project), limit: a.limit ?? 20 });
        return { count: sessions.length, sessions };
      }),
  );

  server.registerTool(
    'get_productivity_trends',
    {
      title: 'Productivity trends',
      description:
        'Daily activity with a 7-day average, comparison with the preceding period, streaks, and most active hours and weekdays.',
      inputSchema: {
        days: z.number().int().min(2).max(365).optional().describe('Length of the period. Default: 30.'),
        project,
        all_authors: allAuthors,
      },
      annotations: readOnly,
    },
    (a) =>
      respond(() => productivityTrends(db, a.days ?? 30, { project: find(a.project), allAuthors: a.all_authors })),
  );

  server.registerTool(
    'get_tracking_status',
    {
      title: 'Tracking status',
      description: 'Sessions being recorded right now.',
      inputSchema: {},
      annotations: readOnly,
    },
    () => respond(() => trackingStatus(db)),
  );

  if (opts.readOnly) return server;

  const path = z.string().optional().describe("Project directory. Default: the agent's project directory.");
  const changes = { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false };

  server.registerTool(
    'start_session',
    {
      title: 'Start tracking',
      description:
        'Start recording a coding session for a project, registering the project if needed. Records file names and timestamps, never contents. Use only when the user wants tracking.',
      inputSchema: { path, note: z.string().max(500).optional().describe('Short note stored with the session.') },
      annotations: changes,
    },
    (a) =>
      respond(async () => {
        const target = ensureProject(db, a.path ?? currentDirectory()).project;
        const source = server.server.getClientVersion()?.name ?? 'mcp';
        const { session, created } = await beginTracking(db, target, { mode: 'watch', source, note: a.note });
        return { started: created, session: describeSession(db, session, target.name) };
      }),
  );

  server.registerTool(
    'stop_session',
    {
      title: 'Stop tracking',
      description: 'Stop the running session of a project and return its summary.',
      inputSchema: { path },
      annotations: changes,
    },
    (a) =>
      respond(() => {
        const target = findProjectAt(db, a.path ?? currentDirectory());
        const session = target && stopSession(db, target, loadConfig());
        if (!target || !session) return { stopped: false, session: null };
        return { stopped: true, session: describeSession(db, session, target.name) };
      }),
  );

  return server;
}

export async function serveStdio(db: Db, opts: { readOnly?: boolean }): Promise<void> {
  await createServer(db, opts).connect(new StdioServerTransport());
}
