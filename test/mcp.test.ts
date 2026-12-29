import { existsSync } from 'node:fs';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CLI, sandbox } from './helpers.js';

/** Talks to the built MCP server over stdio, as an agent would. */
const box = sandbox();
let repo: string;

beforeAll(() => {
  repo = box.dir('demo');
  box.git(repo, 'init', '-q');
  box.write(repo, 'src/index.ts', 'export {};\n');
  box.commit(repo, 'Initial commit', Date.now() - 1000);
  box.run(repo, 'start', '--no-watch', '--note', 'e2e');
  box.write(repo, 'src/new.py', 'print(1)\n');
  box.write(repo, 'src/late.go', 'package main\n');
  box.run(repo, 'stop');
});
afterAll(async () => {
  box.run(repo, 'stop', '--all');
  await box.cleanup();
});

describe('mcp', () => {
  const connectAs = async (name: string, ...args: string[]) => {
    const client = new Client({ name, version: '1.0.0' });
    await client.connect(
      new StdioClientTransport({ command: process.execPath, args: [CLI, 'mcp', ...args], cwd: repo, env: box.env as Record<string, string> }),
    );
    return client;
  };
  const READ_TOOLS = [
    'get_coding_stats', 'get_language_breakdown', 'get_productivity_trends', 'get_project_stats', 'get_session_history',
    'get_tracking_status', 'get_weekly_report', 'get_wrapped',
  ];

  const connect = (...args: string[]) => connectAs('test-agent', ...args);

  it('gives each agent its own Wrapped, and the other one only when asked', async () => {
    const other = sandbox();
    try {
      const at = new Date().toISOString();
      const usage = { input_tokens: 1, output_tokens: 2 };
      other.write(other.root, 'claude/projects/p/a.jsonl', JSON.stringify({ type: 'assistant', timestamp: at, cwd: '/w', message: { id: 'm', model: 'claude-opus-5-6', usage } }));
      other.write(other.root, 'codex/sessions/a.jsonl', JSON.stringify({ type: 'token_usage_record', timestamp: at, payload: { response_id: 'r', model: 'gpt-6-luna', usage: { input_tokens: 5, output_tokens: 5 } } }));
      const ask = async (name: string, args = {}) => {
        const client = new Client({ name, version: '1' });
        await client.connect(new StdioClientTransport({ command: process.execPath, args: [CLI, 'mcp'], cwd: other.root, env: other.env as Record<string, string> }));
        const r = await client.callTool({ name: 'get_wrapped', arguments: { year: new Date().getFullYear(), ...args } });
        await client.close();
        return (r.structuredContent as any).wrapped.map((w: any) => [w.agent, w.tokens.total]);
      };
      expect(await ask('codex-mcp-client')).toEqual([['Codex', 10]]);
      expect(await ask('claude-code')).toEqual([['Claude Code', 3]]);
      expect(await ask('claude-code', { agent: 'codex' })).toEqual([['Codex', 10]]);
      expect(await ask('codex-mcp-client', { agent: 'all' })).toEqual([['Claude Code', 3], ['Codex', 10]]);
      expect(await ask('some-editor')).toEqual([['Claude Code', 3], ['Codex', 10]]);
    } finally {
      await other.cleanup();
    }
  }, 30_000);

  it('returns real, structured data from every tool', async () => {
    const client = await connect();
    const call = async (name: string, args: Record<string, unknown> = {}) => {
      const r = await client.callTool({ name, arguments: args });
      expect(r.isError, JSON.stringify(r.content)).toBeFalsy();
      expect(JSON.parse((r.content as { text: string }[])[0]!.text)).toEqual(r.structuredContent);
      return r.structuredContent as any;
    };
    try {
      const { tools } = await client.listTools();
      expect(tools.map((t) => t.name).sort()).toEqual([...READ_TOOLS, 'start_session', 'stop_session']);

      expect(await call('get_coding_stats', { days: 2 })).toMatchObject({ sessions: 1, git: { commits: 1 } });
      expect(await call('get_project_stats', { days: 2 })).toMatchObject({ project: { name: 'demo', path: repo }, sessions: 1 });
      const { languages } = await call('get_language_breakdown', { days: 2 });
      expect(languages.map((l: any) => l.language)).toEqual(expect.arrayContaining(['TypeScript', 'Python', 'Go']));
      const { wrapped: [wrapped] } = await call('get_wrapped', { year: new Date().getFullYear() });
      expect(wrapped).toMatchObject({ agent: null, has_data: true, commits: 1 });
      expect(existsSync(new URL(wrapped.link))).toBe(true);
      expect(wrapped).not.toHaveProperty('days');
      expect(await call('get_weekly_report', { weeks_ago: 0 })).toMatchObject({ kind: 'weekly', partial: true });
      expect(await call('get_session_history')).toMatchObject({ count: 1, sessions: [{ project: 'demo', note: 'e2e' }] });
      expect((await call('get_productivity_trends', { days: 14 })).daily).toHaveLength(14);

      expect(await call('start_session', { note: 'from agent' })).toMatchObject({ started: true, session: { source: 'test-agent' } });
      expect((await call('get_tracking_status')).active_sessions).toMatchObject([{ project: 'demo', watcher: 'running' }]);
      expect(await call('stop_session')).toMatchObject({ stopped: true, session: { note: 'from agent' } });
      expect(await call('stop_session')).toEqual({ stopped: false, session: null });
      expect((await call('get_session_history')).count).toBe(2);

      const bad = await client.callTool({ name: 'get_coding_stats', arguments: { project: 'nope' } });
      expect(bad).toMatchObject({ isError: true, content: [{ text: expect.stringContaining('Unknown project') }] });
    } finally {
      await client.close();
    }
  });

  it('omits the session controls in read-only mode', async () => {
    const client = await connect('--read-only');
    try {
      expect((await client.listTools()).tools.map((t) => t.name).sort()).toEqual(READ_TOOLS);
    } finally {
      await client.close();
    }
  });
});
