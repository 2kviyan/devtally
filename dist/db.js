import { join } from 'node:path';
import { dataDir, notWritable } from './config.js';
import { UserError } from './errors.js';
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
function loadSqlite() {
    const original = process.emitWarning;
    process.emitWarning = ((warning, ...rest) => {
        if (String(warning).includes('SQLite'))
            return;
        original.call(process, warning, ...rest);
    });
    try {
        return process.getBuiltinModule('node:sqlite');
    }
    finally {
        process.emitWarning = original;
    }
}
export function openDb(file = join(dataDir(), 'devtally.db')) {
    const { DatabaseSync } = loadSqlite();
    try {
        const db = new DatabaseSync(file);
        // The CLI, watchers and MCP servers share this file, so wait for locks and use WAL.
        db.exec('PRAGMA busy_timeout = 10000; PRAGMA foreign_keys = ON;');
        db.exec('PRAGMA journal_mode = WAL;');
        migrate(db);
        return db;
    }
    catch (e) {
        // SQLITE_READONLY and SQLITE_CANTOPEN, with their extended codes.
        if ([8, 14].includes(e.errcode & 0xff))
            throw new UserError(notWritable(file, e));
        throw e;
    }
}
function schemaVersion(db) {
    return db.prepare('PRAGMA user_version').get().user_version;
}
function migrate(db) {
    if (schemaVersion(db) === MIGRATIONS.length)
        return;
    transaction(db, () => {
        const current = schemaVersion(db);
        if (current > MIGRATIONS.length) {
            throw new Error('This database was created by a newer version of DevTally. Please upgrade.');
        }
        for (const sql of MIGRATIONS.slice(current))
            db.exec(sql);
        db.exec(`PRAGMA user_version = ${MIGRATIONS.length}`);
    });
}
export function transaction(db, fn) {
    db.exec('BEGIN IMMEDIATE');
    try {
        const result = fn();
        db.exec('COMMIT');
        return result;
    }
    catch (e) {
        db.exec('ROLLBACK');
        throw e;
    }
}
export function all(db, sql, ...params) {
    return db.prepare(sql).all(...params);
}
export function get(db, sql, ...params) {
    return db.prepare(sql).get(...params);
}
