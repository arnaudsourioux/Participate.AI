import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { parse } from 'yaml';
import { fakeGitHub } from './fake-github.mjs';
import { client } from '../lib/github.mjs';
import { validateConfig, doctor } from '../lib/doctor.mjs';
import { ensureLabels } from '../lib/seed.mjs';
import { mergeConfig } from '../lib/core.mjs';

test('validateConfig: this repository\'s config and an empty one are valid', async () => {
  const own = parse(await readFile(new URL('../../../.contrib-ai.yml', import.meta.url), 'utf8'));
  assert.deepEqual(validateConfig(own), []);
  assert.deepEqual(validateConfig({}), []);
});

test('validateConfig: each kind of error is reported', () => {
  const errors = validateConfig({
    category: 'fun', colour: 'red', lease: { minutes: 0, max_active: 'x', speed: 1 },
    metadata: { mode: 'strict' }, paths: { allow: '**', deny: [1] }, review: { stale_days: -1, x: 1 }, verifier: 3, auto_merge: 'yes',
  });
  for (const e of ['unknown key "colour"', 'category must be', 'lease.minutes must be a positive number', 'lease.max_active must be',
    'unknown key "lease.speed"', 'metadata.mode must be', 'paths.allow must be', 'paths.deny must be', 'review.stale_days must be', 'unknown key "review.x"', 'verifier must be', 'auto_merge must be'])
    assert.ok(errors.some((x) => x.startsWith(e)), e);
  assert.deepEqual(validateConfig(null), ['config must be a YAML mapping']);
  assert.deepEqual(validateConfig(['a']), ['config must be a YAML mapping']);
  assert.deepEqual(validateConfig({ lease: 5, metadata: 'warn', paths: ['**'], review: true }), ['lease must be a mapping', 'metadata must be a mapping', 'paths must be a mapping', 'review must be a mapping']);
  assert.deepEqual(validateConfig({ verifier: null, metadata: {}, paths: {} }), [], 'optional keys may be empty');
  // Every default the platform uses passes its own validator.
  assert.deepEqual(validateConfig({ ...mergeConfig({}), verifier: null }), []);
  assert.deepEqual(validateConfig({ review: { stale_days: 3, peer_reviews: 2, review_minutes: 60, min_merged_prs: 0 } }), []);
  assert.deepEqual(validateConfig({ review: { peer_reviews: 1.5, min_merged_prs: -1, review_minutes: 0 } }), ['review.peer_reviews must be a non-negative integer', 'review.min_merged_prs must be a non-negative integer', 'review.review_minutes must be a positive number']);
});

const gh = (fake) => client({ token: 'x', fetchImpl: fake.fetch });

test('doctor: missing config and labels', async () => {
  const fake = fakeGitHub({ repo: 'o/r' });
  const r = await doctor(gh(fake), 'o/r');
  assert.deepEqual(r.map((x) => x.ok), [false, false]);
  assert.match(r[0].message, /missing/);
  assert.match(r[1].message, /task, task:proposed, contrib:claimed.*contrib labels/);
});

test('doctor: invalid YAML and invalid config are errors', async () => {
  for (const config of ['category: [unclosed', 'category: fun']) {
    const r = await doctor(gh(fakeGitHub({ repo: 'o/r', config })), 'o/r');
    assert.equal(r[0].ok, false, config);
  }
});

test('doctor: valid setup passes', async () => {
  const fake = fakeGitHub({ repo: 'o/r', config: 'category: civic\nlease:\n  minutes: 60\n' });
  await ensureLabels(gh(fake), 'o/r', { log: () => {} });
  assert.ok((await doctor(gh(fake), 'o/r')).every((x) => x.ok));
});
