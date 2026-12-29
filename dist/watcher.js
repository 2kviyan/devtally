import { get } from './db.js';
import { diffSnapshots, isGitProject, modifiedSince, takeSnapshot } from './scan.js';
import { endSession, getSession, recordActivity } from './sessions.js';
import { syncUsage } from './usage.js';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/**
 * Runs in a detached process for the length of one session. Every few seconds it
 * compares file timestamps and sizes and records which files changed. It exits when
 * the session is stopped, deleted, or has been inactive for too long.
 */
export async function watchSession(db, sessionId, config) {
    const session = getSession(db, sessionId);
    if (!session || session.ended_at !== null)
        return;
    const project = get(db, 'SELECT * FROM projects WHERE id = ?', session.project_id);
    db.prepare('UPDATE sessions SET watcher_pid = ? WHERE id = ?').run(process.pid, sessionId);
    // Agents delete old logs, so save their token counts regularly.
    try {
        syncUsage(db);
    }
    catch {
        // Must not stop tracking. "devtally wrapped" reports the problem.
    }
    const isOpen = () => getSession(db, sessionId)?.ended_at === null;
    const useGit = isGitProject(project.path);
    const interval = config.scanIntervalSeconds * 1000;
    let since = session.started_at;
    let lastActivity = session.started_at;
    let before = null;
    while (isOpen()) {
        const now = Date.now();
        const after = takeSnapshot(project.path, useGit);
        // On the first pass, look for edits made while this process was starting.
        const changes = !after
            ? []
            : before
                ? diffSnapshots(before, after, since, now)
                : modifiedSince(after, since, now);
        if (!isOpen())
            return;
        recordActivity(db, session, changes, now);
        if (after) {
            before = after;
            since = now;
        }
        for (const c of changes)
            lastActivity = Math.max(lastActivity, c.at);
        if (now - lastActivity > config.autoStopMinutes * 60_000) {
            endSession(db, sessionId, lastActivity, 'idle');
            return;
        }
        // Notice "devtally stop" quickly even with a long scan interval.
        const next = now + interval;
        while (Date.now() < next) {
            await sleep(Math.min(1000, Math.max(1, next - Date.now())));
            if (!isOpen())
                return;
        }
    }
}
