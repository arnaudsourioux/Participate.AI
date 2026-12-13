import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openLedger, toMicros } from '../lib/ledger.mjs';
import { createProxy } from '../lib/server.mjs';
import { startFakeUpstream } from './fake-upstream.mjs';

const TOKEN = 'local-client-token';
const auth = { 'x-api-key': TOKEN };
const table = { models: { 'test-small': { input: 1, output: 5, cache_write: 1.25, cache_read: 0.1 } } };
let up, proxy, base, ledger, logs;
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'proxy-'));
const tmp = () => fs.mkdtempSync(path.join(root, 'l-'));

async function startProxy(capUsd) {
  if (proxy) await new Promise((r) => { proxy.closeAllConnections(); proxy.close(r); });
  ledger = openLedger({ dir: tmp(), capUsd });
  logs = [];
  proxy = createProxy({ ledger, table, apiKey: 'sk-real-secret', clientToken: TOKEN, upstream: up.url, log: (m) => logs.push(m) });
  await new Promise((r) => proxy.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${proxy.address().port}`;
}
const call = (body, { path: p = '/v1/messages', method = 'POST', headers = {} } = {}) => fetch(base + p, {
  method, headers: { 'content-type': 'application/json', 'anthropic-version': '2023-06-01', 'x-api-key': TOKEN, ...headers },
  body: method === 'POST' ? JSON.stringify(body) : undefined,
});
const msg = (o = {}) => ({ model: 'test-small', max_tokens: 100, messages: [{ role: 'user', content: 'hello' }], ...o });
const micros = () => { const s = ledger.status(); return { spent: toMicros(s.spent_usd), reserved: toMicros(s.reserved_usd) }; };
/** Wait for a condition set by the proxy after the response is sent; fail clearly instead of asserting on stale values. */
const until = async (f, what = 'condition') => {
  for (let i = 0; i < 200; i++) { if (f()) return; await new Promise((r) => setTimeout(r, 10)); }
  assert.fail(`timed out waiting for ${what}`);
};
const worstOf = (b) => Math.ceil(Buffer.byteLength(JSON.stringify(b)) * 1.25 + b.max_tokens * 5);

before(async () => { up = await startFakeUpstream(); });
after(async () => { await new Promise((r) => { proxy.closeAllConnections(); proxy.close(r); }); await up.close(); fs.rmSync(root, { recursive: true, force: true }); });
beforeEach(async () => { Object.assign(up.state, { requests: [], mode: 'ok', usage: { input_tokens: 10, output_tokens: 5 }, delayMs: 0, answerModel: null, upstreamClosed: false }); await startProxy(1); });

test('allowed call is forwarded with the real key and settled at the actual cost', async () => {
  const r = await call(msg());
  assert.equal(r.status, 200);
  assert.equal((await r.json()).content[0].text, 'hi');
  assert.equal(up.state.requests[0].headers['x-api-key'], 'sk-real-secret');
  assert.equal(up.state.requests[0].headers['anthropic-version'], '2023-06-01');
  assert.deepEqual(micros(), { spent: 10 * 1 + 5 * 5, reserved: 0 });
});

test('streaming call is settled from message_start and message_delta usage', async () => {
  up.state.usage = { input_tokens: 20, output_tokens: 7, cache_read_input_tokens: 100 };
  const r = await call(msg({ stream: true }));
  const text = await r.text();
  assert.match(text, /message_stop/);
  await until(() => micros().reserved === 0);
  assert.deepEqual(micros(), { spent: 20 + 35 + 10, reserved: 0 });
});

test('call over the cap gets 402 without reaching upstream', async () => {
  await startProxy(0.0001); // 100 micros; worst case of msg() is far above
  const r = await call(msg());
  assert.equal(r.status, 402);
  assert.equal((await r.json()).error.type, 'budget_exceeded');
  assert.equal(up.state.requests.length, 0);
});

test('requests the price table cannot bound are refused before upstream', async () => {
  for (const b of [msg({ model: 'unknown' }), msg({ max_tokens: undefined }), msg({ tools: [{ type: 'web_search_20250305', name: 'web_search' }] })]) {
    assert.equal((await call(b)).status, 400);
  }
  assert.equal(up.state.requests.length, 0);
});

test('20 concurrent calls never exceed the cap', async () => {
  const worst = worstOf(msg());
  await startProxy((worst * 7 + 10) / 1e6); // room for 7 reservations at once
  up.state.delayMs = 50;
  const rs = await Promise.all(Array.from({ length: 20 }, () => call(msg())));
  const ok = rs.filter((r) => r.status === 200).length;
  assert.ok(ok >= 7 && ok < 20, `ok=${ok}`);
  assert.ok(rs.every((r) => r.status === 200 || r.status === 402));
  await Promise.all(rs.map((r) => r.arrayBuffer()));
  await until(() => micros().reserved === 0);
  const s = ledger.status();
  assert.ok(s.spent_usd + s.reserved_usd <= s.cap_usd);
  assert.equal(up.state.requests.length, ok);
});

test('stream cut mid-way keeps the full reservation', async () => {
  up.state.mode = 'cut';
  const r = await call(msg({ stream: true }));
  await r.text().catch(() => {});
  await until(() => micros().reserved === 0);
  const worst = worstOf(msg({ stream: true }));
  assert.deepEqual(micros(), { spent: worst, reserved: 0 });
});

test('upstream error or missing usage keeps the full reservation', async () => {
  const worst = worstOf(msg());
  up.state.mode = 'error';
  assert.equal((await call(msg())).status, 529);
  up.state.mode = 'no-usage';
  assert.equal((await call(msg())).status, 200);
  await until(() => micros().reserved === 0);
  assert.deepEqual(micros(), { spent: 2 * worst, reserved: 0 });
});

test('unknown routes get 403; count_tokens is forwarded without spending', async () => {
  for (const [p, method] of [['/v1/models', 'GET'], ['/v1/messages/batches', 'POST'], ['/v1/complete', 'POST'], ['/v1/messages', 'GET']]) {
    assert.equal((await call(msg(), { path: p, method })).status, 403, p);
  }
  const r = await call(msg(), { path: '/v1/messages/count_tokens' });
  assert.equal((await r.json()).input_tokens, 3);
  assert.deepEqual(micros(), { spent: 0, reserved: 0 });
});

test('GET /budget reports the ledger and never the key', async () => {
  await call(msg());
  const r = await call(null, { path: '/budget', method: 'GET' });
  const j = await r.json();
  assert.deepEqual(Object.keys(j).sort(), ['cap_usd', 'remaining_usd', 'reserved_usd', 'spent_usd', 'state']);
  assert.equal(j.spent_usd, 35 / 1e6);
  assert.ok(!JSON.stringify(logs).includes('sk-real-secret'));
});

test('only allow-listed headers reach upstream; the agent\'s key, cookies and query string do not', async () => {
  await call(msg(), { path: '/v1/messages?beta=true&key=x', headers: { authorization: 'Bearer agent-token', cookie: 'a=b', 'x-forwarded-for': '1.2.3.4', 'anthropic-beta': 'tools-2024' } });
  const { url, headers } = up.state.requests[0];
  assert.equal(url, '/v1/messages');
  assert.equal(headers['x-api-key'], 'sk-real-secret');
  assert.equal(headers['anthropic-beta'], 'tools-2024');
  for (const h of ['authorization', 'cookie', 'x-forwarded-for']) assert.equal(headers[h], undefined, h);
});

test('upstream unreachable: 502 and the full reservation is kept', async () => {
  const deadUp = await startFakeUpstream();
  await deadUp.close(); // nothing listens on that port any more
  const l = openLedger({ dir: tmp(), capUsd: 1 });
  const p = createProxy({ ledger: l, table, apiKey: 'k', clientToken: TOKEN, upstream: `${deadUp.url}/`, log: () => {} });
  await new Promise((r) => p.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${p.address().port}`;
  try {
    const r = await fetch(`${url}/v1/messages`, { method: 'POST', headers: auth, body: JSON.stringify(msg()) });
    assert.equal(r.status, 502);
    assert.equal((await r.json()).error.message, 'budget proxy: upstream unreachable');
    assert.equal(toMicros(l.status().spent_usd), worstOf(msg()));
    assert.equal((await fetch(`${url}/v1/messages/count_tokens`, { method: 'POST', headers: auth, body: '{}' })).status, 502);
  } finally { await new Promise((r) => { p.closeAllConnections(); p.close(r); }); }
});

test('stream without message_stop, or unreadable JSON, keeps the full reservation', async () => {
  for (const [mode, b] of [['no-stop', msg({ stream: true })], ['garbage', msg()]]) {
    await startProxy(1);
    up.state.mode = mode;
    const r = await call(b);
    assert.equal(r.status, 200, mode);
    await r.text();
    await until(() => micros().reserved === 0, `${mode} settlement`);
    assert.equal(micros().spent, worstOf(b), mode);
    assert.ok(logs.some((m) => /full reservation kept/.test(m)), mode);
  }
});

test('client disconnects mid-stream: upstream call aborted, full reservation kept', async () => {
  up.state.mode = 'hang';
  const ac = new AbortController();
  const r = await fetch(`${base}/v1/messages`, { method: 'POST', headers: auth, body: JSON.stringify(msg({ stream: true })), signal: ac.signal });
  const reader = r.body.getReader();
  await reader.read(); // message_start has arrived
  ac.abort();
  await until(() => micros().reserved === 0, 'settlement after disconnect');
  assert.equal(micros().spent, worstOf(msg({ stream: true })));
  assert.ok(logs.some((m) => /client closed/.test(m)));
  await until(() => up.state.upstreamClosed, 'upstream connection closed');
});

test('a model alias in the answer does not change the price', async () => {
  up.state.answerModel = 'test-small-20991231';
  assert.equal((await call(msg())).status, 200);
  await until(() => micros().reserved === 0);
  assert.deepEqual(micros(), { spent: 35, reserved: 0 });
  assert.ok(logs.some((m) => /upstream answered with model test-small-20991231/.test(m)));
});

test('actual cost above the reservation blocks every later call', async () => {
  up.state.usage = { input_tokens: 10_000_000, output_tokens: 0 }; // more than the body can hold: provider misbehaving
  assert.equal((await call(msg())).status, 200);
  await until(() => ledger.status().state === 'breached', 'breach');
  assert.ok(logs.some((m) => /ledger blocked/.test(m)));
  const r = await call(msg());
  assert.equal(r.status, 402);
  assert.match((await r.json()).error.message, /operator review/);
  assert.equal((await (await call(null, { path: '/budget', method: 'GET' })).json()).state, 'breached');
  assert.equal(up.state.requests.length, 1);
});

test('request bodies: non-object JSON is refused, oversized bodies get 413', async () => {
  for (const raw of ['null', '42', '"x"', '[]']) {
    const r = await fetch(`${base}/v1/messages`, { method: 'POST', headers: auth, body: raw });
    assert.equal(r.status, 400, raw);
  }
  const big = await fetch(`${base}/v1/messages`, { method: 'POST', headers: auth, body: Buffer.alloc(32 * 1024 * 1024 + 1, 32) }).catch((e) => e);
  // The proxy answers 413 and drops the connection; depending on timing the client sees the status or a reset.
  assert.ok(big.status === 413 || big instanceof Error, String(big.status || big));
  assert.equal(up.state.requests.length, 0);
  assert.deepEqual(micros(), { spent: 0, reserved: 0 });
});

test('internal errors answer 500 without details; a missing key refuses to start', async () => {
  const broken = { reserve: () => { throw new Error('disk on fire'); } };
  const seen = [];
  const p = createProxy({ ledger: broken, table, apiKey: 'k', clientToken: TOKEN, upstream: up.url, log: (m) => seen.push(m) });
  await new Promise((r) => p.listen(0, '127.0.0.1', r));
  try {
    const r = await fetch(`http://127.0.0.1:${p.address().port}/v1/messages`, { method: 'POST', headers: auth, body: JSON.stringify(msg()) });
    assert.equal(r.status, 500);
    assert.equal((await r.json()).error.message, 'budget proxy: internal error');
    assert.deepEqual(seen, ['internal error: disk on fire']);
  } finally { await new Promise((r) => { p.closeAllConnections(); p.close(r); }); }
  assert.throws(() => createProxy({ ledger, table, apiKey: '', clientToken: TOKEN }), /no upstream API key/);
  assert.throws(() => createProxy({ ledger, table, apiKey: 'k' }), /no client token/);
});

test('client token: missing or wrong gets 401 and reserves nothing; both header forms pass; never forwarded', async () => {
  const bad = [
    {},
    { 'x-api-key': 'wrong' },
    { 'x-api-key': TOKEN + 'x' },
    { authorization: `Bearer ${TOKEN.slice(1)}` },
    { authorization: TOKEN }, // no Bearer scheme
    { authorization: `Basic ${TOKEN}` },
  ];
  for (const headers of bad) {
    for (const [p, method] of [['/v1/messages', 'POST'], ['/v1/messages/count_tokens', 'POST'], ['/budget', 'GET'], ['/v1/models', 'GET']]) {
      const r = await fetch(base + p, { method, headers, body: method === 'POST' ? JSON.stringify(msg()) : undefined });
      assert.equal(r.status, 401, `${JSON.stringify(headers)} ${p}`);
      const j = await r.json();
      assert.deepEqual([j.type, j.error.type], ['error', 'authentication_error']);
      assert.ok(!JSON.stringify(j).includes(TOKEN));
    }
  }
  assert.equal(up.state.requests.length, 0);
  assert.deepEqual(micros(), { spent: 0, reserved: 0 });

  for (const headers of [{ 'x-api-key': TOKEN }, { authorization: `Bearer ${TOKEN}` }]) {
    const r = await fetch(`${base}/v1/messages`, { method: 'POST', headers, body: JSON.stringify(msg()) });
    assert.equal(r.status, 200, JSON.stringify(headers));
    await r.arrayBuffer();
    assert.equal((await fetch(`${base}/budget`, { headers })).status, 200);
  }
  assert.equal(up.state.requests.length, 2);
  for (const { headers } of up.state.requests) {
    assert.equal(headers['x-api-key'], 'sk-real-secret');
    assert.equal(headers.authorization, undefined);
    assert.ok(!JSON.stringify(headers).includes(TOKEN));
  }
  assert.ok(!JSON.stringify(logs).includes(TOKEN));
});
