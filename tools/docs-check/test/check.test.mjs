import test from 'node:test';
import assert from 'node:assert/strict';
import {
  splitTarget, checkLinks, mcpTools, cliCommands, envVars, configKeys, mentions, mentionsCode,
  checkMentions, checkExternal, formatErrors,
} from '../lib/check.mjs';

const tree = { 'README.md': 'file', 'docs/a.md': 'file', 'docs': 'dir', 'img.png': 'file', 'tools/x.mjs': 'file', 'notes.md': 'file' };
const exists = (p) => tree[p] || null;

test('splitTarget decodes and separates the anchor; malformed escapes give null', () => {
  assert.deepEqual(splitTarget('a%20b.md?raw=1#Sec'), { file: 'a b.md', anchor: 'Sec' });
  assert.deepEqual(splitTarget('#x'), { file: '', anchor: 'x' });
  assert.deepEqual(splitTarget('a.md'), { file: 'a.md', anchor: null });
  assert.equal(splitTarget('%E0%A4%A.md'), null);
});

test('checkLinks accepts valid files, directories, anchors and line anchors', () => {
  const docs = {
    'README.md': '# Intro\n[a](docs/a.md#part-two) [d](docs/) [i](/img.png) [self](#intro) [code](tools/x.mjs#L3-L9) [m](mailto:a@b.c) [c](claude://code) [p](//cdn.example) [w](https://example.com) [e](docs/a.md#)',
    'docs/a.md': '## Part two\n[up](../README.md#intro)',
  };
  const r = checkLinks(docs, exists);
  assert.deepEqual(r.errors, []);
  assert.deepEqual(r.external, [{ file: 'README.md', line: 2, url: 'https://example.com' }]);
});

test('checkLinks reports every failure with file and line', () => {
  const docs = {
    'README.md': [
      '# Top',
      '[gone](missing.md)',
      '[anchor](docs/a.md#nope)',
      '[out](../../etc/passwd)',
      '[bad](%E0%A4%A)',
      '[img](img.png#x)',
      '[unchecked](notes.md#x)',
      '[dir](docs#x)',
      '[self](#Top) [self-missing](#bottom)',
    ].join('\n'),
    'docs/a.md': '## A',
  };
  const { errors } = checkLinks(docs, exists);
  assert.deepEqual(errors.map((e) => [e.line, e.message]), [
    [2, 'broken link "missing.md": missing.md does not exist'],
    [3, 'missing anchor "#nope" in docs/a.md'],
    [4, 'link "../../etc/passwd" leaves the repository'],
    [5, 'malformed link "%E0%A4%A"'],
    [6, 'anchor "#x" on a non-Markdown target img.png'],
    [7, 'cannot check anchor "#x": notes.md is not in the checked files'],
    [8, 'anchor "#x" on a non-Markdown target docs'],
    [9, 'missing anchor "#bottom" in README.md'],
  ]);
});

test('surface extractors read tools, commands, variables and config keys', () => {
  assert.deepEqual(mcpTools(`server.registerTool('list_tasks', {})\nserver.registerTool( "get_task",`), ['list_tasks', 'get_task']);
  assert.deepEqual(cliCommands(`if (cmd === 'issue') x; else if (cmd==="pr") y; if (cmd === 'issue')`), ['issue', 'pr']);
  assert.deepEqual(envVars('env.BUDGET_PORT; process.env.BUDGET_DIR; env["BUDGET_X"]; env.OTHER; env.BUDGET_PORT', 'BUDGET_'), ['BUDGET_DIR', 'BUDGET_PORT', 'BUDGET_X']);
  assert.deepEqual(configKeys({ category: 'x', lease: { minutes: 1, max: 2 }, paths: { allow: ['**'] }, list: [1], none: null }),
    ['category', 'lease.minutes', 'lease.max', 'paths.allow', 'list', 'none']);
});

test('mentions matches whole identifiers only; mentionsCode needs a code span', () => {
  assert.ok(mentions('use `lease.minutes` here', 'lease.minutes'));
  assert.ok(mentions('BUDGET_DIR', 'BUDGET_DIR'));
  assert.ok(!mentions('BUDGET_DIR_X', 'BUDGET_DIR'));
  assert.ok(!mentions('review.lease.minutes', 'lease.minutes'));
  assert.ok(!mentions('minutes', 'lease.minutes'));
  assert.ok(mentionsCode('Subcommands `pr`, `seed <dir>`', 'seed'));
  assert.ok(mentionsCode('Subcommands `pr`', 'pr'));
  assert.ok(!mentionsCode('open a pr here', 'pr'));
  assert.ok(mentionsCode('Run `contrib doctor` first', 'doctor'));
  assert.ok(!mentionsCode('Run `contrib doctors` first', 'doctor'));
});

test('checkMentions lists undocumented names per document', () => {
  const errors = checkMentions([
    { what: 'MCP tool', names: ['a_tool', 'b_tool'], doc: 'AGENT.md', text: 'uses `a_tool`' },
    { what: 'CLI command', names: ['pr'], doc: 'ARCHITECTURE.md', text: 'pr', match: mentionsCode },
  ]);
  assert.deepEqual(errors, [
    { file: 'AGENT.md', line: 0, message: 'MCP tool "b_tool" is not documented in AGENT.md' },
    { file: 'ARCHITECTURE.md', line: 0, message: 'CLI command "pr" is not documented in ARCHITECTURE.md' },
  ]);
  assert.equal(formatErrors([...errors.slice(0, 1), { file: 'R.md', line: 4, message: 'm' }]),
    'AGENT.md: MCP tool "b_tool" is not documented in AGENT.md\nR.md:4: m');
});

/** Fake fetch: answers per URL and method from a table; each entry is a list consumed in order. */
function fakeFetch(table) {
  const calls = [];
  const fetch = async (url, { method }) => {
    calls.push(`${method} ${url}`);
    const queue = table[url];
    const next = Array.isArray(queue) ? (queue.length > 1 ? queue.shift() : queue[0]) : queue;
    const v = next && typeof next === 'object' && !(next instanceof Error) ? next[method] : next;
    if (v instanceof Error) throw v;
    return { ok: v >= 200 && v < 300, status: v };
  };
  return { fetch, calls };
}

test('checkExternal dedupes URLs, skips listed ones, falls back to GET and retries server errors', async () => {
  const timeout = Object.assign(new Error('t'), { name: 'TimeoutError' });
  const refused = Object.assign(new Error('fetch failed'), { cause: { code: 'ECONNREFUSED' } });
  const { fetch, calls } = fakeFetch({
    'https://ok.test/': 200,
    'https://head-refused.test/': { HEAD: 405, GET: 200 },
    'https://gone.test/': 404,
    'https://flaky.test/': [503, 503, 200],
    'https://down.test/': 500,
    'https://slow.test/': timeout,
    'https://refused.test/': refused,
    'https://odd.test/': new Error('weird'),
    'https://busy.test/': [429, 200],
  });
  const sleeps = [];
  const items = [
    'https://ok.test/', 'https://ok.test/#frag', 'https://head-refused.test/', 'https://gone.test/', 'https://flaky.test/',
    'https://down.test/', 'https://slow.test/', 'https://refused.test/', 'https://odd.test/', 'https://busy.test/', 'https://skip.test/x',
  ].map((url, i) => ({ file: 'R.md', line: i + 1, url }));
  const failures = await checkExternal(items, { fetch, skip: [/^https:\/\/skip\.test\//], sleep: async (ms) => { sleeps.push(ms); } });
  assert.deepEqual(failures, [
    { url: 'https://gone.test/', where: ['R.md:4'], status: 404 },
    { url: 'https://down.test/', where: ['R.md:6'], status: 500 },
    { url: 'https://slow.test/', where: ['R.md:7'], error: 'timeout' },
    { url: 'https://refused.test/', where: ['R.md:8'], error: 'ECONNREFUSED' },
    { url: 'https://odd.test/', where: ['R.md:9'], error: 'weird' },
  ]);
  assert.equal(calls.filter((c) => c.includes('ok.test')).length, 1);
  assert.equal(calls.filter((c) => c === 'HEAD https://gone.test/').length, 1, '404 is not retried');
  assert.ok(!calls.some((c) => c.includes('skip.test')));
  assert.ok(sleeps.length > 0 && sleeps.every((ms) => ms >= 2000));
});

test('checkExternal default sleep waits between retries', async () => {
  const { fetch } = fakeFetch({ 'https://x.test/': [500, 200] });
  const failures = await checkExternal([{ file: 'a', line: 1, url: 'https://x.test/' }], { fetch, retries: 1, timeoutMs: 1000 });
  assert.deepEqual(failures, []);
});
