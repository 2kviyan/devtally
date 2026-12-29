import { loadConfig } from './config.js';
import { all, type Activity, type Db, type Project, type Session } from './db.js';
import { commits, gitEmail, type Commit } from './git.js';
import { listProjects } from './projects.js';
import { dateKey, shiftDays, startOfDay, startOfWeek, type Range } from './time.js';

/** A stretch of active time and the languages touched at its end. */
export interface Segment {
  start: number;
  end: number;
  projectId: number;
  languages: string[];
}

type Event = Pick<Activity, 'at' | 'language'>;

/**
 * Turns one session into active segments. The session start, every file change and the
 * session end are signals; the gap between neighbouring signals counts as active unless it
 * exceeds the idle limit. Manual sessions have no watcher, so their whole length counts.
 * `events` must be sorted by time.
 */
export function sessionSegments(session: Session, events: Event[], idleMs: number, now: number): Segment[] {
  const end = session.ended_at ?? now;
  const points: { at: number; languages: Set<string> }[] = [{ at: session.started_at, languages: new Set() }];
  for (const event of events) {
    if (event.at < session.started_at || event.at > end) continue;
    const last = points.at(-1)!;
    const point = last.at === event.at ? last : { at: event.at, languages: new Set<string>() };
    if (point !== last) points.push(point);
    if (event.language) point.languages.add(event.language);
  }
  points.push({ at: end, languages: points.at(-1)!.languages });

  const segments: Segment[] = [];
  for (let i = 1; i < points.length; i++) {
    const start = points[i - 1]!.at;
    const { at, languages } = points[i]!;
    if (at <= start || (session.mode === 'watch' && at - start > idleMs)) continue;
    segments.push({ start, end: at, projectId: session.project_id, languages: [...languages] });
  }
  return segments;
}

type Span = Pick<Segment, 'start' | 'end'>;

/** Total length in milliseconds, counting overlapping spans once. */
export function unionLength(spans: Span[]): number {
  let total = 0;
  let covered = -Infinity;
  for (const { start, end } of [...spans].sort((a, b) => a.start - b.start)) {
    if (end <= covered) continue;
    total += end - Math.max(start, covered);
    covered = end;
  }
  return total;
}

export function clip<T extends Span>(spans: T[], range: Pick<Range, 'from' | 'to'>): T[] {
  return spans
    .map((s) => ({ ...s, start: Math.max(s.start, range.from), end: Math.min(s.end, range.to) }))
    .filter((s) => s.end > s.start);
}

/** Splits spans at local hour boundaries, which also splits them at midnight. */
function splitByHour(spans: Span[]): Span[] {
  const pieces: Span[] = [];
  for (const { start, end } of spans) {
    for (let t = start; t < end; ) {
      const d = new Date(t);
      const next = new Date(d.getFullYear(), d.getMonth(), d.getDate(), d.getHours() + 1).getTime();
      // During a DST change the computed boundary may not advance; fall back to one hour.
      const stop = Math.min(end, next > t ? next : t + 3_600_000);
      pieces.push({ start: t, end: stop });
      t = stop;
    }
  }
  return pieces;
}

function unionBy<K>(spans: Span[], key: (t: number) => K): Map<K, number> {
  const groups = new Map<K, Span[]>();
  for (const span of spans) {
    const k = key(span.start);
    const group = groups.get(k);
    if (group) group.push(span);
    else groups.set(k, [span]);
  }
  return new Map([...groups].map(([k, group]) => [k, toSeconds(unionLength(group))]));
}

const toSeconds = (ms: number) => Math.round(ms / 1000);
const percent = (part: number, whole: number) => (whole ? Math.round((part / whole) * 1000) / 10 : 0);
const sum = (values: Iterable<number>) => [...values].reduce((a, b) => a + b, 0);

interface Tracked {
  sessions: Session[];
  activity: Activity[];
  segments: Segment[];
}

/** Loads sessions overlapping the range, with activity and segments clipped to it. */
function loadTracked(db: Db, range: Range, projectId: number | null, now: number): Tracked {
  const sessions = all<Session>(
    db,
    `SELECT * FROM sessions WHERE started_at < ? AND coalesce(ended_at, ?) >= ? AND (? IS NULL OR project_id = ?)
     ORDER BY started_at`,
    range.to, now, range.from, projectId, projectId,
  );
  const activity = all<Activity>(
    db,
    `SELECT a.* FROM activity a JOIN sessions s ON s.id = a.session_id
     WHERE s.started_at < ? AND coalesce(s.ended_at, ?) >= ? AND (? IS NULL OR s.project_id = ?)
     ORDER BY a.session_id, a.at`,
    range.to, now, range.from, projectId, projectId,
  );
  const bySession = Map.groupBy(activity, (a) => a.session_id);
  const idleMs = loadConfig().idleMinutes * 60_000;
  // Segments are built from whole sessions first, so clipping cannot change what counts as idle.
  const segments = sessions.flatMap((s) => sessionSegments(s, bySession.get(s.id) ?? [], idleMs, now));
  return {
    sessions,
    activity: activity.filter((a) => a.at >= range.from && a.at < range.to),
    segments: clip(segments, range),
  };
}

export interface StatsOptions {
  /** Limit to one project. */
  project?: Project | undefined;
  /** Count commits by everyone, not only the configured git user. */
  allAuthors?: boolean | undefined;
  now?: number | undefined;
}

interface ProjectCommits {
  project: Project;
  /** null when the project is not a readable git repository. */
  commits: Commit[] | null;
}

function loadCommits(projects: Project[], range: Range, allAuthors: boolean): ProjectCommits[] {
  return projects.map((project) => ({
    project,
    commits: commits(project.path, range, allAuthors ? null : gitEmail(project.path)),
  }));
}

/** Combines projects, counting a commit once when several projects share a repository. */
export function mergeCommits(perProject: Pick<ProjectCommits, 'commits'>[]): Commit[] {
  const merged = new Map<string, Commit>();
  for (const { commits: list } of perProject) {
    for (const commit of list ?? []) {
      const seen = merged.get(commit.hash);
      if (!seen) {
        merged.set(commit.hash, commit);
        continue;
      }
      const paths = new Set(seen.files.map((f) => f.path));
      const extra = commit.files.filter((f) => !paths.has(f.path));
      merged.set(commit.hash, { ...seen, files: [...seen.files, ...extra] });
    }
  }
  return [...merged.values()].sort((a, b) => b.at - a.at);
}

function gitTotals(list: Commit[]) {
  const files = list.flatMap((c) => c.files);
  return {
    commits: list.length,
    lines_added: sum(files.map((f) => f.added)),
    lines_deleted: sum(files.map((f) => f.deleted)),
  };
}

export interface LanguageStats {
  language: string;
  active_seconds: number;
  /** Share of the active time that could be attributed to a language. */
  percent: number;
  files_changed: number;
  lines_added: number;
  lines_deleted: number;
}

/** Time is split evenly when several languages changed at the same moment. */
export function languageStats(
  segments: Segment[],
  activity: Pick<Activity, 'language' | 'path' | 'project_id'>[],
  list: Commit[],
): LanguageStats[] {
  const rows = new Map<string, { ms: number; files: Set<string>; added: number; deleted: number }>();
  const row = (language: string) => {
    let r = rows.get(language);
    if (!r) rows.set(language, (r = { ms: 0, files: new Set(), added: 0, deleted: 0 }));
    return r;
  };
  for (const s of segments) {
    for (const language of s.languages) row(language).ms += (s.end - s.start) / s.languages.length;
  }
  for (const a of activity) if (a.language) row(a.language).files.add(`${a.project_id}:${a.path}`);
  for (const f of list.flatMap((c) => c.files)) {
    if (!f.language) continue;
    const r = row(f.language);
    r.added += f.added;
    r.deleted += f.deleted;
  }
  const total = sum([...rows.values()].map((r) => r.ms));
  return [...rows]
    .map(([language, r]) => ({
      language,
      active_seconds: toSeconds(r.ms),
      percent: percent(r.ms, total),
      files_changed: r.files.size,
      lines_added: r.added,
      lines_deleted: r.deleted,
    }))
    .sort((a, b) => b.active_seconds - a.active_seconds || b.lines_added - a.lines_added);
}

export interface DayStats {
  date: string;
  active_seconds: number;
  commits: number;
}

/** One entry per day up to today. Ranges over a year list only days with data. */
function dailySeries(segments: Segment[], list: Commit[], range: Range, now: number): DayStats[] {
  const active = unionBy(splitByHour(segments), dateKey);
  const commitDays = Map.groupBy(list, (c) => dateKey(c.at));
  const end = Math.min(range.to, startOfDay(now, 1));
  let dates: string[];
  if (end - range.from > 367 * 86_400_000) {
    dates = [...new Set([...active.keys(), ...commitDays.keys()])].sort();
  } else {
    dates = [];
    for (let day = startOfDay(range.from); day < end; day = startOfDay(day, 1)) dates.push(dateKey(day));
  }
  return dates.map((date) => ({
    date,
    active_seconds: active.get(date) ?? 0,
    commits: commitDays.get(date)?.length ?? 0,
  }));
}

export const WEEKDAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];

function rhythm(segments: Segment[]) {
  const pieces = splitByHour(segments);
  const hours = unionBy(pieces, (t) => new Date(t).getHours());
  const days = unionBy(pieces, (t) => (new Date(t).getDay() + 6) % 7);
  const by_hour = Array.from({ length: 24 }, (_, hour) => ({ hour, active_seconds: hours.get(hour) ?? 0 }));
  const by_weekday = WEEKDAYS.map((weekday, i) => ({ weekday, active_seconds: days.get(i) ?? 0 }));
  const peak = <T extends { active_seconds: number }>(rows: T[]) =>
    rows.reduce<T | null>((best, r) => (r.active_seconds > (best?.active_seconds ?? 0) ? r : best), null);
  return {
    by_hour,
    by_weekday,
    most_active_hour: peak(by_hour)?.hour ?? null,
    most_active_weekday: peak(by_weekday)?.weekday ?? null,
  };
}

function isoRange(range: Range) {
  return {
    label: range.label,
    from: range.from > 0 ? dateKey(range.from) : null,
    /** Inclusive. */
    to: dateKey(range.to - 1),
  };
}

export type CodingStats = ReturnType<typeof statsWithCommits>['stats'];

export function codingStats(db: Db, range: Range, opts: StatsOptions = {}): CodingStats {
  return statsWithCommits(db, range, opts).stats;
}

function statsWithCommits(db: Db, range: Range, opts: StatsOptions) {
  const now = opts.now ?? Date.now();
  const projects = opts.project ? [opts.project] : listProjects(db);
  const { sessions, activity, segments } = loadTracked(db, range, opts.project?.id ?? null, now);
  const perProject = loadCommits(projects, range, opts.allAuthors ?? false);
  const list = mergeCommits(perProject);
  const lengths = sessions
    .flatMap((s) => clip([{ start: s.started_at, end: s.ended_at ?? now }], range))
    .map((s) => s.end - s.start);
  const daily = dailySeries(segments, list, range, now);
  const activeSeconds = toSeconds(unionLength(segments));
  const activeDays = daily.filter((d) => d.active_seconds > 0).length;

  const projectRows = perProject.map(({ project, commits: own }) => {
    const mine = segments.filter((s) => s.projectId === project.id);
    return {
      id: project.id,
      name: project.name,
      path: project.path,
      active_seconds: toSeconds(unionLength(mine)),
      sessions: sessions.filter((s) => s.project_id === project.id).length,
      files_changed: new Set(activity.filter((a) => a.project_id === project.id).map((a) => a.path)).size,
      ...gitTotals(own ?? []),
    };
  });

  const stats = {
    period: isoRange(range),
    project: opts.project?.name ?? null,
    /** Time with evidence of work. Overlapping sessions count once. */
    active_seconds: activeSeconds,
    active_days: activeDays,
    average_active_seconds_per_active_day: activeDays ? Math.round(activeSeconds / activeDays) : 0,
    sessions: sessions.length,
    average_session_seconds: lengths.length ? toSeconds(sum(lengths) / lengths.length) : 0,
    longest_session_seconds: toSeconds(Math.max(0, ...lengths)),
    files_changed: new Set(activity.map((a) => `${a.project_id}:${a.path}`)).size,
    git: {
      ...gitTotals(list),
      authors: opts.allAuthors ? 'all' : 'configured git user',
      projects_without_git: perProject.filter((p) => p.commits === null).map((p) => p.project.name),
    },
    languages: languageStats(segments, activity, list),
    projects: projectRows
      .filter((p) => opts.project || p.sessions || p.commits)
      .sort((a, b) => b.active_seconds - a.active_seconds || b.commits - a.commits),
    daily,
    ...rhythm(segments),
  };
  return { stats, commits: list };
}

export interface SessionView {
  id: number;
  project: string;
  status: 'active' | 'ended';
  started_at: string;
  ended_at: string | null;
  duration_seconds: number;
  active_seconds: number;
  files_changed: number;
  languages: string[];
  branch: string | null;
  source: string;
  mode: string;
  note: string | null;
  end_reason: string | null;
}

/** Most recent first. */
export function sessionHistory(
  db: Db,
  range: Range,
  opts: { project?: Project | undefined; limit?: number | undefined; now?: number } = {},
): SessionView[] {
  const now = opts.now ?? Date.now();
  // Report each session whole, even if it began before the range.
  const { sessions } = loadTracked(db, range, opts.project?.id ?? null, now);
  const names = new Map(listProjects(db).map((p) => [p.id, p.name]));
  return sessions
    .reverse()
    .slice(0, opts.limit ?? Infinity)
    .map((s) => describeSession(db, s, names.get(s.project_id) ?? '', now));
}

export function describeSession(db: Db, s: Session, project: string, now = Date.now()): SessionView {
  const events = all<Activity>(db, 'SELECT * FROM activity WHERE session_id = ? ORDER BY at', s.id);
  const segments = sessionSegments(s, events, loadConfig().idleMinutes * 60_000, now);
  return {
    id: s.id,
    project,
    status: s.ended_at === null ? 'active' : 'ended',
    started_at: new Date(s.started_at).toISOString(),
    ended_at: s.ended_at === null ? null : new Date(s.ended_at).toISOString(),
    duration_seconds: toSeconds((s.ended_at ?? now) - s.started_at),
    active_seconds: toSeconds(unionLength(segments)),
    files_changed: new Set(events.map((e) => e.path)).size,
    languages: languageStats(segments, events, []).map((l) => l.language),
    branch: s.branch,
    source: s.source,
    mode: s.mode,
    note: s.note,
    end_reason: s.end_reason,
  };
}

/** Consecutive days with active time. The current streak may still end yesterday. */
export function streaks(activeDates: Set<string>, now: number): { current: number; longest: number } {
  const run = (from: number) => {
    let n = 0;
    while (activeDates.has(dateKey(startOfDay(from, -n)))) n++;
    return n;
  };
  const current = run(now) || run(startOfDay(now, -1));
  let longest = 0;
  for (const date of activeDates) {
    const [y, m, d] = date.split('-').map(Number) as [number, number, number];
    const day = new Date(y, m - 1, d).getTime();
    // Only measure from the last day of each run.
    if (!activeDates.has(dateKey(startOfDay(day, 1)))) longest = Math.max(longest, run(day));
  }
  return { current, longest };
}

/** null when there is nothing to compare with. */
function change(current: number, previous: number): number | null {
  return previous ? Math.round(((current - previous) / previous) * 1000) / 10 : null;
}

function compare(current: CodingStats, previous: CodingStats) {
  const pair = (a: number, b: number) => ({ current: a, previous: b, change_percent: change(a, b) });
  return {
    previous_period: previous.period,
    active_seconds: pair(current.active_seconds, previous.active_seconds),
    sessions: pair(current.sessions, previous.sessions),
    commits: pair(current.git.commits, previous.git.commits),
    lines_added: pair(current.git.lines_added, previous.git.lines_added),
  };
}

export function productivityTrends(db: Db, days: number, opts: StatsOptions = {}) {
  const now = opts.now ?? Date.now();
  const from = startOfDay(now, 1 - days);
  const current = codingStats(db, { from, to: startOfDay(now, 1), label: `last ${days} days` }, { ...opts, now });
  const previous = codingStats(
    db,
    // Stop at the same time of day, so an unfinished today is compared fairly.
    { from: startOfDay(from, -days), to: shiftDays(now, -days), label: `previous ${days} days` },
    { ...opts, now },
  );
  const comparison = compare(current, previous);
  const delta = comparison.active_seconds.change_percent;
  const history = loadTracked(
    db, { from: 0, to: startOfDay(now, 1), label: '' }, opts.project?.id ?? null, now,
  ).segments;
  const activeDates = new Set([...unionBy(splitByHour(history), dateKey)].filter(([, s]) => s > 0).map(([d]) => d));
  const streak = streaks(activeDates, now);
  return {
    period: current.period,
    project: current.project,
    /** Changes within 10% are called steady. */
    direction: delta === null ? 'not enough data' : delta > 10 ? 'up' : delta < -10 ? 'down' : 'steady',
    comparison,
    current_streak_days: streak.current,
    longest_streak_days: streak.longest,
    average_active_seconds_per_day: Math.round(current.active_seconds / days),
    daily: current.daily.map((d, i, series) => {
      const window = series.slice(Math.max(0, i - 6), i + 1);
      return { ...d, average_7d_seconds: Math.round(sum(window.map((w) => w.active_seconds)) / window.length) };
    }),
    by_hour: current.by_hour,
    by_weekday: current.by_weekday,
    most_active_hour: current.most_active_hour,
    most_active_weekday: current.most_active_weekday,
  };
}

export type ReportKind = 'daily' | 'weekly';
export type Report = ReturnType<typeof buildReport>;

/** A report for the day or week containing `at`, compared with the one before. */
export function buildReport(db: Db, kind: ReportKind, at: number, opts: StatsOptions = {}) {
  const now = opts.now ?? Date.now();
  const length = kind === 'daily' ? 1 : 7;
  const from = kind === 'daily' ? startOfDay(at) : startOfWeek(at);
  const range = { from, to: startOfDay(from, length), label: kind === 'daily' ? 'day' : 'week' };
  const partial = now >= range.from && now < range.to;
  const { stats: current, commits: list } = statsWithCommits(db, range, { ...opts, now });
  const previous = codingStats(
    db,
    {
      from: startOfDay(from, -length),
      // Compare an unfinished period with the same part of the previous one.
      to: partial ? shiftDays(now, -length) : from,
      label: `previous ${range.label}${partial ? ' up to the same time' : ''}`,
    },
    { ...opts, now },
  );
  return {
    kind,
    generated_at: new Date(now).toISOString(),
    partial,
    ...current,
    comparison: compare(current, previous),
    session_list: sessionHistory(db, range, { project: opts.project, now }),
    commit_list: list.map((c) => ({
      hash: c.hash.slice(0, 10),
      at: new Date(c.at).toISOString(),
      subject: c.subject,
      ...(({ lines_added, lines_deleted }) => ({ lines_added, lines_deleted }))(gitTotals([c])),
    })),
  };
}
