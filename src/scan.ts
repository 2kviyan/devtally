import { readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { Activity } from './db.js';
import { git } from './git.js';
import { detectLanguage } from './languages.js';

const IGNORED_DIRS = new Set([
  '.git', '.hg', '.svn', '.devtally', 'node_modules', 'bower_components', 'vendor', 'dist', 'build', 'out', 'target',
  'bin', 'obj', 'coverage', '.next', '.nuxt', '.svelte-kit', '.turbo', '.cache', '.parcel-cache', '.gradle', '.idea',
  '.vscode', '.vs', '__pycache__', '.venv', 'venv', '.tox', '.mypy_cache', '.pytest_cache', '.ruff_cache', '.terraform',
]);
const MAX_FILES = 100_000;

export interface FileMeta {
  mtime: number;
  size: number;
}
/** Relative path -> metadata. File contents are never read. */
export type Snapshot = Map<string, FileMeta>;

/** Lists files, honouring .gitignore in git repositories. Null means git failed this time. */
function listFiles(root: string, useGit: boolean): string[] | null {
  if (useGit) {
    const output = git(root, 'ls-files', '--cached', '--others', '--exclude-standard', '-z');
    return output === null ? null : [...new Set(output.split('\0'))].filter(Boolean).slice(0, MAX_FILES);
  }
  const files: string[] = [];
  const pending = [''];
  while (pending.length && files.length < MAX_FILES) {
    const dir = pending.pop()!;
    let entries;
    try {
      entries = readdirSync(join(root, dir), { withFileTypes: true });
    } catch {
      continue; // unreadable or just deleted
    }
    for (const entry of entries) {
      const path = dir ? `${dir}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        if (!IGNORED_DIRS.has(entry.name)) pending.push(path);
      } else if (entry.isFile()) files.push(path);
    }
  }
  return files;
}

export function isGitProject(root: string): boolean {
  return git(root, 'rev-parse', '--is-inside-work-tree')?.trim() === 'true';
}

/** Returns null if the project cannot be read right now. */
export function takeSnapshot(root: string, useGit = isGitProject(root)): Snapshot | null {
  if (!statSync(root, { throwIfNoEntry: false })?.isDirectory()) return null;
  const files = listFiles(root, useGit);
  if (!files) return null;
  const snapshot: Snapshot = new Map();
  for (const path of files) {
    try {
      const stat = statSync(join(root, path));
      if (stat.isFile()) snapshot.set(path, { mtime: Math.floor(stat.mtimeMs), size: stat.size });
    } catch {
      // deleted between listing and stat, or a dangling symlink
    }
  }
  return snapshot;
}

export type FileActivity = Pick<Activity, 'at' | 'path' | 'language' | 'kind'>;

/** Files whose modification time falls in (since, now]. */
export function modifiedSince(snapshot: Snapshot, since: number, now: number): FileActivity[] {
  const changes: FileActivity[] = [];
  for (const [path, { mtime }] of snapshot) {
    if (mtime > since && mtime <= now) {
      changes.push({ at: mtime, path, language: detectLanguage(path), kind: 'modified' });
    }
  }
  return changes;
}

/** Changes between two snapshots taken at `since` and `now`. */
export function diffSnapshots(before: Snapshot, after: Snapshot, since: number, now: number): FileActivity[] {
  const changes: FileActivity[] = [];
  // Prefer the file's own timestamp, unless a tool preserved an old one.
  const when = (mtime: number) => (mtime > since && mtime <= now ? mtime : now);
  for (const [path, meta] of after) {
    const old = before.get(path);
    if (old && old.mtime === meta.mtime && old.size === meta.size) continue;
    changes.push({
      at: when(meta.mtime),
      path,
      language: detectLanguage(path),
      kind: old ? 'modified' : 'created',
    });
  }
  for (const path of before.keys()) {
    if (!after.has(path)) changes.push({ at: now, path, language: detectLanguage(path), kind: 'deleted' });
  }
  return changes;
}

export interface LanguageShare {
  language: string;
  files: number;
  bytes: number;
  percent: number;
}

/** Composition of a project by file size. */
export function languageComposition(snapshot: Snapshot): LanguageShare[] {
  const totals = new Map<string, { files: number; bytes: number }>();
  let sum = 0;
  for (const [path, { size }] of snapshot) {
    const language = detectLanguage(path);
    if (!language) continue;
    const entry = totals.get(language) ?? { files: 0, bytes: 0 };
    entry.files++;
    entry.bytes += size;
    sum += size;
    totals.set(language, entry);
  }
  return [...totals]
    .map(([language, t]) => ({ language, ...t, percent: sum ? Math.round((t.bytes / sum) * 1000) / 10 : 0 }))
    .sort((a, b) => b.bytes - a.bytes);
}
