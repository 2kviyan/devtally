import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { zstdCompressSync } from 'node:zlib';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { all, openDb, type Db } from '../src/db.js';
import { parseDate } from '../src/time.js';
import { callingAgent, parseClaude, parseCodex, syncUsage, type Usage } from '../src/usage.js';
import { buildAll, buildWrapped, compact, defaultYear, modelName, personality, renderWrapped, writePage } from '../src/wrapped.js';
import { sandbox, useSandboxEnv } from './helpers.js';

const HOUR = 3_600_000;
const iso = (date: string, hour: number) => new Date(parseDate(date) + hour * HOUR).toISOString();

const claude = (id: string, timestamp: string, output: number, over: { model?: string; cwd?: string } = {}) =>
  JSON.stringify({
    type: 'assistant', timestamp, cwd: over.cwd ?? '/work/app',
    message: {
      id, model: over.model ?? 'claude-opus-5-6', content: [{ type: 'text', text: 'private words' }],
      usage: { input_tokens: 10, cache_read_input_tokens: 1000, cache_creation_input_tokens: 100, output_tokens: output },
    },
  });
const codexUsage = (input: number, cached: number, output: number) => ({
  input_tokens: input, cached_input_tokens: cached, cache_write_input_tokens: 0, output_tokens: output,
});
const codex = (type: string, payload: object, timestamp = iso('2026-03-10', 9)) => JSON.stringify({ type, timestamp, payload });
const tokenCount = (total: number, last: ReturnType<typeof codexUsage>) =>
  codex('event_msg', { type: 'token_count', info: { total_token_usage: codexUsage(total, 0, 0), last_token_usage: last } });

describe('parseClaude', () => {
  it('reads responses and skips everything else', () => {
    const rows = [...parseClaude([
      '', 'not json "usage"',
      JSON.stringify({ type: 'user', cwd: '/work/app', message: { content: 'talks about "usage"' } }),
      claude('a', iso('2026-03-10', 9), 5),
      claude('b', iso('2026-03-10', 9), 5, { model: '<synthetic>' }),
    ])];
    expect(rows).toEqual([{
      id: 'claude:a', at: parseDate('2026-03-10') + 9 * HOUR, agent: 'Claude Code', model: 'claude-opus-5-6',
      project: '/work/app', input: 10, cache_read: 1000, cache_write: 100, output: 5,
    }]);
  });
});

describe('parseCodex', () => {
  const meta = codex('session_meta', { id: 's1', cwd: '/work/app' });
  const turn = codex('turn_context', { model: 'gpt-6-luna' });
  it('separates cached input and ignores repeated and empty events', () => {
    const rows = [...parseCodex([
      meta, tokenCount(0, codexUsage(0, 0, 0)), turn,
      tokenCount(100, codexUsage(100, 80, 7)), tokenCount(100, codexUsage(100, 80, 7)), tokenCount(150, codexUsage(50, 0, 1)),
    ])];
    expect(rows.map((r) => [r.model, r.input, r.cache_read, r.output])).toEqual([['gpt-6-luna', 20, 80, 7], ['gpt-6-luna', 50, 0, 1]]);
  });
  it('does not count a response twice when both formats are present', () => {
    const record = (id: string) => codex('token_usage_record', { response_id: id, usage: codexUsage(100, 80, 7) });
    const last = codexUsage(100, 80, 7);
    const rows = [...parseCodex([meta, turn, tokenCount(50, last), record('r1'), tokenCount(150, last), record('r2'), tokenCount(250, last)])];
    expect(rows.map((r) => r.id)).toEqual(['codex:s1:50', 'codex:r1', 'codex:r2']);
  });
});

it('formats names and numbers', () => {
  expect(['claude-opus-5-6', 'claude-haiku-5-5-20261001', 'gpt-6-luna', 'gpt-5.2-codex', 'claude-opus-5-6[1m]'].map(modelName)).toEqual([
    'Claude Opus 5.6', 'Claude Haiku 5.5', 'GPT-6 Luna', 'GPT-5.2 Codex', 'Claude Opus 5.6',
  ]);
  expect([0, 999, 1000, 950_000, 999_960, 1_550_000_000, 2e12].map(compact)).toEqual(['0', '999', '1K', '950K', '1M', '1.6B', '2T']);
});

it('picks a coding type', () => {
  const at = (h: number) => Array.from({ length: 24 }, (_, i) => (i === h ? 1 : 0));
  expect([23, 3, 6, 10, 14, 19].map((h) => personality(at(h), 0)?.title)).toEqual([
    'Night Owl', 'Night Owl', 'Early Bird', 'Morning Sprinter', 'Afternoon Engine', 'Evening Builder',
  ]);
  expect(personality(at(10), 0.5)?.title).toBe('Weekend Warrior');
  expect(personality(Array(24).fill(0), 0)).toBeNull();
});

it('shows the finished year in January', () => {
  expect([defaultYear(parseDate('2027-01-31')), defaultYear(parseDate('2027-02-01'))]).toEqual([2026, 2027]);
});

describe('wrapped', () => {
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
  const NOW = parseDate('2026-12-29') + 12 * HOUR;

  it('counts each response once and keeps counts after the logs are deleted', () => {
    const lines = [claude('a', iso('2026-03-10', 9), 5), claude('a', iso('2026-03-10', 9), 40)];
    box.write(box.root, 'claude/projects/p/one.jsonl', lines.join('\n'));
    box.write(box.root, 'claude/projects/p/s/subagents/resumed.jsonl', [...lines, claude('b', iso('2026-03-11', 9), 1)].join('\n'));
    syncUsage(db);
    rmSync(join(box.root, 'claude'), { recursive: true });
    const w = buildWrapped(db, 2026, 'Claude Code', NOW);
    expect(w.tokens).toEqual({
      total: 2 * 1110 + 41, input: 20, cache_read: 2000, cache_write: 200, output: 41, cached_percent: 88.5, responses: 2,
    });
  });

  it('picks up new lines in a log it has already read', () => {
    box.write(box.root, 'claude/projects/p/one.jsonl', claude('a', iso('2026-03-10', 9), 5));
    syncUsage(db);
    box.write(box.root, 'claude/projects/p/one.jsonl', `${claude('a', iso('2026-03-10', 9), 5)}\n${claude('b', iso('2026-03-10', 9), 5)}`);
    syncUsage(db);
    expect(all<Usage>(db, 'SELECT * FROM token_usage')).toHaveLength(2);
  });

  it('gives each agent its own Wrapped, with git and without any setup', () => {
    const repo = box.dir('my-app');
    box.git(repo, 'init', '-q');
    box.write(repo, 'src/a.ts', '1\n2\n');
    box.write(repo, 'README.md', '1\n2\n3\n4\n5\n');
    box.commit(repo, 'With Claude', parseDate('2026-03-11') + 9 * HOUR);
    box.write(repo, 'src/b.py', '1\n');
    box.commit(repo, 'With Codex', parseDate('2026-03-12') + 9 * HOUR);
    box.commit(repo, 'From another folder', parseDate('2026-03-10') + 9 * HOUR);
    box.commit(repo, 'By hand', parseDate('2026-03-20') + 9 * HOUR);
    box.write(box.root, 'claude/projects/p/one.jsonl', [
      claude('a', iso('2026-03-10', 23), 5, { cwd: '/elsewhere' }),
      claude('b', iso('2026-03-11', 23), 900, { cwd: repo }),
      claude('old', iso('2025-12-31', 23), 5, { cwd: repo }),
    ].join('\n'));
    box.write(box.root, 'codex/sessions/2026/03/12/r.jsonl', [
      codex('session_meta', { id: 's', cwd: repo }), codex('turn_context', { model: 'gpt-6-luna' }),
      codex('token_usage_record', { response_id: 'r', usage: codexUsage(10, 0, 1) }, iso('2026-03-12', 10)),
    ].join('\n'));
    const [a, b, ...rest] = buildAll(db, 2026, undefined, NOW);
    expect(rest).toEqual([]);
    expect(a).toMatchObject({
      agent: 'Claude Code', since: '2026-03-10', active_days: 2, longest_streak_days: 2, commits: 2, lines_added: 7,
      languages: [{ name: 'TypeScript', lines_added: 2 }], models: [{ name: 'Claude Opus 5.6', percent: 100 }],
      busiest_day: { date: '2026-03-11' }, personality: { title: 'Night Owl' }, tokens: { responses: 2, total: 2 * 1110 + 905 },
      days: [{ date: '2026-03-10', commits: 1 }, { date: '2026-03-11', commits: 1 }],
    });
    expect(b).toMatchObject({
      agent: 'Codex', since: '2026-03-12', active_days: 1, commits: 1, lines_added: 1,
      languages: [{ name: 'Python' }], models: [{ name: 'GPT-6 Luna', percent: 100 }], projects: [{ name: 'my-app' }],
      personality: { title: 'Morning Sprinter' }, tokens: { responses: 1, total: 11 }, days: [{ date: '2026-03-12', tokens: 11, commits: 1 }],
    });
    expect(renderWrapped(b!)).toContain('Your 2026 with Codex');
    expect([a!, b!].map((w) => writePage(w))).toEqual([join(box.home, 'wrapped-claude-2026.html'), join(box.home, 'wrapped-codex-2026.html')]);
    expect(buildAll(db, 2026, 'Codex', NOW)).toEqual([b]);
    expect(buildAll(db, 2025, undefined, NOW)).toMatchObject([{ agent: 'Claude Code', active_days: 1, tokens: { responses: 1 } }]);
  });

  it('reads the logs that Codex has compressed, and counts them once', () => {
    const log = [codex('session_meta', { id: 's', cwd: '/work/app' }), codex('token_usage_record', { response_id: 'r', model: 'gpt-6-luna', usage: codexUsage(100, 80, 7) })].join('\n');
    const file = 'codex/sessions/2026/03/10/rollout.jsonl';
    box.write(box.root, file, log);
    syncUsage(db);
    rmSync(join(box.root, file));
    writeFileSync(join(box.root, `${file}.zst`), zstdCompressSync(log));
    writeFileSync(join(box.root, 'codex/sessions/2026/03/10/partial.jsonl.zst'), zstdCompressSync(log).subarray(0, 20));
    expect(buildWrapped(db, 2026, 'Codex', NOW).tokens).toMatchObject({ total: 107, responses: 1 });
    db.exec('DELETE FROM token_usage; DELETE FROM usage_files');
    expect(buildWrapped(db, 2026, 'Codex', NOW).tokens).toMatchObject({ total: 107, responses: 1 });
  });

  it('recognizes the agent that runs the command', () => {
    expect([{ CLAUDECODE: '1' }, { CODEX_THREAD_ID: 'x' }, { CLAUDECODE: '1', CODEX_CI: '1' }, {}].map((env) => callingAgent(env))).toEqual([
      'Claude Code', 'Codex', null, null,
    ]);
  });

  it('writes a page that cannot be broken by a project name, and stores no conversation', () => {
    box.write(box.root, 'claude/projects/p/one.jsonl', claude('a', iso('2026-03-10', 9), 5, { cwd: '/work/$&<script>' }));
    const html = readFileSync(writePage(buildWrapped(db, 2026, 'Claude Code', NOW)), 'utf8');
    const data = /const W = (.*);/.exec(html)![1]!;
    expect(data).not.toContain('<');
    expect(JSON.parse(data).projects[0].name).toBe('$&<script>');
    expect(html).not.toContain('https://');
    db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    expect(readFileSync(join(box.home, 'devtally.db'), 'latin1')).not.toContain('private words');
  });

  it('handles a year without data', () => {
    expect(buildAll(db, 2026, undefined, NOW)).toMatchObject([{ agent: null, has_data: false, since: null, busiest_day: null, personality: null }]);
  });
});
