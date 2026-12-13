import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openLedger, toMicros } from '../lib/ledger.mjs';
import { createProxy } from '../lib/server.mjs';
import { startFakeUpstream } from './fake-upstream.mjs';

const table = { models: { 'test-small': { input: 1, output: 5, cache_write: 1.25, cache_read: 0.1 } } };
let up, proxy, base, ledger, logs;

async function startProxy(capUsd) {
  if (proxy) await new Promise((r) => { proxy.closeAllConnections(); proxy.close(r); });
  ledger = openLedger({ dir: fs.mkdtempSync(path.join(os.tmpdir(), 'proxy-')), capUsd });
  logs = [];
  proxy = createProxy({ ledger, table, apiKey: 'sk-real-secret', upstream: up.url, log: (m) => logs.push(m) });
  await new Promise((r) => proxy.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${proxy.address().port}`;
}
const call = (body, { path: p = '/v1/messages', method = 'POST', headers = {} } = {}) => fetch(base + p, {
  method, headers: { 'content-type': 'application/json', 'anthropic-version': '2023-06-01', 'x-api-key': 'agent-fake', ...headers },
  body: method === 'POST' ? JSON.stringify(body) : undefined,
});
const msg = (o = {}) => ({ model: 'test-small', max_tokens: 100, messages: [{ role: 'user', content: 'hello' }], ...o });
const micros = () => { const s = ledger.status(); return { spent: toMicros(s.spent_usd), reserved: toMicros(s.reserved_usd) }; };
const until = async (f) => { for (let i = 0; i < 100 && !f(); i++) await new Promise((r) => setTimeout(r, 10)); };

before(async () => { up = await startFakeUpstream(); });
after(async () => { await new Promise((r) => { proxy.closeAllConnections(); proxy.close(r); }); await up.close(); });
beforeEach(async () => { Object.assign(up.state, { requests: [], mode: 'ok', usage: { input_tokens: 10, output_tokens: 5 }, delayMs: 0 }); await startProxy(1); });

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
  const worst = Math.ceil(Buffer.byteLength(JSON.stringify(msg())) * 1.25 + 100 * 5);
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
  const worst = Math.ceil(Buffer.byteLength(JSON.stringify(msg({ stream: true }))) * 1.25 + 100 * 5);
  assert.deepEqual(micros(), { spent: worst, reserved: 0 });
});

test('upstream error or missing usage keeps the full reservation', async () => {
  const worst = Math.ceil(Buffer.byteLength(JSON.stringify(msg())) * 1.25 + 100 * 5);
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
