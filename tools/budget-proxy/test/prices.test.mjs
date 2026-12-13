import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { signPriceTable, loadPriceTable, worstCaseCost, actualCost, canonicalJson } from '../lib/prices.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const base = JSON.parse(fs.readFileSync(path.join(here, 'fixtures/prices.json'), 'utf8'));
const { privateKey, publicKey } = crypto.generateKeyPairSync('ed25519');
const NOW = Date.parse('2026-12-13T12:00:00Z');
const signed = (issued_at = '2026-12-10T00:00:00Z', models = base.models) => signPriceTable({ issued_at, models }, privateKey);
const load = (t, o = {}) => loadPriceTable(t, { publicKey, now: NOW, ...o });
const table = load(signed()).table;
const body = (o) => JSON.stringify({ model: 'test-small', max_tokens: 1000, messages: [{ role: 'user', content: 'hello' }], ...o });

test('canonical JSON sorts keys', () => {
  assert.equal(canonicalJson({ b: 1, a: { d: [2, { f: 1, e: 0 }], c: 'x' } }), '{"a":{"c":"x","d":[2,{"e":0,"f":1}]},"b":1}');
});

test('valid signed table loads (also from a JSON string)', () => {
  assert.equal(load(signed()).ok, true);
  assert.equal(load(JSON.stringify(signed())).ok, true);
});

test('tampered, unsigned, wrong key, expired, future tables are refused', () => {
  const t = signed();
  t.models = structuredClone(t.models); t.models['test-small'].output = 0.01;
  assert.match(load(t).reason, /signature/);
  assert.match(load({ ...signed(), signature: undefined }).reason, /not signed/);
  assert.match(load(signed(), { publicKey: crypto.generateKeyPairSync('ed25519').publicKey }).reason, /signature/);
  assert.match(load(signed('2026-11-01T00:00:00Z')).reason, /older than 30 days/);
  assert.equal(load(signed('2026-11-01T00:00:00Z'), { maxAgeDays: 60 }).ok, true);
  assert.match(load(signed('2027-01-01T00:00:00Z')).reason, /future/);
  assert.match(load(signed(undefined, { m: { input: -1, output: 1, cache_write: 1, cache_read: 1 } })).reason, /invalid prices/);
  assert.match(load(signed()).ok && load(signed(), { publicKey: undefined }).reason, /public key/);
  assert.equal(load('not json').ok, false);
  assert.equal(load(null).ok, false);
});

test('worst case: body bytes at the highest input price + max_tokens at output price', () => {
  const b = body();
  const r = worstCaseCost(table, b);
  assert.equal(r.ok, true);
  assert.equal(r.micros, Math.ceil(Buffer.byteLength(b) * 1.25 + 1000 * 5));
  // Long-context prices are used for the worst case of a model that has them.
  const big = body({ model: 'test-large' });
  assert.equal(worstCaseCost(table, big).micros, Math.ceil(Buffer.byteLength(big) * 7.5 + 1000 * 22.5));
  // UTF-8 bytes, not characters.
  assert.equal(worstCaseCost(table, body({ messages: [{ role: 'user', content: 'é'.repeat(100) }] })).micros > worstCaseCost(table, body({ messages: [{ role: 'user', content: 'e'.repeat(100) }] })).micros, true);
  // OpenAI name for max_tokens.
  assert.equal(worstCaseCost(table, JSON.stringify({ model: 'test-small', max_completion_tokens: 10 })).ok, true);
});

test('worst case fails closed', () => {
  const cases = [
    [null, body(), /no price table/],
    [table, 'nope', /not JSON/],
    [table, body({ model: 'other' }), /unknown model/],
    [table, body({ model: 'toString' }), /unknown model/],
    [table, body({ max_tokens: undefined }), /max_tokens/],
    [table, body({ max_tokens: 1.5 }), /max_tokens/],
    [table, body({ max_tokens: '100' }), /max_tokens/],
    [table, body({ tools: [{ name: 'f', input_schema: {} }, { type: 'web_search_20250305', name: 'web_search' }] }), /tool type/],
    [table, body({ mcp_servers: [] }), /mcp_servers/],
    [table, body({ n: 2 }), /n > 1/],
    [table, body({ service_tier: 'auto' }), /service_tier/],
  ];
  for (const [t, b, re] of cases) assert.match(worstCaseCost(t, b).reason, re, b);
  assert.equal(worstCaseCost(table, body({ tools: [{ name: 'f', input_schema: {} }, { type: 'custom', name: 'g' }] })).ok, true);
});

test('actual cost from Anthropic and OpenAI usage', () => {
  assert.deepEqual(actualCost(table, 'test-small', { input_tokens: 100, output_tokens: 10, cache_creation_input_tokens: 40, cache_read_input_tokens: 1000 }), { ok: true, micros: 100 + 50 + 50 + 100 });
  assert.deepEqual(actualCost(table, 'test-small', { prompt_tokens: 1100, completion_tokens: 10, prompt_tokens_details: { cached_tokens: 1000 } }), { ok: true, micros: 100 + 50 + 100 });
  assert.equal(actualCost(table, 'test-large', { input_tokens: 250000, output_tokens: 1 }).micros, Math.ceil(250000 * 6 + 22.5));
  assert.equal(actualCost(table, 'test-large', { input_tokens: 1000, output_tokens: 1 }).micros, 3000 + 15);
  assert.match(actualCost(table, 'nope', { input_tokens: 1, output_tokens: 1 }).reason, /unknown model/);
  assert.match(actualCost(table, 'test-small', undefined).reason, /no usage/);
  assert.match(actualCost(table, 'test-small', { foo: 1 }).reason, /unrecognised/);
  assert.match(actualCost(table, 'test-small', { input_tokens: 1, output_tokens: 1, server_tool_use: { web_search_requests: 1 } }).reason, /server tool/);
});

// Invariant used by the proxy: for any usage the provider can bill (input tokens
// cannot exceed body bytes, output cannot exceed max_tokens), actual <= worst case.
test('property: worst case is always >= actual cost', () => {
  let seed = 7;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
  for (let i = 0; i < 2000; i++) {
    const model = rnd() < 0.5 ? 'test-small' : 'test-large';
    const text = 'x'.repeat(Math.floor(rnd() * 5000));
    const maxTokens = 1 + Math.floor(rnd() * 64000);
    const b = body({ model, max_tokens: maxTokens, messages: [{ role: 'user', content: text }] });
    const w = worstCaseCost(table, b);
    const bytes = Buffer.byteLength(b);
    // Split up to `bytes` input tokens between plain, cache write and cache read.
    const total = Math.floor(rnd() * bytes) + 1;
    const cw = Math.floor(rnd() * total), cr = Math.floor(rnd() * (total - cw));
    const usage = { input_tokens: total - cw - cr, cache_creation_input_tokens: cw, cache_read_input_tokens: cr, output_tokens: Math.floor(rnd() * (maxTokens + 1)) };
    const a = actualCost(table, model, usage);
    assert.ok(a.micros <= w.micros, `${i}: ${a.micros} > ${w.micros}`);
  }
});

test('sign-prices CLI: keygen then sign gives a loadable table', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'prices-'));
  const cli = path.join(here, '../bin/sign-prices.mjs');
  execFileSync(process.execPath, [cli, '--keygen', dir]);
  const out = path.join(dir, 'signed.json');
  execFileSync(process.execPath, [cli, path.join(here, 'fixtures/prices.json'), path.join(dir, 'price-key.pem'), out]);
  const r = loadPriceTable(fs.readFileSync(out, 'utf8'), { publicKey: fs.readFileSync(path.join(dir, 'price-key.pub.pem'), 'utf8') });
  assert.equal(r.ok, true, r.reason);
  assert.equal((fs.statSync(path.join(dir, 'price-key.pem')).mode & 0o777).toString(8), '600');
});
