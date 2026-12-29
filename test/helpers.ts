import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

export const CLI = resolve('dist/cli.js');
export const EMAIL = 'dev@example.com';

export const AGENT_ENV = ['CLAUDE_PROJECT_DIR', 'CLAUDECODE', 'CODEX_THREAD_ID', 'CODEX_SESSION_ID', 'CODEX_CI', 'CODEX_SANDBOX'];

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** A throwaway directory with an isolated DevTally home and git configuration. */
export function sandbox() {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'devtally-test-')));
  const home = join(root, 'home');
  const gitConfig = join(root, 'gitconfig');
  mkdirSync(home);
  writeFileSync(gitConfig, `[user]\n\tname = Dev\n\temail = ${EMAIL}\n[init]\n\tdefaultBranch = main\n`);
  writeFileSync(join(home, 'config.json'), JSON.stringify({ scanIntervalSeconds: 1 }));
  const env = {
    ...process.env, DEVTALLY_HOME: home, GIT_CONFIG_GLOBAL: gitConfig, GIT_CONFIG_NOSYSTEM: '1', NO_COLOR: '1',
    CLAUDE_CONFIG_DIR: join(root, 'claude'), CODEX_HOME: join(root, 'codex'),
  };
  // Set when the tests run inside an agent.
  for (const key of AGENT_ENV) delete (env as NodeJS.ProcessEnv)[key];

  const dir = (name: string) => {
    const path = join(root, name);
    mkdirSync(path, { recursive: true });
    return path;
  };
  const write = (base: string, file: string, content: string) => {
    mkdirSync(dirname(join(base, file)), { recursive: true });
    writeFileSync(join(base, file), content);
  };
  const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, env, stdio: 'pipe' }).toString();
  const commit = (cwd: string, message: string, at: number, email = EMAIL) => {
    const date = new Date(at).toISOString();
    git(cwd, 'add', '-A');
    execFileSync('git', ['-c', `user.email=${email}`, 'commit', '-q', '--allow-empty', '-m', message], {
      cwd, stdio: 'pipe', env: { ...env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date },
    });
  };
  const run = (cwd: string, ...args: string[]) => {
    const r = spawnSync(process.execPath, [CLI, ...args], { cwd, env, encoding: 'utf8' });
    return { code: r.status, stdout: r.stdout, stderr: r.stderr };
  };
  const json = (cwd: string, ...args: string[]) => {
    const r = run(cwd, ...args);
    if (r.code !== 0) throw new Error(`devtally ${args.join(' ')} failed: ${r.stderr}`);
    return JSON.parse(r.stdout);
  };
  /** Retries, because Windows keeps the directory locked until a stopping watcher has exited. */
  const cleanup = async () => {
    for (let attempt = 1; ; attempt++) {
      try {
        return rmSync(root, { recursive: true, force: true });
      } catch (e) {
        if (attempt === 75) throw e;
        await sleep(200);
      }
    }
  };
  return { root, home, env, dir, write, git, commit, run, json, cleanup };
}

/** Points in-process code at the sandbox. */
export function useSandboxEnv(box: ReturnType<typeof sandbox>) {
  for (const key of AGENT_ENV) delete process.env[key];
  for (const key of ['DEVTALLY_HOME', 'GIT_CONFIG_GLOBAL', 'GIT_CONFIG_NOSYSTEM', 'NO_COLOR', 'CLAUDE_CONFIG_DIR', 'CODEX_HOME'] as const) {
    process.env[key] = box.env[key];
  }
}
