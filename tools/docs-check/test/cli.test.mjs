// Runs bin/docs-check.mjs on a throwaway git repository built from inline files.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile, execFileSync, spawnSync } from 'node:child_process';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseSkipList, surfaceRules, SOURCES } from '../lib/repo.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const BIN = path.join(here, '../bin/docs-check.mjs');

const GOOD = {
  [SOURCES.mcp]: "server.registerTool('list_tasks', {});\n",
  [SOURCES.cli]: "if (cmd === 'sweep') run();\n",
  [SOURCES.config]: "export const DEFAULT_CONFIG = { category: 'x', lease: { minutes: 1 } };\n",
  [SOURCES.proxy]: 'const p = env.BUDGET_PORT;\n',
  'AGENT.md': '# Agent\nTools: `list_tasks`. See [arch](ARCHITECTURE.md#config).\n',
  'ARCHITECTURE.md': '# Arch\n## Config\n`category`, `lease.minutes`, `list_tasks`, `sweep`.\n```mermaid\nflowchart LR\n  A --> B\n```\n',
  'tools/budget-proxy/README.md': '# Proxy\n`BUDGET_PORT`, [home](../../AGENT.md), [site](https://example.com/)\n',
};

function repo(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'docs-check-'));
  for (const [p, text] of Object.entries(files)) {
    fs.mkdirSync(path.join(dir, path.dirname(p)), { recursive: true });
    fs.writeFileSync(path.join(dir, p), text);
  }
  execFileSync('git', ['init', '-q'], { cwd: dir });
  execFileSync('git', ['add', '.'], { cwd: dir });
  return dir;
}
const run = (args) => spawnSync(process.execPath, [BIN, ...args], { encoding: 'utf8' });

test('passes on a consistent repository and writes Mermaid blocks on request', () => {
  const dir = repo(GOOD);
  const out = path.join(dir, 'mmd');
  const r = run(['--root', dir, '--mermaid-out', out]);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /3 Markdown files, 1 external links, 1 Mermaid blocks: OK/);
  assert.deepEqual(fs.readdirSync(out), ['ARCHITECTURE.md-L4.mmd']);
  assert.equal(fs.readFileSync(path.join(out, 'ARCHITECTURE.md-L4.mmd'), 'utf8'), 'flowchart LR\n  A --> B\n');
});

test('fails with file and line on a broken link and on each undocumented surface item', () => {
  const dir = repo({
    ...GOOD,
    [SOURCES.mcp]: "server.registerTool('list_tasks', {}); server.registerTool('new_tool', {});\n",
    [SOURCES.cli]: "if (cmd === 'sweep') a(); else if (cmd === 'init') b();\n",
    [SOURCES.config]: "export const DEFAULT_CONFIG = { category: 'x', lease: { minutes: 1, cap: 2 } };\n",
    [SOURCES.proxy]: 'env.BUDGET_PORT; env.BUDGET_NEW;\n',
    'AGENT.md': '# Agent\n`list_tasks` [gone](missing.md)\n',
  });
  const r = run(['--root', dir]);
  assert.equal(r.status, 1);
  for (const line of [
    'AGENT.md:2: broken link "missing.md": missing.md does not exist',
    'AGENT.md: MCP tool "new_tool" is not documented in AGENT.md',
    'ARCHITECTURE.md: MCP tool "new_tool" is not documented in ARCHITECTURE.md',
    'ARCHITECTURE.md: CLI command "init" is not documented in ARCHITECTURE.md',
    'ARCHITECTURE.md: .contrib-ai.yml key "lease.cap" is not documented in ARCHITECTURE.md',
    'tools/budget-proxy/README.md: budget proxy variable "BUDGET_NEW" is not documented in tools/budget-proxy/README.md',
    '6 documentation error(s).',
  ]) assert.ok(r.stderr.includes(line), `missing: ${line}\n${r.stderr}`);
});

test('--external reports unreachable links and passes when they are skipped', async () => {
  // Local server only: no network in tests. /gone answers 404, everything else 200.
  const server = http.createServer((req, res) => { res.statusCode = req.url === '/gone' ? 404 : 200; res.end(); });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const runAsync = (args) => new Promise((resolve) => execFile(process.execPath, [BIN, ...args], (err, stdout, stderr) => resolve({ status: err ? err.code : 0, stdout, stderr })));
  try {
    const dir = repo({ ...GOOD, 'tools/budget-proxy/README.md': `# Proxy\n\`BUDGET_PORT\`, [a](${base}/ok) [b](${base}/gone)\n` });
    const r = await runAsync(['--root', dir, '--external']);
    assert.equal(r.status, 1);
    assert.ok(r.stderr.includes(`HTTP 404: ${base}/gone (tools/budget-proxy/README.md:2)`), r.stderr);
    assert.match(r.stderr, /1 external link\(s\) failed/);
    const ok = repo({ ...GOOD, 'tools/budget-proxy/README.md': `# Proxy\n\`BUDGET_PORT\`, [a](${base}/ok) [login](https://claude.ai/x)\n` });
    const r2 = await runAsync(['--root', ok, '--external']);
    assert.equal(r2.status, 0, r2.stderr);
    assert.match(r2.stdout, /external links: OK/);
  } finally {
    server.close();
  }
});

test('the real repository passes', () => {
  const r = run([]);
  assert.equal(r.status, 0, r.stderr);
});

test('parseSkipList ignores comments and blank lines', () => {
  assert.deepEqual(parseSkipList('# c\n\n^https://a\\.b/  # why\n x \n').map(String), ['/^https:\\/\\/a\\.b\\//', '/x/']);
});

test('surfaceRules names the documents each surface must appear in', async () => {
  const dir = repo(GOOD);
  const rules = await surfaceRules(dir, (p) => fs.readFileSync(path.join(dir, p), 'utf8'));
  assert.deepEqual(rules.map((r) => `${r.what} -> ${r.doc}: ${r.names.join(',')}`), [
    'MCP tool -> AGENT.md: list_tasks',
    'MCP tool -> ARCHITECTURE.md: list_tasks',
    'CLI command -> ARCHITECTURE.md: sweep',
    '.contrib-ai.yml key -> ARCHITECTURE.md: category,lease.minutes',
    'budget proxy variable -> tools/budget-proxy/README.md: BUDGET_PORT',
  ]);
});
