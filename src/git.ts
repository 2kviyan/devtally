import { execFileSync } from 'node:child_process';
import type { Range } from './time.js';
import { detectLanguage } from './languages.js';

export interface FileChange {
  /** Path relative to the repository root. */
  path: string;
  language: string | null;
  added: number;
  deleted: number;
}

export interface Commit {
  hash: string;
  at: number;
  email: string;
  subject: string;
  files: FileChange[];
}

function cleanEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, GIT_OPTIONAL_LOCKS: '0', LC_ALL: 'C' };
  // Set inside git hooks; they would redirect our queries to the wrong repository.
  for (const key of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_PREFIX', 'GIT_COMMON_DIR']) delete env[key];
  return env;
}

/** Runs a read-only git command. Returns null if git is missing or the command fails. */
export function git(cwd: string, ...args: string[]): string | null {
  try {
    return execFileSync('git', ['-c', 'core.quotepath=false', '-c', 'log.showSignature=false', ...args], {
      cwd,
      env: cleanEnv(),
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      maxBuffer: 512 * 1024 * 1024,
      timeout: 60_000,
      windowsHide: true,
    });
  } catch {
    return null;
  }
}

export function gitRoot(cwd: string): string | null {
  return git(cwd, 'rev-parse', '--show-toplevel')?.trim() || null;
}

export function gitBranch(cwd: string): string | null {
  return git(cwd, 'branch', '--show-current')?.trim() || null;
}

export function gitEmail(cwd: string): string | null {
  return git(cwd, 'config', 'user.email')?.trim().toLowerCase() || null;
}

const RECORD = '\x1e';
const FIELD = '\x1f';

/**
 * Non-merge commits on local branches in the range, limited to `cwd`.
 * Returns null when `cwd` is not a readable git repository.
 */
export function commits(cwd: string, range: Pick<Range, 'from' | 'to'>, email: string | null): Commit[] | null {
  const prefix = git(cwd, 'rev-parse', '--show-prefix');
  if (prefix === null) return null;
  const hasHead = git(cwd, 'rev-parse', '--verify', '--quiet', 'HEAD') !== null;
  const args = ['log', '--branches', '--no-merges', '--no-renames', '--no-color', '--no-ext-diff', '--numstat'];
  if (hasHead) args.splice(1, 0, 'HEAD');
  args.push(`--format=${RECORD}%H${FIELD}%ct${FIELD}%ae${FIELD}%s`);
  // A pathspec drops empty commits, so only use one for projects inside a larger repository.
  const scope = prefix.trim() ? ['--', '.'] : [];
  const since = `${new Date(range.from - 1000).toISOString().slice(0, 19)}Z`;
  // Plain --since stops at the first older commit and so misses commits when dates are out of
  // order (rebases, clock skew). --since-as-filter does not, but needs git 2.37.
  const output =
    range.from > 0
      ? (git(cwd, ...args, `--since-as-filter=${since}`, ...scope) ?? git(cwd, ...args, `--since=${since}`, ...scope))
      : git(cwd, ...args, ...scope);
  if (output === null) return null;

  return parseLog(output).filter(
    (c) => c.at >= range.from && c.at < range.to && (email === null || c.email === email),
  );
}

export function parseLog(output: string): Commit[] {
  return output
    .split(RECORD)
    .slice(1)
    .map((record) => {
      const [header = '', ...lines] = record.split('\n');
      const [hash = '', seconds = '0', email = '', ...subject] = header.split(FIELD);
      const files: FileChange[] = [];
      for (const line of lines) {
        const m = /^(\d+|-)\t(\d+|-)\t(.+)$/.exec(line);
        if (!m) continue;
        const path = m[3]!;
        // Binary files report "-" for both counts.
        files.push({ path, language: detectLanguage(path), added: Number(m[1]) || 0, deleted: Number(m[2]) || 0 });
      }
      return { hash, at: Number(seconds) * 1000, email: email.toLowerCase(), subject: subject.join(FIELD), files };
    });
}
