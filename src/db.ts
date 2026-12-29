import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { dataDir, notWritable } from './config.js';
import { UserError } from './errors.js';

export type Db = DatabaseSync;

/** All timestamps are integer milliseconds since the Unix epoch. */
export interface Project {
  id: number;
  path: string;
  name: string;
  created_at: number;
}

export type SessionMode = 'watch' | 'manual';

export interface Session {
  id: number;
  project_id: number;
  started_at: number;
  ended_at: number | null;
  /** Last time the session was known to be alive (updated by the watcher). */
  last_seen_at: number;
  mode: SessionMode;
  /** What started it: "cli", or the MCP client's name. */
  source: string;
  note: string | null;
  branch: string | null;
  end_reason: string | null;
  watcher_pid: number | null;
}

export interface Activity {
  session_id: number;
  project_id: number;
  at: number;
  /** Path relative to the project root, with forward slashes. */
  path: string;
  language: string | null;
  kind: 'created' | 'modified' | 'deleted';
}

const MIGRATIONS = [
  `
  CREATE TABLE projects (
    id INTEGER PRIMARY KEY,
    path TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );
  CREATE TABLE sessions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    started_at INTEGER NOT NULL,
    ended_at INTEGER,
    last_seen_at INTEGER NOT NULL,
    mode TEXT NOT NULL CHECK (mode IN ('watch', 'manual')),
    source TEXT NOT NULL,
    note TEXT,
    branch TEXT,
    end_reason TEXT,
    watcher_pid INTEGER
  );
  CREATE UNIQUE INDEX one_open_session_per_project ON sessions(project_id) WHERE ended_at IS NULL;
  CREATE INDEX sessions_by_start ON sessions(started_at);
  CREATE TABLE activity (
    session_id INTEGER NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
    project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    at INTEGER NOT NULL,
    path TEXT NOT NULL,
    language TEXT,
    kind TEXT NOT NULL CHECK (kind IN ('created', 'modified', 'deleted')),
    PRIMARY KEY (session_id, at, path)
  ) WITHOUT ROWID;
  `,
  `
  CREATE TABLE token_usage (
    id TEXT PRIMARY KEY,
    at INTEGER NOT NULL,
    agent TEXT NOT NULL,
    model TEXT NOT NULL,
    project TEXT,
    input INTEGER NOT NULL,
    cache_read INTEGER NOT NULL,
    cache_write INTEGER NOT NULL,
    output INTEGER NOT NULL
  ) WITHOUT ROWID;
  CREATE INDEX token_usage_by_time ON token_usage(at);
  CREATE TABLE usage_files (
    path TEXT PRIMARY KEY,
    size INTEGER NOT NULL,
    mtime INTEGER NOT NULL
  ) WITHOUT ROWID;
  `,
];

/**
 * node:sqlite needs no native build, but some Node versions print an
 * ExperimentalWarning when it loads. Hide that one warning only.
 */
function loadSqlite(): typeof import('node:sqlite') {
  const original = process.emitWarning;
  process.emitWarning = ((warning: string | Error, ...rest: unknown[]) => {
    if (String(warning).includes('SQLite')) return;
    (original as (...args: unknown[]) => void).call(process, warning, ...rest);
  }) as typeof process.emitWarning;
  try {
    return process.getBuiltinModule('node:sqlite');
  } finally {
    process.emitWarning = original;
  }
}

export function openDb(file = join(dataDir(), 'devtally.db')): Db {
  const { DatabaseSync } = loadSqlite();
  try {
    const db = new DatabaseSync(file);
    // The CLI, watchers and MCP servers share this file, so wait for locks and use WAL.
    db.exec('PRAGMA busy_timeout = 10000; PRAGMA foreign_keys = ON;');
    db.exec('PRAGMA journal_mode = WAL;');
    migrate(db);
    return db;
  } catch (e) {
    // SQLITE_READONLY and SQLITE_CANTOPEN, with their extended codes.
    if ([8, 14].includes((e as { errcode?: number }).errcode! & 0xff)) throw new UserError(notWritable(file, e));
    throw e;
  }
}

function schemaVersion(db: Db): number {
  return (db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version;
}

function migrate(db: Db): void {
  if (schemaVersion(db) === MIGRATIONS.length) return;
  transaction(db, () => {
    const current = schemaVersion(db);
    if (current > MIGRATIONS.length) {
      throw new Error('This database was created by a newer version of DevTally. Please upgrade.');
    }
    for (const sql of MIGRATIONS.slice(current)) db.exec(sql);
    db.exec(`PRAGMA user_version = ${MIGRATIONS.length}`);
  });
}

export function transaction<T>(db: Db, fn: () => T): T {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}

export function all<T>(db: Db, sql: string, ...params: (string | number | null)[]): T[] {
  return db.prepare(sql).all(...params) as T[];
}

export function get<T>(db: Db, sql: string, ...params: (string | number | null)[]): T | undefined {
  return db.prepare(sql).get(...params) as T | undefined;
}
