// Smoke tests of the real proxy process (bin/budget-proxy.mjs): configuration refusals,
// start-up, one billed call through the fake upstream, clean stop on SIGTERM, restart.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { signPriceTable } from '../lib/prices.mjs';
import { openLedger } from '../lib/ledger.mjs';
import { startFakeUpstream } from './fake-upstream.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const BIN = path.join(here, '../bin/budget-proxy.mjs');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'proxy-cli-'));
const file = (name, text) => { const f = path.join(dir, name); fs.writeFileSync(f, text); return f; };

const { privateKey, publicKey } = crypto.generateKeyPairSync('ed25519');
const models = JSON.parse(fs.readFileSync(path.join(here, 'fixtures/prices.json'), 'utf8')).models;
const PRICES = file('prices.json', JSON.stringify(signPriceTable({ issued_at: new Date().toISOString(), models }, privateKey)));
const PUBKEY = file('pub.pem', publicKey.export({ type: 'spki', format: 'pem' }));
const KEY = file('key', 'sk-real-secret\n');

let up;
before(async () => { up = await startFakeUpstream(); });
after(async () => { await up.close(); fs.rmSync(dir, { recursive: true, force: true }); });

/** Start the proxy; resolves on its "listening" line with { url, stop() }, or on exit with { code, stderr }. */
function start(env, args = []) {
  const base = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('BUDGET_')));
  const child = spawn(process.execPath, [BIN, ...args], { env: { ...base, BUDGET_PORT: '0', ...env }, stdio: ['ignore', 'ignore', 'pipe'] });
  let stderr = '';
  const exited = new Promise((ok) => child.on('exit', (code, signal) => ok({ code, signal, stderr })));
  return new Promise((resolve) => {
    child.stderr.on('data', (d) => {
      stderr += d;
      const m = stderr.match(/http:\/\/127\.0\.0\.1:(\d+)/);
      if (m) resolve({ url: m[0], stderr: () => stderr, stop: () => { child.kill('SIGTERM'); return exited; } });
    });
    exited.then(resolve);
  });
}
const good = (extra = {}) => ({ BUDGET_CAP_USD: '1', BUDGET_DIR: path.join(dir, 'ledger'), BUDGET_PRICES: PRICES, BUDGET_PRICES_PUBKEY: PUBKEY, BUDGET_UPSTREAM_KEY_FILE: KEY, BUDGET_UPSTREAM_URL: up.url, ...extra });

test('refuses to start without a valid configuration', async () => {
  const otherKey = file('other.pem', crypto.generateKeyPairSync('ed25519').publicKey.export({ type: 'spki', format: 'pem' }));
  const badLedger = file('ledger-file', ''); // a file where the journal directory should be
  const cases = [
    [{ BUDGET_CAP_USD: '' }, /BUDGET_CAP_USD must be a positive number/],
    [{ BUDGET_CAP_USD: '-1' }, /BUDGET_CAP_USD must be a positive number/],
    [{ BUDGET_PRICES: '' }, /BUDGET_PRICES and BUDGET_PRICES_PUBKEY are required/],
    [{ BUDGET_PRICES_PUBKEY: otherKey }, /bad price table signature/],
    [{ BUDGET_PRICES_MAX_AGE_DAYS: 'abc' }, /maximum price table age/],
    [{ BUDGET_PRICES_MAX_AGE_DAYS: '-1' }, /maximum price table age/],
    [{ BUDGET_UPSTREAM_KEY_FILE: '' }, /BUDGET_UPSTREAM_KEY_FILE or BUDGET_UPSTREAM_KEY is required/],
    [{ BUDGET_DIR: badLedger }, /ledger failed: journal unreadable/],
    [{ BUDGET_CLIENT_TOKEN_FILE: file('empty-token', '\n') }, /BUDGET_CLIENT_TOKEN_FILE is empty/],
    [{}, /unknown option --accept-breach=yes/, ['--accept-breach=yes']],
  ];
  for (const [env, re, args] of cases) {
    const r = await start(good(env), args);
    assert.equal(r.code, 1, JSON.stringify(env));
    assert.match(r.stderr, re);
    assert.ok(!r.stderr.includes('sk-real-secret'));
  }
});

test('serves, bills a call, stops cleanly on SIGTERM and resumes from the journal', async () => {
  const env = good({ BUDGET_DIR: path.join(dir, 'run'), BUDGET_UPSTREAM_KEY_FILE: '', BUDGET_UPSTREAM_KEY: 'sk-real-secret' });
  const p = await start(env);
  assert.ok(p.url, p.stderr);
  assert.match(p.stderr(), /cap 1 USD, remaining 1 USD/);
  const second = await start({ ...env, BUDGET_PORT: '0' });
  assert.equal(second.code, 1, 'a second proxy on the same journal refuses to start');
  assert.match(second.stderr, /ledger failed: journal locked by .*journal\.lock \(pid \d+\)/);
  assert.ok(fs.existsSync(path.join(env.BUDGET_DIR, 'journal.lock')), 'the refused proxy leaves the lock of the running one');
  const tokenFile = path.join(dir, 'run', 'client-token');
  assert.equal(fs.statSync(tokenFile).mode & 0o777, 0o600);
  const token = fs.readFileSync(tokenFile, 'utf8').trim();
  assert.match(token, /^[\w-]{43}$/, '32 random bytes, base64url');
  const auth = { 'x-api-key': token };
  assert.equal((await fetch(`${p.url}/budget`)).status, 401);
  const r = await fetch(`${p.url}/v1/messages`, { method: 'POST', headers: { 'content-type': 'application/json', ...auth }, body: JSON.stringify({ model: 'test-small', max_tokens: 10, messages: [{ role: 'user', content: 'hi' }] }) });
  assert.equal(r.status, 200);
  await r.arrayBuffer();
  assert.equal(up.state.requests.at(-1).headers['x-api-key'], 'sk-real-secret');
  assert.ok(!JSON.stringify(up.state.requests).includes(token), 'token never reaches upstream');
  up.state.mode = 'error';
  assert.equal((await fetch(`${p.url}/v1/messages`, { method: 'POST', headers: auth, body: JSON.stringify({ model: 'test-small', max_tokens: 10 }) })).status, 529);
  up.state.mode = 'ok';
  const spent = (await (await fetch(`${p.url}/budget`, { headers: auth })).json()).spent_usd;
  assert.ok(spent > 0);
  assert.match(p.stderr(), /budget-proxy: request [\w-]+: full reservation kept \(upstream status 529\)/, 'logs go to stderr');
  const end = await p.stop();
  assert.deepEqual([end.code, end.signal], [0, null], 'clean exit');
  assert.ok(!fs.existsSync(path.join(env.BUDGET_DIR, 'journal.lock')), 'lock removed on exit');
  assert.ok(!end.stderr.includes('sk-real-secret'));
  assert.ok(!end.stderr.includes(token), 'token never logged');

  fs.chmodSync(tokenFile, 0o644); // a loosened old file must not keep its mode
  const again = await start(env);
  const token2 = fs.readFileSync(tokenFile, 'utf8').trim();
  assert.notEqual(token2, token, 'new token at each start');
  assert.equal(fs.statSync(tokenFile).mode & 0o777, 0o600);
  assert.equal((await fetch(`${again.url}/budget`, { headers: auth })).status, 401, 'old token refused');
  assert.equal((await (await fetch(`${again.url}/budget`, { headers: { authorization: `Bearer ${token2}` } })).json()).spent_usd, spent, 'spend survives a restart');
  await again.stop();
  const capChanged = await start({ ...env, BUDGET_CAP_USD: '2' });
  assert.equal(capChanged.code, 1);
  assert.match(capChanged.stderr, /cap changed/);
  assert.ok(!fs.existsSync(path.join(env.BUDGET_DIR, 'journal.lock')), 'a proxy that refuses to start releases its lock');
});

test('BUDGET_CLIENT_TOKEN_FILE supplies the token; no file is written to the journal directory', async () => {
  const ledgerDir = path.join(dir, 'with-token-file');
  const p = await start(good({ BUDGET_DIR: ledgerDir, BUDGET_CLIENT_TOKEN_FILE: file('token', 'my-local-token\n') }));
  assert.ok(p.url, p.stderr);
  try {
    assert.equal((await fetch(`${p.url}/budget`, { headers: { 'x-api-key': 'my-local-token' } })).status, 200);
    assert.equal((await fetch(`${p.url}/budget`, { headers: { 'x-api-key': 'other' } })).status, 401);
    assert.ok(!fs.existsSync(path.join(ledgerDir, 'client-token')));
  } finally {
    const end = await p.stop();
    assert.ok(!end.stderr.includes('my-local-token'));
  }
});

test('--accept-breach reopens a breached ledger once and is a no-op on a healthy one', async () => {
  const env = good({ BUDGET_DIR: path.join(dir, 'breach') });
  const journal = path.join(env.BUDGET_DIR, 'journal.jsonl');
  const acks = () => fs.readFileSync(journal, 'utf8').split('\n').filter((l) => l && JSON.parse(l).t === 'ack').length;
  const l = openLedger({ dir: env.BUDGET_DIR, capUsd: 1 });
  assert.ok(l.reserve('a', 0.1).ok);
  assert.equal(l.settle('a', 0.2).breached, true);
  l.close();

  const blocked = await start(env);
  assert.equal(blocked.code, 1);
  assert.match(blocked.stderr, /ledger breached: .*spent 0\.2 USD, reserved 0 USD, cap 1 USD.*rerun with --accept-breach/);
  assert.equal(acks(), 0, 'nothing written without the flag');

  const p = await start(env, ['--accept-breach']);
  assert.ok(p.url, p.stderr);
  assert.match(p.stderr(), /breach acknowledged by operator/);
  const token = fs.readFileSync(path.join(env.BUDGET_DIR, 'client-token'), 'utf8').trim();
  assert.equal((await (await fetch(`${p.url}/budget`, { headers: { 'x-api-key': token } })).json()).state, 'ok');
  await p.stop();
  assert.equal(acks(), 1, 'one ack entry');

  const before = fs.readFileSync(journal, 'utf8');
  const healthy = await start(env, ['--accept-breach']);
  assert.ok(healthy.url, healthy.stderr);
  assert.match(healthy.stderr(), /--accept-breach ignored: ledger is not breached, nothing written/);
  await healthy.stop();
  assert.equal(fs.readFileSync(journal, 'utf8'), before, 'healthy ledger: journal unchanged');
});
