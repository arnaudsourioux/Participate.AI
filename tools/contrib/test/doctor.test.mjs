import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { parse } from 'yaml';
import { fakeGitHub, GOOD_SETTINGS } from './fake-github.mjs';
import { client } from '../lib/github.mjs';
import { validateConfig, doctor, checkSettings, formatResult, parseDoctorArgs } from '../lib/doctor.mjs';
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
  assert.deepEqual(r.map((x) => x.ok), [false, false, true, true, true]);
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

const LINK = 'https://github.com/o/r/settings/actions';
const ready = async (settings) => {
  const fake = fakeGitHub({ repo: 'o/r', config: 'category: civic\n', settings });
  await ensureLabels(gh(fake), 'o/r', { log: () => {} });
  return fake;
};
const settingsLines = async (settings, opts) => (await doctor(gh(await ready(settings)), 'o/r', opts)).slice(2);

test('doctor settings: all ok', async () => {
  const r = await settingsLines({});
  assert.deepEqual(r.map(formatResult), ['ok: actions: enabled', 'ok: workflow token: read-only by default', 'ok: fork PR approval: first_time_contributors']);
  assert.ok((await settingsLines({ 'fork-pr-contributor-approval': { approval_policy: 'all_external_contributors' } })).every((x) => x.ok && !x.warn));
  assert.ok((await settingsLines({ workflow: { default_workflow_permissions: 'read' } })).every((x) => x.ok), 'can_approve may be absent');
});

test('doctor settings: each wrong setting fails with the option to change and the link', async () => {
  const cases = [
    [{ permissions: { enabled: false } }, 'actions', /"Actions permissions".*"Allow all actions and reusable workflows"/],
    [{ permissions: { enabled: true, allowed_actions: 'local_only' } }, 'actions', /"Allow o actions and reusable workflows" blocks/],
    [{ workflow: { default_workflow_permissions: 'write', can_approve_pull_request_reviews: false } }, 'workflow token', /"Read repository contents and packages permissions"/],
    [{ 'fork-pr-contributor-approval': { approval_policy: 'first_time_contributors_new_to_github' } }, 'fork PR approval', /"Require approval for first-time contributors" or stricter/],
  ];
  for (const [settings, check, re] of cases) {
    const bad = (await settingsLines(settings)).filter((x) => !x.ok);
    assert.equal(bad.length, 1, check);
    assert.equal(bad[0].check, check);
    assert.match(bad[0].message, re);
    assert.ok(bad[0].message.endsWith(LINK), bad[0].message);
  }
});

test('doctor settings: workflows allowed to approve PRs is a warning, not a failure', async () => {
  const r = await settingsLines({ workflow: { default_workflow_permissions: 'read', can_approve_pull_request_reviews: true } });
  const w = r.filter((x) => x.warn);
  assert.equal(w.length, 1); assert.ok(w[0].ok);
  assert.match(formatResult(w[0]), /^warn: workflow token: .*untick "Allow GitHub Actions to create and approve pull requests" https:\/\/github\.com\/o\/r\/settings\/actions$/);
});

test('doctor settings: 403 and 404 on each endpoint fail closed', async () => {
  for (const key of Object.keys(GOOD_SETTINGS)) for (const status of [403, 404]) {
    const bad = (await settingsLines({ [key]: status })).filter((x) => !x.ok);
    assert.equal(bad.length, 1, `${key} ${status}`);
    assert.match(bad[0].message, new RegExp(`^cannot read \\(admin token needed; HTTP ${status}\\).*--skip-settings`));
    assert.ok(bad[0].message.endsWith(LINK));
  }
});

test('doctor settings: other HTTP errors are thrown, not reported as ok', async () => {
  const fake = await ready({});
  fake.failOn = [/actions\/permissions\/workflow/];
  await assert.rejects(doctor(gh(fake), 'o/r'), /500/);
});

test('doctor settings: unexpected values fail with the value shown', async () => {
  const cases = [
    [{ permissions: { enabled: 'yes' } }, /enabled="yes"/],
    [{ permissions: {} }, /enabled=undefined/],
    [{ workflow: { default_workflow_permissions: 'admin', can_approve_pull_request_reviews: false } }, /default_workflow_permissions="admin"/],
    [{ workflow: { default_workflow_permissions: 'read', can_approve_pull_request_reviews: 'no' } }, /can_approve_pull_request_reviews="no"/],
    [{ 'fork-pr-contributor-approval': { approval_policy: 'nobody' } }, /approval_policy="nobody"/],
    [{ 'fork-pr-contributor-approval': null }, /approval_policy=undefined/],
  ];
  for (const [settings, re] of cases) {
    const bad = (await settingsLines(settings)).filter((x) => !x.ok);
    assert.equal(bad.length, 1, String(re)); assert.match(bad[0].message, re); assert.ok(bad[0].message.endsWith(LINK));
  }
});

test('doctor settings: --skip-settings reads no settings endpoint', async () => {
  const fake = await ready({ permissions: 403, workflow: 403, 'fork-pr-contributor-approval': 403 });
  const r = await doctor(gh(fake), 'o/r', parseDoctorArgs(['--skip-settings']));
  assert.deepEqual(r.map((x) => x.check), ['.contrib-ai.yml', 'labels']);
  assert.ok(r.every((x) => x.ok));
  assert.deepEqual(parseDoctorArgs([]), { skipSettings: false });
  assert.throws(() => parseDoctorArgs(['--skip']), /unknown doctor argument "--skip"/);
});

test('doctor settings: the link is built only from a valid owner/repo', async () => {
  for (const bad of ['o/r/x', 'o', 'o/r?x', 'evil.com/o/r', '../o/r']) {
    assert.throws(() => checkSettings(bad, { actions: { status: 404 }, workflow: { status: 404 }, forkApproval: { status: 404 } }), /owner\/name/, bad);
    await assert.rejects(doctor(gh(fakeGitHub({ repo: 'o/r' })), bad), /owner\/name/, bad);
  }
});
