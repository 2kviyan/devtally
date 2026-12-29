import { realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, resolve } from 'node:path';
import { all, get, type Db, type Project } from './db.js';
import { UserError } from './errors.js';
import { gitRoot } from './git.js';

function canonical(path: string): string {
  try {
    const real = realpathSync.native(resolve(path));
    if (statSync(real).isDirectory()) return real;
  } catch {
    throw new UserError(`Directory not found: ${path}`);
  }
  throw new UserError(`Not a directory: ${path}`);
}

const samePath = (a: string, b: string) =>
  process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;

export function listProjects(db: Db): Project[] {
  return all<Project>(db, 'SELECT * FROM projects ORDER BY name COLLATE NOCASE, id');
}

/** The registered project that contains `path`, preferring the innermost one. */
export function findProjectAt(db: Db, path: string): Project | undefined {
  const projects = listProjects(db);
  for (let dir = canonical(path); ; dir = dirname(dir)) {
    const match = projects.find((p) => samePath(p.path, dir));
    if (match || dirname(dir) === dir) return match;
  }
}

/** Registers a directory. Without an explicit path, uses the git root of the current directory. */
export function initProject(db: Db, path?: string, name?: string): { project: Project; created: boolean } {
  const root = canonical(path ?? gitRoot(process.cwd()) ?? process.cwd());
  if (dirname(root) === root || samePath(root, canonical(homedir()))) {
    throw new UserError(`Refusing to track ${root}: choose a project directory instead.`);
  }
  const existing = listProjects(db).find((p) => samePath(p.path, root));
  if (existing) {
    if (name && name !== existing.name) {
      db.prepare('UPDATE projects SET name = ? WHERE id = ?').run(name, existing.id);
      return { project: { ...existing, name }, created: false };
    }
    return { project: existing, created: false };
  }
  // OR IGNORE: another process may register the same directory at the same moment.
  const { changes } = db
    .prepare('INSERT OR IGNORE INTO projects (path, name, created_at) VALUES (?, ?, ?)')
    .run(root, name || basename(root), Date.now());
  const project = get<Project>(db, 'SELECT * FROM projects WHERE path = ?', root)!;
  return { project, created: Number(changes) > 0 };
}

/** The project to start tracking: an already registered one around the path, or a new one. */
export function ensureProject(db: Db, path?: string): { project: Project; created: boolean } {
  const existing = findProjectAt(db, path ?? process.cwd());
  return existing ? { project: existing, created: false } : initProject(db, path);
}

/** Look a project up by id, name or path. */
export function resolveProject(db: Db, ref: string): Project {
  const projects = listProjects(db);
  const named = projects.filter((p) => p.name.toLowerCase() === ref.toLowerCase());
  if (named.length === 1) return named[0]!;
  if (named.length > 1) {
    const choices = named.map((p) => `  ${p.id}  ${p.path}`).join('\n');
    throw new UserError(`Several projects are named "${ref}". Use an id instead:\n${choices}`);
  }
  const byId = projects.find((p) => String(p.id) === ref);
  if (byId) return byId;
  const byPath = projects.find((p) => samePath(p.path, resolve(ref)));
  if (byPath) return byPath;
  const known = projects.map((p) => p.name).join(', ') || 'none yet, run "devtally init"';
  throw new UserError(`Unknown project "${ref}". Known projects: ${known}.`);
}

/** Deletes the project and, through foreign keys, all its sessions and activity. */
export function removeProject(db: Db, id: number): void {
  db.prepare('DELETE FROM projects WHERE id = ?').run(id);
}
