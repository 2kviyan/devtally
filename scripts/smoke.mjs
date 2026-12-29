// Installs DevTally into an empty environment, the way a user would, and runs every command.
//
//   node scripts/smoke.mjs        from the npm tarball
//   node scripts/smoke.mjs git    from a git repository, like "npx github:2kviyan/devtally"
//
// Everything, including the npm cache, lives in a temporary directory that is removed afterwards.
import { execSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const source = resolve(import.meta.dirname, '..');
const { name, version } = JSON.parse(readFileSync(join(source, 'package.json'), 'utf8'));
const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'devtally-smoke-')));
const project = join(root, 'project');
const app = join(root, 'app');
const env = { ...process.env, DEVTALLY_HOME: join(root, 'home'), npm_config_cache: join(root, 'cache'), NO_COLOR: '1', CLAUDE_CONFIG_DIR: join(root, 'claude'), CODEX_HOME: join(root, 'codex') };
// Settings of the npm process that may have started this script must not leak in.
for (const key of Object.keys(env)) {
  if ((/^npm_/i.test(key) && key !== 'npm_config_cache') || /^(CLAUDE_PROJECT_DIR|CLAUDECODE|CODEX_(THREAD_ID|SESSION_ID|CI|SANDBOX))$/.test(key)) delete env[key];
}

function sh(command, cwd = project) {
  const started = Date.now();
  const output = execSync(command, { cwd, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] });
  console.log(`ok  ${command.replaceAll(root, '<tmp>')}  (${((Date.now() - started) / 1000).toFixed(1)}s)`);
  return output;
}
function check(condition, message) {
  if (!condition) throw new Error(`Smoke test failed: ${message}`);
}

try {
  mkdirSync(project);
  mkdirSync(app);
  writeFileSync(join(app, 'package.json'), '{"private": true}');
  writeFileSync(join(project, 'main.ts'), 'export const x = 1;\n');

  let spec;
  let npx;
  if (process.argv[2] === 'git') {
    const repo = join(root, 'repo');
    cpSync(source, repo, { recursive: true, filter: (p) => !/[\\/](node_modules|\.git)$/.test(p) });
    sh('git init -q && git add -A', repo);
    sh('git -c user.name=smoke -c user.email=smoke@example.com commit -q -m smoke', repo);
    spec = `git+${pathToFileURL(repo).href}`;
    npx = `npx --yes --allow-git=all "${spec}"`;
  } else {
    const [packed] = Object.values(JSON.parse(sh(`npm pack --json --pack-destination "${root}"`, source)));
    const files = packed.files.map((f) => f.path);
    check(files.includes('dist/cli.js') && files.includes('assets/wrapped.html') && files.includes('LICENSE'), 'tarball is missing files');
    check(!files.some((f) => /^(src|test)\//.test(f)), 'tarball contains sources');
    // Relative, because npx on Windows cannot handle a path that contains spaces.
    spec = `../${packed.filename}`;
    npx = `npx --yes --package=${spec} devtally`;
  }

  // One-off use, without installing.
  check(sh(`${npx} --version`).trim() === version, 'npx printed the wrong version');

  // Installed use, through the "devtally" command that npm creates.
  sh(`npm install --no-audit --no-fund --allow-git=all --loglevel=error "${spec}"`, app);
  const devtally = `"${join(app, 'node_modules', '.bin', 'devtally')}"`;
  const json = (args) => JSON.parse(sh(`${devtally} ${args}`));

  mkdirSync(join(root, 'claude', 'projects'), { recursive: true });
  const usage = { input_tokens: 1, output_tokens: 2 };
  const response = { type: 'assistant', timestamp: new Date().toISOString(), cwd: project, message: { id: 'm', model: 'claude-opus-5-6', usage } };
  writeFileSync(join(root, 'claude', 'projects', 'log.jsonl'), JSON.stringify(response));
  const year = new Date().getFullYear();
  check(json(`--json --year ${year}`).wrapped[0].tokens.total === 3, 'wrapped');
  check(readFileSync(sh(`${devtally} --no-open --year ${year}`).split('Share it: ')[1].trim(), 'utf8').includes('Opus 5.6'), 'wrapped page');
  check(json('init --json').languages[0].language === 'TypeScript', 'init');
  check(json('start --json').started, 'start');
  writeFileSync(join(project, 'extra.py'), 'print(1)\n');
  check(json('status --json').active_sessions[0].watcher === 'running', 'status');
  check(json('stop --json').stopped[0].files_changed === 1, 'stop');
  check(json('stats --json').sessions === 1, 'stats');
  check(sh(`${devtally} report daily`).startsWith('Daily report'), 'report');
  check(json('projects --json').projects.length === 1, 'projects');
  check(json('export').sessions.length === 1, 'export');
  check(sh(`${devtally} mcp --print-config claude`).includes('github:2kviyan/devtally'), 'mcp --print-config');
  const client = join(app, 'node_modules', name, 'examples', 'mcp-client.mjs');
  check(JSON.parse(sh(`node "${client}" get_session_history`)).count === 1, 'mcp');
  console.log('\nSmoke test passed.');
} finally {
  rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 200 });
}
