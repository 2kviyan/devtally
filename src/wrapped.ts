import { spawn } from 'node:child_process';
import { readFileSync, statSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { codingStats, languageStats, mergeCommits, streaks } from './analytics.js';
import { dataDir } from './config.js';
import { all, type Db } from './db.js';
import { UserError } from './errors.js';
import { commits, gitEmail, gitRoot } from './git.js';
import { listProjects } from './projects.js';
import { bar, bold, cyan, dim, green } from './render.js';
import { dateKey, formatDuration, type Range } from './time.js';
import { AGENTS, syncUsage, type Agent, type Usage } from './usage.js';

const total = (u: Pick<Usage, 'input' | 'cache_read' | 'cache_write' | 'output'>) =>
  u.input + u.cache_read + u.cache_write + u.output;
const percent = (part: number, whole: number) => (whole ? Math.round((part / whole) * 1000) / 10 : 0);

/** Documents and data would otherwise often win "top language". */
const NOT_CODE = new Set(['Markdown', 'reStructuredText', 'TeX', 'JSON', 'YAML', 'TOML', 'XML', 'INI', 'CSV']);

/** Sums tokens per key, largest first. */
function ranking(rows: Usage[], key: (u: Usage) => string | null) {
  const sums = new Map<string, number>();
  for (const row of rows) {
    const k = key(row);
    if (k !== null) sums.set(k, (sums.get(k) ?? 0) + total(row));
  }
  const whole = rows.reduce((n, r) => n + total(r), 0);
  return [...sums]
    .map(([name, tokens]) => ({ name, tokens, percent: percent(tokens, whole) }))
    .sort((a, b) => b.tokens - a.tokens);
}

/** "claude-opus-5-6-20261101" -> "Claude Opus 5.6" */
export function modelName(id: string): string {
  const parts = id.replace(/^.*\//, '').replace(/\[.*\]$/, '').replace(/-\d{8}$/, '').split('-');
  const words: string[] = [];
  for (const part of parts) {
    const last = words.at(-1);
    if (/^\d{1,2}$/.test(part) && last && /^\d+$/.test(last)) words[words.length - 1] = `${last}.${part}`;
    else words.push(/^gpt$/i.test(part) ? 'GPT' : part.charAt(0).toUpperCase() + part.slice(1));
  }
  return words.join(' ').replace(/^GPT (\d)/, 'GPT-$1');
}

export function personality(hours: number[], weekendShare: number): { title: string; reason: string } | null {
  const peak = hours.indexOf(Math.max(...hours));
  if (!hours[peak]) return null;
  const at = `${String(peak).padStart(2, '0')}:00`;
  if (weekendShare >= 0.45) {
    return { title: 'Weekend Warrior', reason: `${Math.round(weekendShare * 100)}% of your activity landed on weekends` };
  }
  const title =
    peak >= 22 || peak < 5 ? 'Night Owl'
    : peak < 9 ? 'Early Bird'
    : peak < 12 ? 'Morning Sprinter'
    : peak < 17 ? 'Afternoon Engine'
    : 'Evening Builder';
  return { title, reason: `Your busiest hour starts at ${at}` };
}

/** January is too early for a recap of the new year, so it shows the year before. */
export function defaultYear(now = Date.now()): number {
  const d = new Date(now);
  return d.getMonth() === 0 ? d.getFullYear() - 1 : d.getFullYear();
}

export type Wrapped = ReturnType<typeof buildWrapped>;

const yearRange = (year: number): Range => ({
  from: new Date(year, 0, 1).getTime(),
  to: new Date(year + 1, 0, 1).getTime(),
  label: String(year),
});

/** Everything the Wrappeds of one year share. Reading git is slow, so it happens once. */
function readYear(db: Db, range: Range) {
  syncUsage(db);
  const usage = all<Usage>(db, 'SELECT * FROM token_usage WHERE at >= ? AND at < ? ORDER BY at', range.from, range.to);

  // Look at git in registered projects and wherever an agent worked, so no setup is needed.
  const roots = new Map<string, string | null>();
  for (const path of [...listProjects(db).map((p) => p.path), ...usage.map((u) => u.project)]) {
    if (!path || roots.has(path)) continue;
    const root = statSync(path, { throwIfNoEntry: false })?.isDirectory() ? gitRoot(path) : null;
    roots.set(path, root && resolve(root));
  }
  const repos = [...new Set(roots.values())].filter((r) => r !== null)
    .map((path) => ({ path, commits: commits(path, range, gitEmail(path)) }));

  // Which agents were used on each day, and in each repository on each day.
  const users = new Map<string, Set<Agent>>();
  const add = (key: string, by: Agent) => users.set(key, (users.get(key) ?? new Set()).add(by));
  for (const u of usage) {
    const root = u.project && roots.get(u.project);
    add(dateKey(u.at), u.agent);
    if (root) add(`${dateKey(u.at)} ${root}`, u.agent);
  }
  return { usage, repos, users };
}

/**
 * One Wrapped per agent, because their numbers are never added together. Without `only`,
 * every agent used that year gets one; without any agent, there is one from git alone.
 */
export function buildAll(db: Db, year: number, only?: Agent, now = Date.now()): Wrapped[] {
  const shared = readYear(db, yearRange(year));
  const used = AGENTS.filter((agent) => shared.usage.some((u) => u.agent === agent));
  const agents = only ? [only] : used.length ? used : [null];
  return agents.map((agent) => buildWrapped(db, year, agent, now, shared));
}

/** The year with one agent, or from git and tracked time when `agent` is null. */
export function buildWrapped(db: Db, year: number, agent: Agent | null, now = Date.now(), shared = readYear(db, yearRange(year))) {
  const range = yearRange(year);
  const usage = shared.usage.filter((u) => u.agent === agent);

  // Git does not say which agent helped. A commit counts for the agents used in its repository
  // that day or, when none was, for the only agent used that day.
  const helped = (repo: string, at: number): boolean => {
    if (!agent) return true;
    const here = shared.users.get(`${dateKey(at)} ${repo}`);
    const anywhere = shared.users.get(dateKey(at));
    return here ? here.has(agent) : anywhere?.size === 1 && anywhere.has(agent);
  };
  const history = mergeCommits(shared.repos.map((r) => ({ commits: r.commits?.filter((c) => helped(r.path, c.at)) ?? null })));
  const files = history.flatMap((c) => c.files);

  const tracked = agent ? { daily: [], active_seconds: 0 } : codingStats(db, range, { now });
  const events = usage.length ? usage.map((u) => u.at) : history.map((c) => c.at);
  const hours = Array<number>(24).fill(0);
  let weekend = 0;
  for (const at of events) {
    const d = new Date(at);
    hours[d.getHours()]!++;
    if (d.getDay() % 6 === 0) weekend++;
  }

  const perDay = ranking(usage, (u) => dateKey(u.at));
  const commitsPerDay = [...Map.groupBy(history, (c) => dateKey(c.at))].sort((a, b) => b[1].length - a[1].length);
  const activeDays = new Set([
    ...perDay.map((d) => d.name),
    ...commitsPerDay.map(([d]) => d),
    ...tracked.daily.filter((d) => d.active_seconds > 0).map((d) => d.date),
  ]);
  const tokensOn = new Map(perDay.map((d) => [d.name, d.tokens]));
  const commitsOn = new Map(commitsPerDay.map(([d, list]) => [d, list.length]));
  const sum = (key: 'input' | 'cache_read' | 'cache_write' | 'output') => usage.reduce((n, u) => n + u[key], 0);
  const tokens = { input: sum('input'), cache_read: sum('cache_read'), cache_write: sum('cache_write'), output: sum('output') };
  const grandTotal = total(tokens);
  const first = [...activeDays].sort()[0] ?? null;

  return {
    agent,
    year,
    /** First day with data. Agents delete old logs, so this can be later than your first use. */
    since: first,
    has_data: activeDays.size > 0,
    tokens: {
      total: grandTotal,
      ...tokens,
      cached_percent: percent(tokens.cache_read, grandTotal),
      responses: usage.length,
    },
    models: ranking(usage, (u) => modelName(u.model)),
    projects: ranking(usage, (u) => u.project && basename(u.project.replaceAll('\\', '/'))),
    busiest_day: perDay[0]
      ? { date: perDay[0].name, tokens: perDay[0].tokens, commits: null }
      : commitsPerDay[0]
        ? { date: commitsPerDay[0][0], tokens: null, commits: commitsPerDay[0][1].length }
        : null,
    active_days: activeDays.size,
    /** Every active day, oldest first. */
    days: [...activeDays].sort().map((date) => ({ date, tokens: tokensOn.get(date) ?? 0, commits: commitsOn.get(date) ?? 0 })),
    longest_streak_days: streaks(activeDays, Math.min(now, range.to - 1)).longest,
    hours,
    personality: personality(hours, events.length ? weekend / events.length : 0),
    commits: history.length,
    lines_added: files.reduce((n, f) => n + f.added, 0),
    lines_deleted: files.reduce((n, f) => n + f.deleted, 0),
    languages: languageStats([], [], history)
      .filter((l) => l.lines_added > 0 && !NOT_CODE.has(l.language))
      .map((l) => ({ name: l.language, lines_added: l.lines_added })),
    tracked_seconds: tracked.active_seconds,
  };
}

/** 1234567 -> "1.2M" */
export function compact(n: number): string {
  for (const [size, unit] of [[1, ''], [1e3, 'K'], [1e6, 'M'], [1e9, 'B']] as const) {
    const value = Math.round((n / size) * 10) / 10;
    // Compare after rounding, so 999,960 becomes 1M and not 1000K.
    if (value < 1000) return `${value}${unit}`;
  }
  return `${Math.round(n / 1e11) / 10}T`;
}

export function renderWrapped(w: Wrapped): string {
  const out = [bold(green(`Your ${w.year} ${w.agent ? `with ${w.agent}` : 'in code'}`)), dim(`Counting since ${w.since}`), ''];
  const row = (label: string, value: string, note = '') => out.push(`  ${label.padEnd(15)} ${bold(value)}${note && `  ${dim(note)}`}`);
  if (w.tokens.total) {
    row('Tokens', compact(w.tokens.total), `${compact(w.tokens.output)} written by AI, ${w.tokens.cached_percent}% read from cache`);
    row('AI responses', w.tokens.responses.toLocaleString('en-US'));
  }
  if (w.busiest_day) {
    const { date, tokens, commits: n } = w.busiest_day;
    row('Busiest day', date, tokens === null ? `${n} commits` : `${compact(tokens)} tokens`);
  }
  row('Active days', String(w.active_days), `longest streak ${w.longest_streak_days}`);
  if (w.commits) row('Commits', String(w.commits), `+${compact(w.lines_added)} / -${compact(w.lines_deleted)} lines${w.agent ? `, on days you used ${w.agent}` : ''}`);
  if (w.languages[0]) row('Top language', w.languages[0].name);
  if (w.projects[0]) row('Top project', w.projects[0].name);
  if (w.tracked_seconds) row('Tracked time', formatDuration(w.tracked_seconds));
  if (w.personality) row('You are', w.personality.title, w.personality.reason);
  if (w.models.length) {
    out.push('', bold('Top models'));
    for (const m of w.models.slice(0, 5)) out.push(`  ${m.name.padEnd(22)} ${cyan(bar(m.percent, 100, 20))} ${m.percent}%`);
  }
  return out.join('\n');
}

/** "claude" or "codex", as used in options and file names. */
export const slug = (agent: Agent): string => (agent === 'Codex' ? 'codex' : 'claude');

/** Writes the self-contained story page and returns its path. */
export function writePage(w: Wrapped, output = join(dataDir(), `wrapped-${w.agent ? `${slug(w.agent)}-` : ''}${w.year}.html`)): string {
  const template = readFileSync(new URL('../assets/wrapped.html', import.meta.url), 'utf8');
  // Escape "<" so that no project name can end the script element.
  const data = JSON.stringify(w).replaceAll('<', '\\u003c');
  try {
    writeFileSync(output, template.replace('/*DATA*/null', () => data));
  } catch (e) {
    throw new UserError(`Cannot write ${output}: ${(e as Error).message}`);
  }
  return resolve(output);
}

export function openInBrowser(file: string): void {
  const command = { win32: 'explorer.exe', darwin: 'open' }[process.platform as string] ?? 'xdg-open';
  const child = spawn(command, [file], { detached: true, stdio: 'ignore' });
  child.on('error', () => {}); // no browser available; the path is printed anyway
  child.unref();
}
