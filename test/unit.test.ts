import { describe, expect, it } from 'vitest';
import { clip, languageStats, sessionSegments, streaks, unionLength } from '../src/analytics.js';
import type { Session } from '../src/db.js';
import { toCsv } from '../src/export.js';
import { parseLog } from '../src/git.js';
import { detectLanguage } from '../src/languages.js';
import { bar, heatmap, sparkline } from '../src/render.js';
import { diffSnapshots, modifiedSince } from '../src/scan.js';
import { dateKey, formatDuration, parseDate, periodRange, resolveRange, startOfDay, startOfWeek } from '../src/time.js';

const MIN = 60_000;
const session = (over: Partial<Session> = {}): Session => ({
  id: 1, project_id: 1, started_at: 0, ended_at: 100 * MIN, last_seen_at: 0, mode: 'watch', source: 'cli',
  note: null, branch: null, end_reason: null, watcher_pid: null, ...over,
});

describe('detectLanguage', () => {
  it.each([
    ['src/app.tsx', 'TypeScript'],
    ['a/b/Main.PY', 'Python'],
    ['Dockerfile', 'Docker'],
    ['dockerfile.prod', 'Docker'],
    ['CMakeLists.txt', 'CMake'],
    ['go.mod', 'Go'],
    ['package.json', 'JSON'],
    ['package-lock.json', null],
    ['.gitignore', null],
    ['.ts', null],
    ['photo.png', null],
    ['LICENSE', null],
  ])('%s -> %s', (path, language) => expect(detectLanguage(path)).toBe(language));
});

describe('time', () => {
  it('starts weeks on Monday', () => {
    expect(dateKey(startOfWeek(parseDate('2026-03-01')))).toBe('2026-02-23'); // Sunday
    expect(dateKey(startOfWeek(parseDate('2026-03-02')))).toBe('2026-03-02'); // Monday
  });
  it('rejects malformed and impossible dates', () => {
    for (const bad of ['2026-02-30', '2026-1-1', 'yesterday']) expect(() => parseDate(bad)).toThrow(/Invalid date/);
  });
  it('makes the end date inclusive', () => {
    const r = resolveRange({ from: '2026-03-01', to: '2026-03-01' }, 'week');
    expect(r.to).toBe(startOfDay(r.from, 1));
  });
  it('rejects reversed ranges and unknown periods', () => {
    expect(() => resolveRange({ from: '2026-03-02', to: '2026-03-01' }, 'week')).toThrow(/start date/);
    expect(() => resolveRange({ period: 'decade' }, 'week')).toThrow(/Unknown period/);
  });
  it('last-week is directly before this week', () => {
    expect(periodRange('last-week').to).toBe(periodRange('week').from);
  });
  it('formats durations', () => {
    expect([0, 59, 60, 3599, 3600, 7500].map(formatDuration)).toEqual(['0s', '59s', '1m', '1h 00m', '1h 00m', '2h 05m']);
  });
});

describe('sessionSegments', () => {
  it('counts gaps up to the idle limit and drops longer ones', () => {
    const events = [10, 20, 60, 70].map((m) => ({ at: m * MIN, language: 'Go' }));
    const segments = sessionSegments(session({ ended_at: 75 * MIN }), events, 15 * MIN, 0);
    // 0-10, 10-20, (40 minute gap), 60-70, 70-75
    expect(unionLength(segments)).toBe(35 * MIN);
  });
  it('credits nothing to a long session without activity', () => {
    expect(sessionSegments(session(), [], 15 * MIN, 0)).toEqual([]);
  });
  it('counts all of a manual session', () => {
    expect(unionLength(sessionSegments(session({ mode: 'manual' }), [], 15 * MIN, 0))).toBe(100 * MIN);
  });
  it('measures a running session up to now', () => {
    expect(unionLength(sessionSegments(session({ ended_at: null }), [], 15 * MIN, 5 * MIN))).toBe(5 * MIN);
  });
});

describe('spans', () => {
  it('counts overlapping time once', () => {
    expect(unionLength([{ start: 5, end: 10 }, { start: 0, end: 7 }, { start: 1, end: 2 }, { start: 20, end: 21 }])).toBe(11);
  });
  it('clips to a range', () => {
    expect(clip([{ start: 0, end: 10 }, { start: 20, end: 30 }], { from: 5, to: 20 })).toEqual([{ start: 5, end: 10 }]);
  });
});

it('splits time between languages changed together', () => {
  const stats = languageStats(
    [{ start: 0, end: 10_000, projectId: 1, languages: ['Go', 'SQL'] }, { start: 10_000, end: 20_000, projectId: 1, languages: ['Go'] }],
    [], [],
  );
  expect(stats.map((s) => [s.language, s.active_seconds, s.percent])).toEqual([['Go', 15, 75], ['SQL', 5, 25]]);
});

it('computes streaks', () => {
  const now = parseDate('2026-03-10');
  const days = new Set(['2026-03-09', '2026-03-08', '2026-03-01', '2026-02-28', '2026-02-27']);
  expect(streaks(days, now)).toEqual({ current: 2, longest: 3 });
  expect(streaks(new Set(['2026-03-01']), now)).toEqual({ current: 0, longest: 1 });
  expect(streaks(new Set(), now)).toEqual({ current: 0, longest: 0 });
});

describe('snapshots', () => {
  const before = new Map([['a.ts', { mtime: 1, size: 1 }], ['b.py', { mtime: 1, size: 1 }], ['c.go', { mtime: 1, size: 1 }]]);
  it('finds created, modified and deleted files', () => {
    const after = new Map([['a.ts', { mtime: 1, size: 1 }], ['b.py', { mtime: 15, size: 2 }], ['d.rs', { mtime: 2, size: 1 }]]);
    expect(diffSnapshots(before, after, 10, 20)).toEqual([
      { at: 15, path: 'b.py', language: 'Python', kind: 'modified' },
      { at: 20, path: 'd.rs', language: 'Rust', kind: 'created' }, // old timestamp preserved by a copy
      { at: 20, path: 'c.go', language: 'Go', kind: 'deleted' },
    ]);
  });
  it('ignores timestamps outside the window', () => {
    const files = new Map([['old', { mtime: 5, size: 1 }], ['new', { mtime: 15, size: 1 }], ['future', { mtime: 99, size: 1 }]]);
    expect(modifiedSince(files, 10, 20).map((c) => c.path)).toEqual(['new']);
  });
});

it('parses git log output, including binary files', () => {
  const [commit] = parseLog('\x1eabc\x1f100\x1fDev@Example.com\x1fAdd things\n\n3\t1\tsrc/a b.ts\n-\t-\tlogo.png\n');
  expect(commit).toEqual({
    hash: 'abc', at: 100_000, email: 'dev@example.com', subject: 'Add things',
    files: [
      { path: 'src/a b.ts', language: 'TypeScript', added: 3, deleted: 1 },
      { path: 'logo.png', language: null, added: 0, deleted: 0 },
    ],
  });
});

it('quotes CSV cells', () => {
  expect(toCsv(['a', 'b', 'c'], [{ a: 'x,"y"', b: null, c: ['1', '2'] }])).toBe('a,b,c\r\n"x,""y""",,1; 2\r\n');
});

it('draws charts', () => {
  expect(bar(1, 2, 4)).toBe('██  ');
  expect(bar(0, 0, 3)).toBe('   ');
  expect(sparkline([0, 1, 8])).toBe('·▁█');
  const grid = heatmap([{ date: '2026-03-02', active_seconds: 100, commits: 0 }, { date: '2026-03-03', active_seconds: 0, commits: 0 }]);
  expect(grid.split('\n').slice(0, 3)).toEqual(['  Mon █', '  Tue ·', '  Wed']);
});
