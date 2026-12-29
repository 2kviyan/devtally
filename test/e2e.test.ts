import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sandbox, sleep } from './helpers.js';

/** Runs the built program the way users and agents do: as separate processes. */
const box = sandbox();
let repo: string;

async function until(check: () => boolean, message: string) {
  for (let i = 0; i < 100; i++) {
    if (check()) return;
    await sleep(100);
  }
  throw new Error(`Timed out: ${message}`);
}

function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

beforeAll(() => {
  repo = box.dir('demo');
  box.git(repo, 'init', '-q');
  box.write(repo, '.gitignore', 'secret/\n');
  box.write(repo, 'src/index.ts', 'export {};\n');
  box.commit(repo, 'Initial commit', Date.now() - 1000);
  box.run(repo, 'init');
});
afterAll(async () => {
  box.run(repo, 'stop', '--all');
  await box.cleanup();
});

describe('cli', () => {
  it('shows the Wrapped without a command', () => {
    const year = String(new Date().getFullYear()); // in January the default is last year
    const r = box.run(repo, '--year', year);
    expect(r).toMatchObject({ code: 0, stderr: '' });
    expect(r.stdout).toMatch(/Your \d{4} in code[\s\S]*Commits +1 /);
    expect(existsSync(r.stdout.split('Share it: ')[1]!.trim())).toBe(true);
    expect(box.run(repo).code).toBe(0);
    expect(box.run(repo, '--year', '1999').code).toBe(1);
  });

  it('shows help and fails on unknown commands', () => {
    const help = box.run(repo, '--help');
    expect(help.code).toBe(0);
    for (const name of ['wrapped', 'init', 'start', 'stop', 'status', 'stats', 'report', 'projects', 'export', 'mcp']) {
      expect(help.stdout).toContain(`\n  ${name} `);
    }
    expect(help.stdout).not.toContain('watch-session');
    expect(box.run(repo, 'nonsense').code).toBe(1);
  });

  it('init registers the git root and detects languages', () => {
    const result = box.json(join(repo, 'src'), 'init', '--json');
    expect(result).toMatchObject({ created: false, git: true, project: { name: 'demo', path: repo } });
    expect(result.languages[0].language).toBe('TypeScript');
  });

  it('watches real file changes in the background until stopped', async () => {
    expect(box.json(repo, 'start', '--json', '--note', 'e2e')).toMatchObject({ started: true, session: { note: 'e2e', branch: 'main' } });
    expect(box.json(repo, 'start', '--json').started).toBe(false);

    const status = () => box.json(repo, 'status', '--json').active_sessions[0];
    const pid = status().watcher_pid;
    expect(status().watcher).toBe('running');
    expect(processAlive(pid)).toBe(true);

    box.write(repo, 'src/new.py', 'print("top secret")\n');
    box.write(repo, 'secret/key.ts', 'ignored');
    await until(() => status().files_changed >= 1, 'watcher records the new file');
    box.write(repo, 'src/late.go', 'package main\n'); // left for the final scan

    const { stopped } = box.json(repo, 'stop', '--json');
    expect(stopped).toMatchObject([{ status: 'ended', end_reason: 'stopped', files_changed: 2 }]);
    expect(stopped[0].languages.sort()).toEqual(['Go', 'Python']);
    await until(() => !processAlive(pid), 'watcher exits');
    expect(box.run(repo, 'status').stdout).toContain('Not tracking');
  });

  it('stores file names but never contents', () => {
    const files = ['devtally.db', 'devtally.db-wal'].map((f) => join(box.home, f)).filter((f) => existsSync(f));
    const raw = files.map((f) => readFileSync(f, 'latin1')).join('');
    expect(raw).toContain('new.py');
    expect(raw).not.toContain('top secret');
    expect(raw).not.toContain('key.ts');
  });

  it('stats, report and projects show the recorded data', () => {
    expect(box.json(repo, 'stats', '--json', '--days', '2')).toMatchObject({ sessions: 1, git: { commits: 1, lines_added: 2 } });
    const text = box.run(repo, 'stats', '--days', '2');
    expect(text.stderr).toBe('');
    expect(text.stdout).toContain('Commits        1');
    expect(box.run(repo, 'stats', '--heatmap').stdout).toContain('Mon');
    for (const kind of ['daily', 'weekly']) expect(box.run(repo, 'report', kind).stdout).toMatch(/report: /);
    const file = join(box.root, 'report.md');
    expect(box.run(repo, 'report', 'daily', '-f', 'markdown', '-o', file).code).toBe(0);
    expect(readFileSync(file, 'utf8')).toMatch(/^# Daily report/);
    expect(box.json(repo, 'projects', '--json').projects).toMatchObject([{ name: 'demo', sessions: 1, commits: 1, tracking: false }]);
  });

  it('exports JSON and every CSV table', () => {
    expect(box.json(repo, 'export').activity).toHaveLength(2);
    for (const type of ['sessions', 'activity', 'daily', 'languages', 'projects']) {
      const { code, stdout } = box.run(repo, 'export', '-f', 'csv', '-t', type);
      expect(code).toBe(0);
      expect(stdout.trimEnd().split('\r\n').length).toBeGreaterThan(1);
    }
  });

  it('reports user errors without a stack trace', () => {
    const r = box.run(repo, 'stats', '--project', 'nope');
    expect(r).toMatchObject({ code: 1, stdout: '', stderr: 'error: Unknown project "nope". Known projects: demo.\n' });
    expect(box.run(repo, 'projects', 'remove', 'demo').code).toBe(1);
  });
});
