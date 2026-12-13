import { test } from 'node:test';
import assert from 'node:assert/strict';
import { evaluate, latestRuns, describe, listAll, waitForGate, config, main, fetchClient, DEFAULTS } from '../lib/gate.mjs';
import { run } from '../bin/ci-gate.mjs';

const SHA = 'a'.repeat(40);
const run_ = (name, status, conclusion = null, id = 1) => ({ id, name, status, conclusion });
const st = (context, state) => ({ context, state });
const task = st('contrib-ai/task', 'success');

/** Fake GitHub: `frames` is a list of { checkRuns, statuses } returned poll after poll (the last one repeats). */
function fakeGitHub(frames, { pageSize = 100, failGet = false } = {}) {
  let poll = 0, frame = frames[0];
  const posts = [];
  const gh = {
    posts,
    async get(path) {
      if (failGet) throw new Error('GitHub GET -> 500');
      const page = Number(path.match(/[?&]page=(\d+)/)[1]);
      const runs = path.includes('/check-runs');
      if (runs && page === 1) frame = frames[Math.min(poll++, frames.length - 1)];
      const [list, key] = runs ? [frame.checkRuns, 'check_runs'] : [frame.statuses, 'statuses'];
      return { total_count: list.length, [key]: list.slice((page - 1) * pageSize, page * pageSize) };
    },
    async post(path, body) { posts.push({ path, body }); return {}; },
  };
  return gh;
}

test('latestRuns keeps the highest id per name', () => {
  assert.deepEqual(latestRuns([run_('t', 'completed', 'failure', 1), run_('t', 'completed', 'success', 2), run_('u', 'queued', null, 3)]).map((r) => r.id).sort(), [2, 3]);
  assert.equal(latestRuns([run_('t', 'completed', 'success', 5), run_('t', 'completed', 'failure', 4)])[0].conclusion, 'success');
});

test('evaluate: success, neutral and skipped pass; other conclusions and states fail', () => {
  const ok = evaluate({ checkRuns: [run_('test', 'completed', 'success'), run_('lint', 'completed', 'neutral'), run_('links', 'completed', 'skipped')], statuses: [task] });
  assert.equal(ok.state, 'success');
  assert.deepEqual(ok.passed, ['contrib-ai/task', 'links', 'lint', 'test']);
  for (const c of ['failure', 'cancelled', 'timed_out', 'action_required', 'stale', 'startup_failure', null]) {
    assert.equal(evaluate({ checkRuns: [run_('test', 'completed', c)], statuses: [task] }).state, 'failure', String(c));
  }
  for (const s of ['failure', 'error']) {
    const v = evaluate({ checkRuns: [], statuses: [st('contrib-ai/task', s)] });
    assert.deepEqual([v.state, v.failed], ['failure', ['contrib-ai/task']]);
  }
});

test('evaluate: queued or running runs, pending statuses and missing expected contexts wait', () => {
  assert.deepEqual(evaluate({ checkRuns: [run_('test', 'in_progress')], statuses: [task] }).pending, ['test']);
  assert.deepEqual(evaluate({ checkRuns: [], statuses: [st('contrib-ai/task', 'pending')] }).pending, ['contrib-ai/task']);
  const v = evaluate({ checkRuns: [run_('test', 'completed', 'success')], statuses: [] });
  assert.deepEqual([v.state, v.pending], ['pending', ['contrib-ai/task']]);
  assert.equal(evaluate({ checkRuns: [run_('contrib-ai/task', 'completed', 'success')], statuses: [] }).state, 'success', 'expected name may be a check run');
  assert.equal(evaluate({ checkRuns: [], statuses: [], expect: [] }).state, 'success');
});

test('evaluate: failure wins over pending', () => {
  assert.equal(evaluate({ checkRuns: [run_('a', 'queued'), run_('b', 'completed', 'failure')], statuses: [task] }).state, 'failure');
});

test('evaluate: ignores itself and excluded contexts, even when failing or pending', () => {
  const v = evaluate({ checkRuns: [run_('ci-ok', 'in_progress'), run_('test', 'completed', 'success')], statuses: [task, st('ci-ok', 'failure'), st('contrib-ai/review', 'pending')] });
  assert.equal(v.state, 'success');
  assert.equal(evaluate({ checkRuns: [], statuses: [], expect: ['ci-ok'] }).state, 'success', 'never waits for itself');
  assert.equal(evaluate({ checkRuns: [run_('x', 'completed', 'failure')], statuses: [], expect: [], exclude: ['x'] }).state, 'success');
  assert.equal(evaluate({ checkRuns: [], statuses: [st('gate', 'pending')], self: 'gate', expect: [] }).state, 'success');
});

test('evaluate: key changes when the picture changes', () => {
  const a = evaluate({ checkRuns: [run_('test', 'completed', 'success')], statuses: [task] });
  const b = evaluate({ checkRuns: [run_('test', 'completed', 'success'), run_('new', 'completed', 'success')], statuses: [task] });
  assert.notEqual(a.key, b.key);
  assert.equal(a.key, evaluate({ checkRuns: [run_('test', 'completed', 'success')], statuses: [task] }).key);
});

test('describe stays within 140 characters', () => {
  assert.equal(describe({ state: 'success', passed: ['a', 'b'] }), 'All 2 checks passed');
  assert.equal(describe({ state: 'failure', failed: ['a', 'b'] }), 'Failed: a, b');
  assert.equal(describe({ state: 'pending', pending: ['a'] }), 'Waiting for: a');
  const long = describe({ state: 'failure', failed: Array.from({ length: 40 }, (_, i) => `check-${i}`) });
  assert.equal(long.length, 140);
  assert.ok(long.endsWith('…'));
});

test('listAll reads every page until total_count', async () => {
  const runs = Array.from({ length: 5 }, (_, i) => run_(`r${i}`, 'completed', 'success', i));
  const gh = fakeGitHub([{ checkRuns: runs, statuses: [] }], { pageSize: 2 });
  assert.equal((await listAll(gh, '/x/check-runs?filter=latest', 'check_runs')).length, 5);
  const empty = { get: async () => ({}) };
  assert.deepEqual(await listAll(empty, '/x', 'statuses'), []);
});

const clock = () => { let t = 0; return { now: () => t, sleep: async (ms) => { t += ms; } }; };

test('waitForGate passes only after two identical green polls', async () => {
  const c = clock();
  const frames = [
    { checkRuns: [run_('test', 'in_progress')], statuses: [] },
    { checkRuns: [run_('test', 'completed', 'success')], statuses: [task] },
    { checkRuns: [run_('test', 'completed', 'success'), run_('late', 'queued')], statuses: [task] },
    { checkRuns: [run_('test', 'completed', 'success'), run_('late', 'completed', 'success')], statuses: [task] },
  ];
  const seen = [];
  const v = await waitForGate({ gh: fakeGitHub(frames), repo: 'o/r', sha: SHA, ...c, onPoll: (p) => seen.push(p.state) });
  assert.equal(v.state, 'success');
  assert.deepEqual(seen, ['pending', 'success', 'pending', 'success', 'success']);
  assert.deepEqual(v.passed, ['contrib-ai/task', 'late', 'test']);
});

test('waitForGate restarts the stability count when a new check appears between green polls', async () => {
  const frames = [
    { checkRuns: [run_('test', 'completed', 'success')], statuses: [task] },
    { checkRuns: [run_('test', 'completed', 'success'), run_('b', 'completed', 'success')], statuses: [task] },
  ];
  const seen = [];
  const v = await waitForGate({ gh: fakeGitHub(frames), repo: 'o/r', sha: SHA, ...clock(), onPoll: (p) => seen.push(p.passed.length) });
  assert.equal(v.state, 'success');
  assert.deepEqual(seen, [2, 3, 3]);
});

test('waitForGate fails at the first failing check', async () => {
  const v = await waitForGate({ gh: fakeGitHub([{ checkRuns: [run_('test', 'completed', 'failure'), run_('slow', 'queued')], statuses: [] }]), repo: 'o/r', sha: SHA, ...clock() });
  assert.deepEqual([v.state, v.failed], ['failure', ['test']]);
});

test('waitForGate times out as a failure', async () => {
  const v = await waitForGate({ gh: fakeGitHub([{ checkRuns: [], statuses: [] }]), repo: 'o/r', sha: SHA, ...clock(), intervalMs: 10, timeoutMs: 100 });
  assert.deepEqual([v.state, v.timedOut, v.pending], ['failure', true, ['contrib-ai/task']]);
  const flapping = [];
  for (let i = 0; i < 30; i++) flapping.push({ checkRuns: Array.from({ length: i + 1 }, (_, j) => run_(`c${j}`, 'completed', 'success', j)), statuses: [task] });
  const w = await waitForGate({ gh: fakeGitHub(flapping), repo: 'o/r', sha: SHA, ...clock(), intervalMs: 10, timeoutMs: 50 });
  assert.deepEqual([w.state, w.pending], ['failure', ['a stable result']]);
});

const env = { GITHUB_TOKEN: 't', GITHUB_REPOSITORY: 'o/r', CI_GATE_SHA: SHA };

test('config reads defaults and overrides', () => {
  const d = config(env);
  assert.deepEqual([d.self, d.expect, d.exclude, d.timeoutMs, d.runUrl], ['ci-ok', DEFAULTS.expect, DEFAULTS.exclude, DEFAULTS.timeoutMs, undefined]);
  const o = config({ ...env, CI_GATE_CONTEXT: 'gate', CI_GATE_EXPECT: ' a, b ,', CI_GATE_EXCLUDE: '', CI_GATE_TIMEOUT_MINUTES: '2', GITHUB_RUN_ID: '9' });
  assert.deepEqual([o.self, o.expect, o.exclude, o.timeoutMs, o.runUrl], ['gate', ['a', 'b'], [], 120_000, 'https://github.com/o/r/actions/runs/9']);
  assert.equal(config({ ...env, GITHUB_RUN_ID: '9', GITHUB_SERVER_URL: 'https://ghe.example' }).runUrl, 'https://ghe.example/o/r/actions/runs/9');
});

test('config refuses missing or malformed settings', () => {
  for (const [k, v, msg] of [['GITHUB_TOKEN', '', /GITHUB_TOKEN/], ['GITHUB_REPOSITORY', 'bad', /owner\/name/], ['GITHUB_REPOSITORY', undefined, /owner\/name/],
    ['CI_GATE_SHA', 'abc', /full commit SHA/], ['CI_GATE_SHA', undefined, /full commit SHA/], ['CI_GATE_SHA', 'A'.repeat(40), /full commit SHA/],
    ['CI_GATE_TIMEOUT_MINUTES', '0', /positive/], ['CI_GATE_TIMEOUT_MINUTES', 'x', /positive/]]) {
    assert.throws(() => config({ ...env, [k]: v }), msg, `${k}=${v}`);
  }
});

const mainWith = async (gh, extraEnv = {}) => {
  const logs = [];
  const code = await main({ env: { ...env, ...extraEnv }, client: () => gh, ...clock(), log: (l) => logs.push(l) });
  return { code, logs, posts: gh.posts };
};

test('main posts pending then success and exits 0', async () => {
  const gh = fakeGitHub([{ checkRuns: [run_('test', 'completed', 'success')], statuses: [task] }]);
  const { code, posts, logs } = await mainWith(gh, { GITHUB_RUN_ID: '7' });
  assert.equal(code, 0);
  assert.deepEqual(posts.map((p) => [p.path, p.body.state, p.body.context]), [[`/repos/o/r/statuses/${SHA}`, 'pending', 'ci-ok'], [`/repos/o/r/statuses/${SHA}`, 'success', 'ci-ok']]);
  assert.equal(posts[1].body.description, 'All 2 checks passed');
  assert.equal(posts[1].body.target_url, 'https://github.com/o/r/actions/runs/7');
  assert.equal(logs.filter((l) => l.includes('All 2 checks passed')).length, 2, 'repeated polls are logged once');
});

test('main posts failure and exits 1 when a check fails', async () => {
  const { code, posts } = await mainWith(fakeGitHub([{ checkRuns: [run_('mermaid', 'completed', 'failure')], statuses: [task] }]));
  assert.equal(code, 1);
  assert.deepEqual([posts[1].body.state, posts[1].body.description, 'target_url' in posts[1].body], ['failure', 'Failed: mermaid', false]);
});

test('main reports a timeout with what it waited for', async () => {
  const { code, posts } = await mainWith(fakeGitHub([{ checkRuns: [run_('test', 'queued')], statuses: [task] }]), { CI_GATE_TIMEOUT_MINUTES: '1' });
  assert.equal(code, 1);
  assert.equal(posts[1].body.description, 'Timed out waiting for: test');
});

test('main posts an error status when the API fails, and survives a failing post', async () => {
  const gh = fakeGitHub([{ checkRuns: [], statuses: [] }], { failGet: true });
  const { code, posts } = await mainWith(gh);
  assert.equal(code, 1);
  assert.deepEqual([posts[1].body.state, posts[1].body.description], ['error', 'Gate error: GitHub GET -> 500']);
  const broken = { posts: [], get: async () => ({}), post: async () => { throw new Error('403'); } };
  assert.equal((await mainWith(broken)).code, 1);
});

test('main exits 2 on a setup error without calling GitHub', async () => {
  let called = false;
  const logs = [];
  const code = await main({ env: { ...env, CI_GATE_SHA: 'nope' }, client: () => { called = true; }, sleep: async () => {}, log: (l) => logs.push(l) });
  assert.deepEqual([code, called], [2, false]);
  assert.match(logs[0], /CI_GATE_SHA/);
});

test('fetchClient sends authenticated JSON requests and throws on HTTP errors', async () => {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    if (url.endsWith('/boom')) return { ok: false, status: 422, json: async () => ({ message: 'bad' }) };
    if (url.endsWith('/nojson')) return { ok: false, status: 502, json: async () => { throw new Error('html'); } };
    return { ok: true, status: 200, json: async () => ({ ok: 1 }) };
  };
  const gh = fetchClient('tok', { api: 'https://api.test', fetchImpl });
  assert.deepEqual(await gh.get('/a'), { ok: 1 });
  await gh.post('/b', { x: 1 });
  assert.equal(calls[0].url, 'https://api.test/a');
  assert.equal(calls[0].init.headers.authorization, 'Bearer tok');
  assert.equal(calls[0].init.body, undefined);
  assert.equal(calls[1].init.method, 'POST');
  assert.equal(calls[1].init.headers['content-type'], 'application/json');
  assert.equal(calls[1].init.body, '{"x":1}');
  await assert.rejects(gh.get('/boom'), /422 bad/);
  await assert.rejects(gh.get('/nojson'), /502$/);
  assert.equal(typeof fetchClient('t').get, 'function', 'defaults to global fetch');
});

test('bin run exits 2 without settings', async () => {
  const orig = console.log; const logs = []; console.log = (l) => logs.push(l);
  try { assert.equal(await run({}), 2); assert.equal(await run({ GITHUB_API_URL: 'https://x' }), 2); } finally { console.log = orig; }
  assert.match(logs[0], /GITHUB_TOKEN/);
});
