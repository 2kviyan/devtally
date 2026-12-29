import { closeSync, existsSync, openSync, readdirSync, readFileSync, readSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { zstdDecompressSync } from 'node:zlib';
import { all, get, transaction, type Db } from './db.js';

export const AGENTS = ['Claude Code', 'Codex'] as const;
export type Agent = (typeof AGENTS)[number];

/** Token counts of one model response. The four kinds do not overlap. */
export interface Usage {
  /** Stable across repeated and copied log lines, so each response counts once. */
  id: string;
  at: number;
  agent: Agent;
  model: string;
  /** Project root, or null when the agent ran in the home directory. */
  project: string | null;
  input: number;
  cache_read: number;
  cache_write: number;
  output: number;
}

const CHUNK = 4 * 1024 * 1024;

/** Yields a log in pieces, since logs can be very large. Codex compresses its older ones. */
function* readChunks(file: string): Generator<Buffer> {
  if (file.endsWith('.zst')) {
    const content = zstdDecompressSync(readFileSync(file));
    for (let at = 0; at < content.length; at += CHUNK) yield content.subarray(at, at + CHUNK);
    return;
  }
  const fd = openSync(file, 'r');
  try {
    const buffer = Buffer.allocUnsafe(CHUNK);
    for (let n; (n = readSync(fd, buffer, 0, buffer.length, null)) > 0; ) yield buffer.subarray(0, n);
  } finally {
    closeSync(fd);
  }
}

function* readLines(file: string): Generator<string> {
  const decoder = new StringDecoder('utf8');
  let rest = '';
  for (const chunk of readChunks(file)) {
    const lines = (rest + decoder.write(chunk)).split('\n');
    rest = lines.pop()!;
    yield* lines;
  }
  if (rest) yield rest;
}

function parse(line: string): any {
  try {
    return JSON.parse(line);
  } catch {
    return null; // a line that is still being written
  }
}

const count = (value: unknown): number => (typeof value === 'number' && value > 0 ? Math.round(value) : 0);

/** The repository or directory an agent worked in, with its worktrees folded in. */
export function projectRoot(cwd: string): string | null {
  const path = cwd.replace(/[\\/]\.(claude|codex)[\\/]worktrees[\\/].*$/, '');
  if (resolve(path).toLowerCase() === homedir().toLowerCase()) return null;
  for (let dir = path; dirname(dir) !== dir; dir = dirname(dir)) {
    if (existsSync(join(dir, '.git'))) return resolve(dir) === resolve(homedir()) ? path : dir;
  }
  return path;
}

/**
 * Claude Code writes one line per content block, each repeating the usage of the whole
 * response, and copies lines when a session is resumed. The message id identifies a response.
 */
export function* parseClaude(lines: Iterable<string>): Generator<Usage> {
  let project: string | null | undefined;
  for (const line of lines) {
    if (project === undefined && line.includes('"cwd"')) {
      const cwd = parse(line)?.cwd;
      if (typeof cwd === 'string') project = projectRoot(cwd);
    }
    if (!line.includes('"usage"')) continue;
    const entry = parse(line);
    const message = entry?.message;
    const at = Date.parse(entry?.timestamp);
    if (entry?.type !== 'assistant' || !message?.usage || !message.id || Number.isNaN(at)) continue;
    if (!message.model || message.model === '<synthetic>') continue;
    const u = message.usage;
    yield {
      id: `claude:${message.id}`,
      at,
      agent: 'Claude Code',
      model: message.model,
      project: project ?? null,
      input: count(u.input_tokens),
      cache_read: count(u.cache_read_input_tokens),
      cache_write: count(u.cache_creation_input_tokens),
      output: count(u.output_tokens),
    };
  }
}

/**
 * Newer Codex versions write a "token_usage_record" per response, followed by the older
 * "token_count" event for the same response. Older versions write only the event, and may
 * repeat it. So events count until the first record, and repeated totals are skipped.
 */
export function* parseCodex(lines: Iterable<string>): Generator<Usage> {
  let session = '';
  let project: string | null = null;
  let model = 'unknown';
  let hasRecords = false;
  let lastTotal = 0;
  for (const line of lines) {
    if (!/"(session_meta|turn_context|thread_settings_applied|token_count|token_usage_record)"/.test(line)) continue;
    const entry = parse(line);
    const payload = entry?.payload;
    if (!payload) continue;
    if (entry.type === 'session_meta') {
      session ||= String(payload.id ?? '');
      if (typeof payload.cwd === 'string') project = projectRoot(payload.cwd);
    }
    model = payload.model ?? payload.thread_settings?.model ?? model;

    let id: string;
    let u: any;
    if (entry.type === 'token_usage_record') {
      hasRecords = true;
      u = payload.usage;
      id = `codex:${payload.response_id}`;
    } else if (payload.type === 'token_count' && !hasRecords && payload.info?.last_token_usage) {
      const all = payload.info.total_token_usage;
      const total = count(all?.input_tokens) + count(all?.output_tokens);
      if (total === lastTotal) continue;
      lastTotal = total;
      u = payload.info.last_token_usage;
      id = `codex:${session}:${total}`;
    } else continue;

    const at = Date.parse(entry.timestamp);
    if (!u || Number.isNaN(at)) continue;
    // Codex includes cached tokens in input_tokens; Claude Code does not.
    const cacheRead = count(u.cached_input_tokens);
    const cacheWrite = count(u.cache_write_input_tokens);
    const usage: Usage = {
      id, at, agent: 'Codex', model, project,
      input: Math.max(0, count(u.input_tokens) - cacheRead - cacheWrite),
      cache_read: cacheRead,
      cache_write: cacheWrite,
      output: count(u.output_tokens),
    };
    if (usage.input + usage.cache_read + usage.cache_write + usage.output > 0) yield usage;
  }
}

function logFiles(): { file: string; parser: typeof parseClaude }[] {
  const claude = process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude');
  const codex = process.env.CODEX_HOME || join(homedir(), '.codex');
  const sources = [
    { dir: join(claude, 'projects'), parser: parseClaude },
    { dir: join(codex, 'sessions'), parser: parseCodex },
    { dir: join(codex, 'archived_sessions'), parser: parseCodex },
  ];
  return sources.flatMap(({ dir, parser }) =>
    existsSync(dir)
      ? readdirSync(dir, { recursive: true, encoding: 'utf8' })
          .filter((f) => /\.jsonl(\.zst)?$/.test(f))
          .map((f) => ({ file: join(dir, f), parser }))
      : [],
  );
}

/**
 * Copies token counts from new or changed agent logs into the database. Agents delete old
 * logs, so counts must be kept here to cover a whole year. No conversation text is stored.
 */
export function syncUsage(db: Db): void {
  const upsert = db.prepare(`
    INSERT INTO token_usage (id, at, agent, model, project, input, cache_read, cache_write, output)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT (id) DO UPDATE SET
      at = min(at, excluded.at), input = max(input, excluded.input), output = max(output, excluded.output),
      cache_read = max(cache_read, excluded.cache_read), cache_write = max(cache_write, excluded.cache_write)`);
  for (const { file, parser } of logFiles()) {
    try {
      const { size, mtimeMs } = statSync(file);
      const mtime = Math.floor(mtimeMs);
      const seen = get<{ size: number; mtime: number }>(db, 'SELECT size, mtime FROM usage_files WHERE path = ?', file);
      if (seen?.size === size && seen.mtime === mtime) continue;
      const usages = [...parser(readLines(file))];
      transaction(db, () => {
        for (const u of usages) {
          upsert.run(u.id, u.at, u.agent, u.model, u.project, u.input, u.cache_read, u.cache_write, u.output);
        }
        db.prepare('INSERT OR REPLACE INTO usage_files (path, size, mtime) VALUES (?, ?, ?)').run(file, size, mtime);
      });
    } catch (e) {
      // The agent may delete, lock or still be compressing a log while we read it. The next sync tries again.
      if (!/^(ENOENT|EBUSY|EPERM|EACCES|Z_BUF_ERROR|ZSTD_.*)$/.test((e as NodeJS.ErrnoException).code ?? '')) throw e;
    }
  }
}

/** The agents with saved responses in a period. */
export function agentsUsed(db: Db, from: number, to: number): Agent[] {
  const rows = all<{ agent: Agent }>(db, 'SELECT DISTINCT agent FROM token_usage WHERE at >= ? AND at < ?', from, to);
  return AGENTS.filter((agent) => rows.some((r) => r.agent === agent));
}

/** The agent running this command, from the variables it sets for its tools. */
export function callingAgent(env: NodeJS.ProcessEnv = process.env): Agent | null {
  const claude = !!env.CLAUDECODE;
  const codex = !!(env.CODEX_THREAD_ID || env.CODEX_SESSION_ID || env.CODEX_CI || env.CODEX_SANDBOX);
  return claude === codex ? null : claude ? 'Claude Code' : 'Codex';
}
