// The minimal REST client and the state/label helpers, against a recording fetch.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { client, isBot, isPlatform, saveState, setClaimedLabel, readConfig, loadState } from '../lib/github.mjs';
import { emptyState, renderState } from '../lib/core.mjs';

function recorder(responses) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, ...init });
    const r = responses.shift() || { status: 200, body: [] };
    return new Response(r.status === 204 ? null : JSON.stringify(r.body), { status: r.status, headers: r.link ? { link: r.link } : {} });
  };
  return { calls, fetchImpl };
}

test('client: headers, token only when given, JSON body, errors carry the GitHub message', async () => {
  const { calls, fetchImpl } = recorder([{ status: 201, body: { id: 1 } }, { status: 204 }, { status: 422, body: { message: 'Validation Failed' } }, { status: 500 }]);
  const gh = client({ token: 't', api: 'https://ghe.example/api/v3', fetchImpl });
  assert.deepEqual((await gh.req('POST', '/x', { a: 1 })).data, { id: 1 });
  assert.equal(calls[0].url, 'https://ghe.example/api/v3/x');
  assert.equal(calls[0].headers.authorization, 'Bearer t');
  assert.equal(calls[0].headers['content-type'], 'application/json');
  assert.equal(calls[0].body, '{"a":1}');
  assert.equal(await gh.req('DELETE', '/y'), null, '204 has no body');
  assert.equal(calls[1].headers['content-type'], undefined);
  await assert.rejects(gh.req('GET', '/z'), /GitHub GET \/z -> 422 Validation Failed/);
  await assert.rejects(gh.req('GET', '/z'), /-> 500/);
  const anon = recorder([]);
  await client({ token: '', fetchImpl: anon.fetchImpl }).get('/u');
  assert.equal(anon.calls[0].headers.authorization, undefined);
  assert.equal(anon.calls[0].url, 'https://api.github.com/u');
});

test('client: all() follows Link headers and unwraps search results; pages() can stop early', async () => {
  const next = 'https://api.github.com/search/issues?q=x&page=2';
  const { calls, fetchImpl } = recorder([{ status: 200, body: { items: [1, 2] }, link: `<${next}>; rel="next", <${next}>; rel="last"` }, { status: 200, body: { items: [3] } }]);
  const gh = client({ token: 't', fetchImpl });
  assert.deepEqual(await gh.all('/search/issues?q=x'), [1, 2, 3]);
  assert.equal(calls[0].url, 'https://api.github.com/search/issues?q=x&per_page=100');
  assert.equal(calls[1].url, next);
  const p = recorder([{ status: 200, body: [1], link: '<https://api.github.com/l?page=2>; rel="next"' }, { status: 200, body: { items: [2] } }]);
  const seen = [];
  for await (const page of client({ token: 't', fetchImpl: p.fetchImpl }).pages('/l')) seen.push(page);
  assert.deepEqual(seen, [[1], [2]]);
  assert.equal(p.calls[0].url, 'https://api.github.com/l?per_page=100');
});

test('isBot, isPlatform: only the workflow account carries state', () => {
  assert.equal(isBot({ user: { login: 'x', type: 'Bot' } }), true);
  assert.equal(isBot({ user: { login: 'renovate[bot]', type: 'User' } }), true);
  assert.equal(isBot({ user: { login: 'alice', type: 'User' } }), false);
  assert.equal(isBot({}), false);
  assert.equal(isPlatform({ user: { login: 'github-actions[bot]' } }), true);
  assert.equal(isPlatform({ user: { login: 'evil[bot]' } }), false);
});

test('loadState ignores state comments from other accounts; saveState skips identical bodies', async () => {
  const body = renderState({ ...emptyState(), pr: 4 });
  const { calls, fetchImpl } = recorder([{ status: 200, body: [{ id: 1, user: { login: 'mallory' }, body }, { id: 2, user: { login: 'github-actions[bot]' }, body }] }]);
  const gh = client({ token: 't', fetchImpl });
  const ctx = await loadState(gh, 'o/r', 1);
  assert.equal(ctx.stateComment.id, 2);
  assert.equal(ctx.state.pr, 4);
  assert.equal(await saveState(gh, 'o/r', 1, ctx.stateComment, ctx.state), ctx.stateComment);
  assert.equal(calls.length, 1, 'no PATCH for an unchanged state');
});

test('setClaimedLabel adds or removes only when needed (names or label objects)', async () => {
  const { calls, fetchImpl } = recorder([{ status: 200 }, { status: 404, body: { message: 'Label does not exist' } }]);
  const gh = client({ token: 't', fetchImpl });
  await setClaimedLabel(gh, 'o/r', 1, true, ['task', 'contrib:claimed']);
  await setClaimedLabel(gh, 'o/r', 1, false, [{ name: 'task' }]);
  assert.equal(calls.length, 0);
  await setClaimedLabel(gh, 'o/r', 1, true, [{ name: 'task' }]);
  await setClaimedLabel(gh, 'o/r', 1, false, ['contrib:claimed']); // a 404 on removal is not an error
  assert.deepEqual(calls.map((c) => [c.method, c.url.replace('https://api.github.com', '')]), [['POST', '/repos/o/r/issues/1/labels'], ['DELETE', '/repos/o/r/issues/1/labels/contrib%3Aclaimed']]);
});

test('readConfig reads a ref and returns null when absent', async () => {
  const { calls, fetchImpl } = recorder([{ status: 200, body: { content: Buffer.from('category: civic\n').toString('base64') } }, { status: 404, body: { message: 'Not Found' } }]);
  const gh = client({ token: 't', fetchImpl });
  assert.equal(await readConfig(gh, 'o/r', 'abc123'), 'category: civic\n');
  assert.match(calls[0].url, /contents\/\.contrib-ai\.yml\?ref=abc123$/);
  assert.equal(await readConfig(gh, 'o/r'), null);
});
