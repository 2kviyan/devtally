import { UserError } from './errors.js';
export const PERIODS = ['today', 'yesterday', 'week', 'last-week', 'month', 'year', 'all'];
/** Local midnight `days` after the day containing `t` (safe across DST changes). */
export function startOfDay(t, days = 0) {
    const d = new Date(t);
    return new Date(d.getFullYear(), d.getMonth(), d.getDate() + days).getTime();
}
/** Same local wall-clock time, `days` later. */
export function shiftDays(t, days) {
    const d = new Date(t);
    d.setDate(d.getDate() + days);
    return d.getTime();
}
/** Weeks start on Monday. */
export function startOfWeek(t) {
    return startOfDay(t, -((new Date(t).getDay() + 6) % 7));
}
export function dateKey(t) {
    const d = new Date(t);
    const pad = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}
/** Parse YYYY-MM-DD as local midnight. */
export function parseDate(text) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
    const t = m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])).getTime() : NaN;
    if (Number.isNaN(t) || dateKey(t) !== text)
        throw new UserError(`Invalid date "${text}". Use YYYY-MM-DD.`);
    return t;
}
export function periodRange(period, now = Date.now()) {
    const tomorrow = startOfDay(now, 1);
    const d = new Date(now);
    switch (period) {
        case 'today':
            return { from: startOfDay(now), to: tomorrow, label: 'today' };
        case 'yesterday':
            return { from: startOfDay(now, -1), to: startOfDay(now), label: 'yesterday' };
        case 'week':
            return { from: startOfWeek(now), to: tomorrow, label: 'this week' };
        case 'last-week':
            return { from: startOfDay(startOfWeek(now), -7), to: startOfWeek(now), label: 'last week' };
        case 'month':
            return { from: new Date(d.getFullYear(), d.getMonth(), 1).getTime(), to: tomorrow, label: 'this month' };
        case 'year':
            return { from: new Date(d.getFullYear(), 0, 1).getTime(), to: tomorrow, label: 'this year' };
        case 'all':
            return { from: 0, to: tomorrow, label: 'all time' };
    }
}
/** Resolve user-supplied range options. Explicit dates win over --days, which wins over --period. */
export function resolveRange(opts, fallback, now = Date.now()) {
    if (opts.from || opts.to) {
        const from = opts.from ? parseDate(opts.from) : 0;
        const to = opts.to ? startOfDay(parseDate(opts.to), 1) : startOfDay(now, 1);
        if (to <= from)
            throw new UserError('The start date must not be after the end date.');
        return { from, to, label: `${opts.from ?? 'beginning'} to ${opts.to ?? dateKey(now)}` };
    }
    if (opts.days !== undefined) {
        return { from: startOfDay(now, 1 - opts.days), to: startOfDay(now, 1), label: `last ${opts.days} days` };
    }
    const period = opts.period ?? fallback;
    if (!PERIODS.includes(period)) {
        throw new UserError(`Unknown period "${period}". Use one of: ${PERIODS.join(', ')}.`);
    }
    return periodRange(period, now);
}
export function formatDuration(seconds) {
    const minutes = Math.round(seconds / 60);
    if (seconds < 60)
        return `${Math.round(seconds)}s`;
    if (minutes < 60)
        return `${minutes}m`;
    return `${Math.floor(minutes / 60)}h ${String(minutes % 60).padStart(2, '0')}m`;
}
export function formatTime(t) {
    const d = new Date(t);
    return `${dateKey(t)} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}
