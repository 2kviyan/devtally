import { describeSession } from './analytics.js';
import { dataDir, loadConfig } from './config.js';
import type { Db, Project, Session } from './db.js';
import { UserError } from './errors.js';
import { listProjects } from './projects.js';
import { endSession, isStale, launchWatcher, openSessions, startSession, type StartOptions } from './sessions.js';

/** Starts a session and, unless it is manual, its background watcher. */
export async function beginTracking(
  db: Db,
  project: Project,
  opts: StartOptions,
): Promise<{ session: Session; created: boolean }> {
  const result = startSession(db, project, loadConfig(), opts);
  if (result.created && opts.mode === 'watch' && !(await launchWatcher(db, result.session.id))) {
    endSession(db, result.session.id, result.session.started_at, 'watcher-failed');
    throw new UserError(
      'The background watcher did not start. Use "devtally start --no-watch" to time the session without it.',
    );
  }
  return result;
}

export function trackingStatus(db: Db) {
  const config = loadConfig();
  const projects = new Map(listProjects(db).map((p) => [p.id, p]));
  return {
    data_directory: dataDir(),
    active_sessions: openSessions(db).map((s) => {
      const project = projects.get(s.project_id)!;
      const stale = isStale(s, config);
      return {
        // A dead watcher means later time is unknown, so measure up to its last report.
        ...describeSession(db, s, project.name, stale ? s.last_seen_at : undefined),
        project_path: project.path,
        watcher: s.mode === 'manual' ? 'none' : stale ? 'not responding' : 'running',
        watcher_pid: s.watcher_pid,
      };
    }),
  };
}
