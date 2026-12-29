import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildReport, codingStats, productivityTrends, sessionHistory } from '../src/analytics.js';
import { loadConfig } from '../src/config.js';
import { all, openDb, type Activity, type Db, type Project } from '../src/db.js';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { exportCsv, exportJson } from '../src/export.js';
import { findProjectAt, initProject, listProjects, removeProject, resolveProject } from '../src/projects.js';
import { renderMarkdown, renderReport } from '../src/render.js';
import { openSession, startSession, stopSession } from '../src/sessions.js';
import { parseDate, periodRange } from '../src/time.js';
import { sandbox, useSandboxEnv } from './helpers.js';

const MIN = 60_000;
const HOUR = 60 * MIN;
/** Wednesday 11 March 2026, 18:00 local time. */
const NOW = parseDate('2026-03-11') + 18 * HOUR;

let box: ReturnType<typeof sandbox>;
let db: Db;

beforeEach(() => {
  box = sandbox();
  useSandboxEnv(box);
  db = openDb();
});
afterEach(async () => {
  db.close();
  await box.cleanup();
});

/** Inserts a session with a file change every ten minutes. */
function record(project: Project, start: number, minutes: number, file = 'a.ts', language = 'TypeScript') {
  const { lastInsertRowid } = db
    .prepare(
      `INSERT INTO sessions (project_id, started_at, ended_at, last_seen_at, mode, source, end_reason)
       VALUES (?, ?, ?, ?, 'watch', 'cli', 'stopped')`,
    )
    .run(project.id, start, start + minutes * MIN, start + minutes * MIN);
  const insert = db.prepare("INSERT INTO activity VALUES (?, ?, ?, ?, ?, 'modified')");
  for (let m = 10; m <= minutes; m += 10) insert.run(lastInsertRowid, project.id, start + m * MIN, file, language);
}

describe('projects', () => {
  it('registers once and finds the innermost project', () => {
    const outer = initProject(db, box.dir('outer')).project;
    const inner = initProject(db, box.dir('outer/packages/inner')).project;
    expect(initProject(db, box.dir('outer')).created).toBe(false);
    expect(findProjectAt(db, box.dir('outer/packages/inner/src'))?.id).toBe(inner.id);
    expect(findProjectAt(db, box.dir('outer/packages'))?.id).toBe(outer.id);
    expect(findProjectAt(db, box.root)).toBeUndefined();
  });
  it('resolves names, ids and paths and rejects ambiguity', () => {
    const a = initProject(db, box.dir('x/app')).project;
    const b = initProject(db, box.dir('y/app')).project;
    expect(resolveProject(db, String(a.id)).id).toBe(a.id);
    expect(resolveProject(db, b.path).id).toBe(b.id);
    expect(() => resolveProject(db, 'app')).toThrow(/Several projects/);
    expect(() => resolveProject(db, 'nope')).toThrow(/Unknown project/);
  });
  it('rejects missing directories', () => {
    expect(() => initProject(db, join(box.root, 'missing'))).toThrow(/not found/);
  });
  it('removes all history with a project', () => {
    const p = initProject(db, box.dir('p')).project;
    record(p, NOW - HOUR, 30);
    removeProject(db, p.id);
    expect(listProjects(db)).toEqual([]);
    expect(all(db, 'SELECT * FROM sessions')).toEqual([]);
    expect(all(db, 'SELECT * FROM activity')).toEqual([]);
  });
});

describe('sessions', () => {
  it('allows one open session per project and records edits at stop', () => {
    const p = initProject(db, box.dir('p')).project;
    const config = loadConfig();
    const first = startSession(db, p, config, { mode: 'manual', source: 'cli' });
    const second = startSession(db, p, config, { mode: 'manual', source: 'cli' });
    expect([first.created, second.created]).toEqual([true, false]);
    expect(second.session.id).toBe(first.session.id);

    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 30);
    box.write(p.path, 'src/main.py', 'print(1)');
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 30);
    expect(stopSession(db, p, config)?.end_reason).toBe('stopped');
    expect(all<Activity>(db, 'SELECT * FROM activity')).toMatchObject([{ path: 'src/main.py', language: 'Python' }]);
    expect(stopSession(db, p, config)).toBeUndefined();
  });

  it('ends an abandoned session at the last watcher report', () => {
    const p = initProject(db, box.dir('p')).project;
    const config = loadConfig();
    const { session } = startSession(db, p, config, { mode: 'watch', source: 'cli' });
    const lastSeen = session.started_at - 5 * HOUR;
    db.prepare('UPDATE sessions SET started_at = ?, last_seen_at = ?').run(lastSeen - HOUR, lastSeen);
    const next = startSession(db, p, config, { mode: 'watch', source: 'cli' });
    expect(next.created).toBe(true);
    expect(all(db, 'SELECT ended_at, end_reason FROM sessions WHERE id = ?', session.id)).toMatchObject([
      { ended_at: lastSeen, end_reason: 'watcher-lost' },
    ]);
    expect(openSession(db, p.id)?.id).toBe(next.session.id);
  });
});

describe('statistics', () => {
  it('combines tracked time and git history', () => {
    const path = box.dir('app');
    box.git(path, 'init', '-q');
    box.write(path, 'a.ts', 'one\ntwo\nthree\n');
    box.commit(path, 'Mine', NOW - 2 * HOUR);
    box.write(path, 'b.py', 'x\n');
    box.commit(path, 'Theirs', NOW - HOUR, 'other@example.com');
    box.commit(path, 'Old', NOW - 60 * 24 * HOUR);
    const p = initProject(db, path).project;
    record(p, parseDate('2026-03-10') + 23.5 * HOUR, 60); // crosses midnight
    record(p, parseDate('2026-03-11') + 10 * HOUR, 40, 'b.py', 'Python');

    const week = periodRange('week', NOW);
    const s = codingStats(db, week, { now: NOW });
    expect(s.active_seconds).toBe(100 * 60);
    expect(s.sessions).toBe(2);
    expect(s.daily).toEqual([
      { date: '2026-03-09', active_seconds: 0, commits: 0 },
      { date: '2026-03-10', active_seconds: 1800, commits: 0 },
      { date: '2026-03-11', active_seconds: 4200, commits: 1 },
    ]);
    expect(s.git).toMatchObject({ commits: 1, lines_added: 3, lines_deleted: 0, projects_without_git: [] });
    expect(s.languages.map((l) => [l.language, l.active_seconds, l.lines_added])).toEqual([
      ['TypeScript', 3600, 3], ['Python', 2400, 0],
    ]);
    expect(s.by_hour[23]!.active_seconds).toBe(1800);
    expect(s.most_active_weekday).toBe('Wednesday');
    expect(codingStats(db, week, { now: NOW, allAuthors: true }).git.commits).toBe(2);
  });

  it('counts overlapping projects and shared repositories once in totals', () => {
    const repo = box.dir('mono');
    box.git(repo, 'init', '-q');
    box.write(repo, 'pkg/a.ts', '1\n2\n');
    box.write(repo, 'root.ts', '1\n');
    box.commit(repo, 'Both', NOW - HOUR);
    const outer = initProject(db, repo).project;
    const inner = initProject(db, join(repo, 'pkg')).project;
    record(outer, NOW - 3 * HOUR, 60);
    record(inner, NOW - 3 * HOUR, 60);
    const s = codingStats(db, periodRange('today', NOW), { now: NOW });
    expect(s.active_seconds).toBe(3600);
    expect(s.git).toMatchObject({ commits: 1, lines_added: 3 });
    expect(s.projects.map((p) => [p.name, p.active_seconds, p.lines_added]).sort()).toEqual([
      ['mono', 3600, 3], ['pkg', 3600, 2],
    ]);
  });

  it('handles projects without git, commits or data', () => {
    const plain = initProject(db, box.dir('plain')).project;
    const empty = box.dir('empty');
    box.git(empty, 'init', '-q');
    initProject(db, empty);
    const s = codingStats(db, periodRange('all', NOW), { now: NOW });
    expect(s.git).toMatchObject({ commits: 0, projects_without_git: ['plain'] });
    expect(s).toMatchObject({ active_seconds: 0, most_active_hour: null, daily: [] });
    expect(codingStats(db, periodRange('week', NOW), { now: NOW, project: plain }).projects).toHaveLength(1);
  });

  it('computes trends', () => {
    const p = initProject(db, box.dir('p')).project;
    record(p, parseDate('2026-03-11') + 9 * HOUR, 60);
    record(p, parseDate('2026-03-10') + 9 * HOUR, 60);
    record(p, parseDate('2026-03-03') + 9 * HOUR, 60);
    const t = productivityTrends(db, 7, { now: NOW });
    expect(t).toMatchObject({ direction: 'up', current_streak_days: 2, longest_streak_days: 2, most_active_hour: 9 });
    expect(t.comparison.active_seconds).toEqual({ current: 7200, previous: 3600, change_percent: 100 });
    expect(t.daily).toHaveLength(7);
    expect(t.daily.at(-1)!.average_7d_seconds).toBe(Math.round(7200 / 7));
  });

  it('compares an unfinished week with the same part of the last one', () => {
    const p = initProject(db, box.dir('p')).project;
    record(p, parseDate('2026-03-03') + 9 * HOUR, 60); // last Tuesday
    record(p, parseDate('2026-03-06') + 9 * HOUR, 60); // last Friday, after "now"
    const report = buildReport(db, 'weekly', NOW, { now: NOW });
    expect(report.partial).toBe(true);
    expect(report.comparison.active_seconds.previous).toBe(3600);
    const last = buildReport(db, 'weekly', parseDate('2026-03-05'), { now: NOW });
    expect(last).toMatchObject({ partial: false, active_seconds: 7200, sessions: 2 });
    expect(last.daily).toHaveLength(7);
    expect(renderReport(last)).toContain('Weekly report: 2026-03-02 to 2026-03-08');
    expect(renderMarkdown(last)).toContain('| p | 2h 00m | 2 | 0 |');
  });

  it('lists sessions newest first, with a limit', () => {
    const p = initProject(db, box.dir('p')).project;
    record(p, NOW - 5 * HOUR, 30);
    record(p, NOW - 2 * HOUR, 60);
    const history = sessionHistory(db, periodRange('all', NOW), { now: NOW, limit: 1 });
    expect(history).toMatchObject([{ active_seconds: 3600, languages: ['TypeScript'], files_changed: 1 }]);
  });
});

it('exports JSON and CSV', () => {
  const p = initProject(db, box.dir('p'), 'My, "app"').project;
  record(p, NOW - 2 * HOUR, 30);
  const range = periodRange('all', NOW);
  const data = JSON.parse(exportJson(db, range, { now: NOW }));
  expect(data).toMatchObject({ format: 'devtally-export', version: 1 });
  expect([data.sessions.length, data.activity.length, data.daily.length]).toEqual([1, 3, 1]);
  const lines = exportCsv(db, 'activity', range, {}).trimEnd().split('\r\n');
  expect(lines).toHaveLength(4);
  expect(lines[1]).toContain('"My, ""app"""');
  expect(exportCsv(db, 'sessions', range, {}).split('\r\n')[1]).toContain(',1800,1800,1,TypeScript,');
});

it('reports invalid settings', () => {
  writeFileSync(join(box.home, 'config.json'), '{"idleMinutes": -1}');
  expect(() => loadConfig()).toThrow(/idleMinutes/);
  writeFileSync(join(box.home, 'config.json'), '{');
  expect(() => loadConfig()).toThrow(/not valid JSON/);
});
