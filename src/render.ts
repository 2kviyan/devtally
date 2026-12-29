import type { CodingStats, DayStats, Report } from './analytics.js';
import { formatDuration, formatTime, parseDate, startOfDay, dateKey, startOfWeek } from './time.js';

const useColor = () =>
  process.env.NO_COLOR ? false : process.env.FORCE_COLOR ? process.env.FORCE_COLOR !== '0' : !!process.stdout.isTTY;
const paint = (code: number) => (text: string) => (useColor() ? `\x1b[${code}m${text}\x1b[0m` : text);
export const bold = paint(1);
export const dim = paint(2);
export const green = paint(32);
export const cyan = paint(36);
export const yellow = paint(33);

const BLOCKS = ['', '▏', '▎', '▍', '▌', '▋', '▊', '▉'];

export function bar(value: number, max: number, width = 28): string {
  if (max <= 0 || value <= 0) return ''.padEnd(width);
  const eighths = Math.max(1, Math.round((value / max) * width * 8));
  return ('█'.repeat(Math.floor(eighths / 8)) + BLOCKS[eighths % 8]).padEnd(width);
}

export function sparkline(values: number[]): string {
  const max = Math.max(...values, 0);
  return values.map((v) => (v > 0 ? '▁▂▃▄▅▆▇█'[Math.min(7, Math.floor((v / max) * 7.999))] : '·')).join('');
}

/** Aligned columns. Columns whose header starts with ">" are right-aligned. */
export function table(headers: string[], rows: (string | number)[][]): string {
  const right = headers.map((h) => h.startsWith('>'));
  const titles = headers.map((h) => h.replace(/^>/, ''));
  const cells = rows.map((r) => r.map(String));
  const widths = titles.map((t, i) => Math.max(t.length, ...cells.map((r) => r[i]!.length)));
  const line = (r: string[]) =>
    r.map((c, i) => (right[i] ? c.padStart(widths[i]!) : c.padEnd(widths[i]!))).join('  ').trimEnd();
  return [dim(line(titles)), ...cells.map(line)].map((l) => `  ${l}`).join('\n');
}

const heading = (text: string) => `\n${bold(text)}`;
const hour = (h: number) => `${String(h).padStart(2, '0')}:00`;
const weekday = (date: string) => new Date(parseDate(date)).toLocaleDateString('en-US', { weekday: 'short' });

/** One column per week, one row per weekday, oldest week first. */
export function heatmap(daily: DayStats[]): string {
  if (!daily.length) return '';
  const byDate = new Map(daily.map((d) => [d.date, d.active_seconds]));
  const max = Math.max(...byDate.values());
  const first = startOfWeek(parseDate(daily[0]!.date));
  const last = parseDate(daily.at(-1)!.date);
  const rows = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((label, i) => {
    let row = `  ${label} `;
    for (let week = first; week <= last; week = startOfDay(week, 7)) {
      const seconds = byDate.get(dateKey(startOfDay(week, i)));
      const cell =
        seconds === undefined ? ' ' : seconds === 0 ? '·' : '░▒▓█'[Math.min(3, Math.floor((seconds / max) * 3.999))]!;
      row += `${cell} `;
    }
    return row.trimEnd();
  });
  return [...rows, dim('  less · ░ ▒ ▓ █ more')].join('\n');
}

function summaryLines(s: CodingStats): string {
  const rows: [string, string][] = [
    ['Active time', formatDuration(s.active_seconds)],
    ['Active days', `${s.active_days} (average ${formatDuration(s.average_active_seconds_per_active_day)})`],
    ['Sessions', `${s.sessions} (longest ${formatDuration(s.longest_session_seconds)})`],
    ['Files changed', String(s.files_changed)],
    ['Commits', `${s.git.commits} (+${s.git.lines_added} / -${s.git.lines_deleted} lines)`],
  ];
  if (s.most_active_hour !== null) {
    rows.push(['Most active', `${s.most_active_weekday}, around ${hour(s.most_active_hour)}`]);
  }
  return rows.map(([k, v]) => `  ${k.padEnd(14)} ${v}`).join('\n');
}

export function renderStats(s: CodingStats, opts: { heatmap?: boolean } = {}): string {
  const title = `${s.project ?? 'All projects'}, ${s.period.label}`;
  const out = [bold(title), summaryLines(s)];
  if (opts.heatmap) out.push(heading('Activity'), heatmap(s.daily));
  else if (s.daily.length > 1 && s.daily.length <= 31) {
    const max = Math.max(...s.daily.map((d) => d.active_seconds));
    out.push(
      heading('By day'),
      ...s.daily.map(
        (d) => `  ${weekday(d.date)} ${d.date.slice(5)}  ${cyan(bar(d.active_seconds, max))} ${formatDuration(d.active_seconds)}`,
      ),
    );
  }
  if (s.active_seconds > 0) {
    out.push(heading('By hour'), `  ${cyan(sparkline(s.by_hour.map((h) => h.active_seconds)))}`, dim('  0     6     12    18'));
  }
  if (s.languages.length) {
    out.push(
      heading('Languages'),
      table(
        ['Language', '', '>Share', '>Time', '>Lines'],
        s.languages
          .slice(0, 10)
          .map((l) => [
            l.language, bar(l.percent, 100, 20), `${l.percent}%`, formatDuration(l.active_seconds),
            `+${l.lines_added}/-${l.lines_deleted}`,
          ]),
      ),
    );
  }
  if (!s.project && s.projects.length) {
    out.push(
      heading('Projects'),
      table(
        ['Project', '>Time', '>Sessions', '>Commits', '>Lines'],
        s.projects.map((p) => [
          p.name, formatDuration(p.active_seconds), p.sessions, p.commits, `+${p.lines_added}/-${p.lines_deleted}`,
        ]),
      ),
    );
  }
  return out.join('\n');
}

function reportTitle(r: Report): string {
  const span = r.kind === 'daily' ? `${weekday(r.period.to)} ${r.period.to}` : `${r.period.from} to ${r.period.to}`;
  return `${r.kind === 'daily' ? 'Daily' : 'Weekly'} report: ${span}${r.project ? ` (${r.project})` : ''}`;
}

function comparisonRows(r: Report): [string, string, string, string][] {
  const { active_seconds: a, sessions: s, commits: c, lines_added: l } = r.comparison;
  const pct = (n: number | null) => (n === null ? 'n/a' : `${n > 0 ? '+' : ''}${n}%`);
  return [
    ['Active time', formatDuration(a.current), formatDuration(a.previous), pct(a.change_percent)],
    ['Sessions', String(s.current), String(s.previous), pct(s.change_percent)],
    ['Commits', String(c.current), String(c.previous), pct(c.change_percent)],
    ['Lines added', String(l.current), String(l.previous), pct(l.change_percent)],
  ];
}

const previousLabel = (r: Report) => {
  const unit = r.kind === 'daily' ? 'day' : 'week';
  return r.partial ? `Previous ${unit} (same point)` : `Previous ${unit}`;
};

export function renderReport(r: Report): string {
  const out = [renderStats(r).replace(/^.*\n/, `${bold(reportTitle(r))}\n`)];
  out.push(heading('Compared with before'), table(['', '>Now', `>${previousLabel(r)}`, '>Change'], comparisonRows(r)));
  if (r.session_list.length) {
    out.push(
      heading('Sessions'),
      table(
        ['Started', 'Project', '>Active', '>Length', 'Languages'],
        r.session_list
          .slice(0, 15)
          .map((s) => [
            formatTime(Date.parse(s.started_at)), s.project, formatDuration(s.active_seconds),
            formatDuration(s.duration_seconds), s.languages.slice(0, 3).join(', '),
          ]),
      ),
    );
  }
  if (r.commit_list.length) {
    out.push(heading('Commits'), ...r.commit_list.slice(0, 15).map((c) => `  ${dim(c.hash.slice(0, 7))} ${c.subject}`));
    if (r.commit_list.length > 15) out.push(dim(`  and ${r.commit_list.length - 15} more`));
  }
  return out.join('\n');
}

export function renderMarkdown(r: Report): string {
  const cell = (v: string | number) => String(v).replace(/\\/g, '\\\\').replace(/\|/g, '\\|');
  const md = (headers: string[], rows: (string | number)[][]) =>
    [headers, headers.map(() => '---'), ...rows].map((row) => `| ${row.map(cell).join(' | ')} |`).join('\n');
  const out = [
    `# ${reportTitle(r)}`,
    md(['', 'Now', previousLabel(r), 'Change'], comparisonRows(r)),
    `Files changed: ${r.files_changed}. Lines: +${r.git.lines_added} / -${r.git.lines_deleted}.`,
  ];
  if (r.kind === 'weekly') {
    out.push('## Days', md(['Day', 'Active', 'Commits'], r.daily.map((d) => [`${weekday(d.date)} ${d.date}`, formatDuration(d.active_seconds), d.commits])));
  }
  if (r.projects.length) {
    out.push('## Projects', md(['Project', 'Active', 'Sessions', 'Commits'], r.projects.map((p) => [p.name, formatDuration(p.active_seconds), p.sessions, p.commits])));
  }
  if (r.languages.length) {
    out.push('## Languages', md(['Language', 'Active', 'Share', 'Lines'], r.languages.map((l) => [l.language, formatDuration(l.active_seconds), `${l.percent}%`, `+${l.lines_added} / -${l.lines_deleted}`])));
  }
  if (r.commit_list.length) {
    out.push('## Commits', r.commit_list.map((c) => `- \`${c.hash.slice(0, 7)}\` ${c.subject}`).join('\n'));
  }
  return out.join('\n\n');
}
