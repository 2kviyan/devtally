import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dataDir, type Config } from './config.js';
import { all, get, transaction, type Db, type Project, type Session, type SessionMode } from './db.js';
import { gitBranch } from './git.js';
import { modifiedSince, takeSnapshot, type FileActivity } from './scan.js';

export function openSession(db: Db, projectId: number): Session | undefined {
  return get<Session>(db, 'SELECT * FROM sessions WHERE project_id = ? AND ended_at IS NULL', projectId);
}

export function openSessions(db: Db): Session[] {
  return all<Session>(db, 'SELECT * FROM sessions WHERE ended_at IS NULL ORDER BY started_at');
}

export function getSession(db: Db, id: number): Session | undefined {
  return get<Session>(db, 'SELECT * FROM sessions WHERE id = ?', id);
}

/** A watched session whose watcher stopped reporting, e.g. after a reboot. */
export function isStale(session: Session, config: Config, now = Date.now()): boolean {
  const grace = Math.max(60, config.scanIntervalSeconds * 4) * 1000;
  return session.mode === 'watch' && now - session.last_seen_at > grace;
}

export function recordActivity(db: Db, session: Session, changes: FileActivity[], seenAt: number): void {
  transaction(db, () => {
    const insert = db.prepare(
      'INSERT OR IGNORE INTO activity (session_id, project_id, at, path, language, kind) VALUES (?, ?, ?, ?, ?, ?)',
    );
    for (const c of changes) insert.run(session.id, session.project_id, c.at, c.path, c.language, c.kind);
    db.prepare('UPDATE sessions SET last_seen_at = max(last_seen_at, ?) WHERE id = ? AND ended_at IS NULL').run(
      seenAt,
      session.id,
    );
  });
}

export function endSession(db: Db, id: number, endedAt: number, reason: string): void {
  db.prepare(
    'UPDATE sessions SET ended_at = max(started_at, ?), end_reason = ? WHERE id = ? AND ended_at IS NULL',
  ).run(endedAt, reason, id);
}

export interface StartOptions {
  mode: SessionMode;
  source: string;
  note?: string | undefined;
}

/** Idempotent: returns the running session if there already is one. */
export function startSession(
  db: Db,
  project: Project,
  config: Config,
  opts: StartOptions,
): { session: Session; created: boolean } {
  const branch = gitBranch(project.path);
  return transaction(db, () => {
    const current = openSession(db, project.id);
    if (current && !isStale(current, config)) return { session: current, created: false };
    if (current) endSession(db, current.id, current.last_seen_at, 'watcher-lost');
    const now = Date.now();
    const { lastInsertRowid } = db
      .prepare(
        `INSERT INTO sessions (project_id, started_at, last_seen_at, mode, source, note, branch)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(project.id, now, now, opts.mode, opts.source, opts.note ?? null, branch);
    return { session: getSession(db, Number(lastInsertRowid))!, created: true };
  });
}

export function stopSession(db: Db, project: Project, config: Config): Session | undefined {
  const session = openSession(db, project.id);
  if (!session) return undefined;
  if (isStale(session, config)) {
    // Time after the watcher died is unknown, so do not claim it.
    endSession(db, session.id, session.last_seen_at, 'watcher-lost');
  } else {
    // Pick up edits made since the last scan.
    const snapshot = takeSnapshot(project.path);
    const now = Date.now();
    if (snapshot) recordActivity(db, session, modifiedSince(snapshot, session.last_seen_at, now), now);
    endSession(db, session.id, now, 'stopped');
  }
  return getSession(db, session.id);
}

/** Starts the detached watcher and waits until it reports in. Returns false if it did not. */
export async function launchWatcher(db: Db, sessionId: number): Promise<boolean> {
  const cli = fileURLToPath(new URL('./cli.js', import.meta.url));
  const child = spawn(process.execPath, [cli, 'watch-session', String(sessionId)], {
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
    // Not the project directory: Windows would refuse to delete or rename it while we run.
    cwd: dataDir(),
    env: { ...process.env, DEVTALLY_HOME: dataDir() },
  });
  child.on('error', () => {}); // reported through the timeout below
  child.unref();
  for (let waited = 0; waited < 10_000; waited += 50) {
    if (getSession(db, sessionId)?.watcher_pid != null) return true;
    await new Promise((r) => setTimeout(r, 50));
  }
  return false;
}
