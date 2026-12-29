import { codingStats, sessionHistory, type StatsOptions } from './analytics.js';
import { all, type Activity, type Db, type Project } from './db.js';
import { listProjects } from './projects.js';
import type { Range } from './time.js';

export const DATASETS = ['sessions', 'activity', 'daily', 'languages', 'projects'] as const;
export type Dataset = (typeof DATASETS)[number];

type Row = Record<string, string | number | null | string[]>;

function activityRows(db: Db, range: Range, project: Project | undefined): Row[] {
  const names = new Map(listProjects(db).map((p) => [p.id, p.name]));
  return all<Activity>(
    db,
    'SELECT * FROM activity WHERE at >= ? AND at < ? AND (? IS NULL OR project_id = ?) ORDER BY at, path',
    range.from, range.to, project?.id ?? null, project?.id ?? null,
  ).map((a) => ({
    at: new Date(a.at).toISOString(),
    project: names.get(a.project_id) ?? '',
    session_id: a.session_id,
    path: a.path,
    language: a.language,
    kind: a.kind,
  }));
}

export function exportJson(db: Db, range: Range, opts: StatsOptions): string {
  const { daily, languages, projects, period } = codingStats(db, range, opts);
  const data = {
    format: 'devtally-export',
    version: 1,
    exported_at: new Date().toISOString(),
    period,
    projects,
    sessions: sessionHistory(db, range, { project: opts.project }) satisfies object[],
    activity: activityRows(db, range, opts.project),
    daily,
    languages,
  };
  return `${JSON.stringify(data, null, 2)}\n`;
}

const COLUMNS: Record<Dataset, string[]> = {
  sessions: [
    'id', 'project', 'status', 'started_at', 'ended_at', 'duration_seconds', 'active_seconds', 'files_changed',
    'languages', 'branch', 'source', 'mode', 'note', 'end_reason',
  ],
  activity: ['at', 'project', 'session_id', 'path', 'language', 'kind'],
  daily: ['date', 'active_seconds', 'commits'],
  languages: ['language', 'active_seconds', 'percent', 'files_changed', 'lines_added', 'lines_deleted'],
  projects: [
    'id', 'name', 'path', 'active_seconds', 'sessions', 'files_changed', 'commits', 'lines_added', 'lines_deleted',
  ],
};

/** RFC 4180. The header row is written even when there is no data. */
export function toCsv(columns: string[], rows: Row[]): string {
  const cell = (value: Row[string] | undefined) => {
    const text = Array.isArray(value) ? value.join('; ') : String(value ?? '');
    return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
  };
  return [columns, ...rows.map((r) => columns.map((c) => r[c]))].map((r) => `${r.map(cell).join(',')}\r\n`).join('');
}

export function exportCsv(db: Db, dataset: Dataset, range: Range, opts: StatsOptions): string {
  const rows = (): object[] => {
    if (dataset === 'sessions') return sessionHistory(db, range, { project: opts.project });
    if (dataset === 'activity') return activityRows(db, range, opts.project);
    return codingStats(db, range, opts)[dataset];
  };
  return toCsv(COLUMNS[dataset], rows() as Row[]);
}
