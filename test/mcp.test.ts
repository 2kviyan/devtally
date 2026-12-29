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
  const connect = async (...args: string[]) => {
    const client = new Client({ name: 'test-agent', version: '1.0.0' });
    await client.connect(
      new StdioClientTransport({ command: process.execPath, args: [CLI, 'mcp', ...args], cwd: repo, env: box.env as Record<string, string> }),
    );
    return client;
  };
  const READ_TOOLS = [
    'get_coding_stats', 'get_language_breakdown', 'get_productivity_trends', 'get_project_stats', 'get_session_history',
    'get_tracking_status', 'get_weekly_report', 'get_wrapped',
  ];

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
      const wrapped = await call('get_wrapped', { year: new Date().getFullYear() });
      expect(wrapped).toMatchObject({ has_data: true, commits: 1 });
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
