import { test } from 'node:test';
import assert from 'node:assert/strict';
import { staleReview, missingEvidence, parseCommand, applyCommand, expire, emptyState, mergeConfig, parseMetadata, checkScope, taskPaths, decodeState, renderState, checkPullRequest, parseEffort, registryEntry } from '../lib/core.mjs';

const config = mergeConfig({});
const t0 = new Date('2026-12-14T10:00:00Z');
const at = (min) => new Date(t0.getTime() + min * 60000);
const ctx = (actor, now = t0, extra = {}) => ({ actor, now, config, ...extra });

test('commands', () => {
  assert.deepEqual(parseCommand('/claim'), { cmd: 'claim' });
  assert.deepEqual(parseCommand('Hi\n/heartbeat please'), { cmd: 'heartbeat' });
  assert.deepEqual(parseCommand('/release blocked needs #4'), { cmd: 'release', reason: 'blocked', note: 'needs #4' });
  assert.equal(parseCommand('/release whatever').reason, 'other');
  assert.equal(parseCommand('I will /claim later'), null);
});

test('exclusive claim, limit, heartbeat capped by hard limit, release', () => {
  let s = applyCommand(emptyState(), { cmd: 'claim' }, ctx('alice')).state;
  assert.equal(s.lease.user, 'alice');
  assert.equal(applyCommand(s, { cmd: 'claim' }, ctx('bob')).ok, false);
  assert.equal(applyCommand(emptyState(), { cmd: 'claim' }, ctx('bob', t0, { activeCount: 3 })).ok, false);
  // heartbeats never exceed the hard limit (12 h)
  for (let m = 100; m <= 700; m += 100) s = applyCommand(s, { cmd: 'heartbeat' }, ctx('alice', at(m))).state;
  assert.equal(s.lease.expiresAt, s.lease.hardLimit);
  assert.equal(applyCommand(s, { cmd: 'heartbeat' }, ctx('bob', at(10))).ok, false);
  assert.equal(applyCommand(s, { cmd: 'heartbeat' }, ctx('alice', at(721))).ok, false, 'hard limit reached');
  assert.equal(applyCommand(s, { cmd: 'release', reason: 'other' }, ctx('bob', at(10))).ok, false);
  assert.equal(applyCommand(s, { cmd: 'release', reason: 'other' }, ctx('bob', at(10), { isMaintainer: true })).ok, true);
  const r = applyCommand(s, { cmd: 'release', reason: 'task_wrong' }, ctx('alice', at(10)));
  assert.equal(r.state.lease, null);
  assert.equal(r.state.history.at(-1).reason, 'task_wrong');
});

test('expired lease can be taken by someone else; PR freezes expiry', () => {
  const s = applyCommand(emptyState(), { cmd: 'claim' }, ctx('alice')).state;
  const late = at(121);
  assert.equal(applyCommand(s, { cmd: 'claim' }, ctx('bob', late)).state.lease.user, 'bob');
  assert.equal(expire(s, late).state.lease, null);
  const inReview = { ...s, pr: 7 };
  assert.equal(expire(inReview, at(10000)).changed, false);
});

test('state survives render/decode', () => {
  const s = applyCommand(emptyState(), { cmd: 'claim' }, ctx('alice')).state;
  assert.deepEqual(decodeState(renderState(s)), s);
});

const body = (task = 3) => `Does the thing.\n\nCloses #${task}\n\nTask: #${task}\nContributor: @alice\nOrganization: Acme\nAgent: Claude Code 2.1\nModel: claude-opus-5-5\nEffort: 120k/8k tokens, unknown USD, 25 min\nEffort-Source: declared\n`;

test('metadata parsing', () => {
  const m = parseMetadata(body());
  assert.deepEqual(m.errors, []);
  assert.equal(m.task, 3);
  assert.equal(m.fields.Organization, 'Acme');
  assert.match(parseMetadata('Task: #3\n').errors.join(), /Closes #3/);
  assert.match(parseMetadata(body().replace('declared', 'guessed')).errors.join(), /Effort-Source/);
  assert.deepEqual(parseMetadata(body() + 'Compute: local\n').errors, []);
  assert.match(parseMetadata(body() + 'Compute: cloud\n').errors.join(), /Compute/);
});

test('scope globs and per-task paths', () => {
  assert.deepEqual(checkScope(['src/a.js', 'docs/x/y.md', '.github/workflows/z.yml'], { allow: ['src/**', 'docs/**/*.md'], deny: ['.github/**'] }), ['.github/workflows/z.yml']);
  assert.deepEqual(taskPaths('### Spec\nx\n\n### Allowed paths\n\n- `src/**`\ndocs/a.md\n\n### Other\n'), ['src/**', 'docs/a.md']);
});

test('PR verdict', () => {
  const state = applyCommand(emptyState(), { cmd: 'claim' }, ctx('alice')).state;
  const base = { body: body(), author: 'alice', files: ['src/a.js'], state, issueOpen: true, isTaskIssue: true, config, issueBody: '' };
  assert.equal(checkPullRequest(base).ok, true);
  assert.equal(checkPullRequest({ ...base, author: 'bob' }).blocking, true);
  assert.equal(checkPullRequest({ ...base, files: ['.github/workflows/x.yml'] }).blocking, true);
  // maintainer PR without any block: warning only, never blocked, scope not applied
  const plain = checkPullRequest({ ...base, body: 'refactor', files: ['.github/x.yml'] });
  assert.equal(plain.ok, false); assert.equal(plain.blocking, false);
  assert.equal(checkPullRequest({ ...base, body: 'refactor', config: mergeConfig({ metadata: { mode: 'block' } }) }).blocking, true);
});

test('evidence section (warning only)', () => {
  const full = '## What I checked\nx\n## Result\ny\n**Evidence**\nz\nLimitations: none\n### Next useful check\nw';
  assert.deepEqual(missingEvidence(full), []);
  assert.deepEqual(missingEvidence('## Result\nok'), ['What I checked', 'Evidence', 'Limitations', 'Next useful check']);
  const state = applyCommand(emptyState(), { cmd: 'claim' }, ctx('alice')).state;
  const v = checkPullRequest({ body: body(), author: 'alice', files: ['src/a.js'], state, issueOpen: true, isTaskIssue: true, config, issueBody: '' });
  assert.equal(v.ok, true); assert.equal(v.blocking, false); assert.equal(v.warnings.length, 1);
});

test('parseEffort: numbers from free text', () => {
  const cases = [
    ['120k in / 8k out, $0.42, 25 min', { tokens_in: 120000, tokens_out: 8000, cost_usd: 0.42, minutes: 25 }],
    ['1.2M input tokens, 40k output tokens, 3.10 USD, 1h 30min', { tokens_in: 1200000, tokens_out: 40000, cost_usd: 3.1, minutes: 90 }],
    ['120,000 tokens in, 8,000 tokens out', { tokens_in: 120000, tokens_out: 8000, cost_usd: null, minutes: null }],
    ['2 h', { tokens_in: null, tokens_out: null, cost_usd: null, minutes: 120 }],
    ['45m on a local RTX 4090', { tokens_in: null, tokens_out: null, cost_usd: null, minutes: 45 }],
    ['$1.5', { tokens_in: null, tokens_out: null, cost_usd: 1.5, minutes: null }],
    ['30k in, 2M out', { tokens_in: 30000, tokens_out: 2000000, cost_usd: null, minutes: null }],
    ['unknown', { tokens_in: null, tokens_out: null, cost_usd: null, minutes: null }],
    ['', { tokens_in: null, tokens_out: null, cost_usd: null, minutes: null }],
    ['subscription, no figures', { tokens_in: null, tokens_out: null, cost_usd: null, minutes: null }],
  ];
  for (const [text, want] of cases) assert.deepEqual(parseEffort(text), want, text);
  assert.deepEqual(parseEffort(undefined), parseEffort(''));
  assert.deepEqual(parseEffort(42), parseEffort(''));
});

test('registryEntry keeps the Effort string and adds effort_parsed', () => {
  const e = registryEntry('o/r', { number: 3, merged_at: '2026-12-13T00:00:00Z', user: { login: 'a' }, body: 'Task: #1\nEffort: 10k in / 1k out, $0.05, 5 min' });
  assert.equal(e.effort, '10k in / 1k out, $0.05, 5 min');
  assert.deepEqual(e.effort_parsed, { tokens_in: 10000, tokens_out: 1000, cost_usd: 0.05, minutes: 5 });
});

test('staleReview: warn 24 h before, then release; push, reply or approval stop it', () => {
  const day = (d, h = 0) => new Date(Date.UTC(2026, 11, d, h)).toISOString();
  const now = (d, h = 0) => new Date(Date.UTC(2026, 11, d, h));
  const rq = { id: 1, user: { login: 'maint' }, state: 'CHANGES_REQUESTED', submitted_at: day(1), commit_id: 'a' };
  const base = { reviews: [rq], headSha: 'a', holder: 'alice', days: 7 };
  assert.equal(staleReview({ ...base, now: now(6) }).action, 'none');
  const w = staleReview({ ...base, now: now(7, 1) });
  assert.equal(w.action, 'warn');
  assert.equal(staleReview({ ...base, now: now(7, 2), warned: `${w.reviewId}@${w.since}` }).action, 'none', 'warn once');
  assert.equal(staleReview({ ...base, now: now(8) }).action, 'release');
  assert.equal(staleReview({ ...base, headSha: 'b', now: now(20) }).action, 'none', 'pushed since');
  assert.equal(staleReview({ ...base, holderComments: [day(5)], now: now(8) }).action, 'none', 'reply resets the clock');
  assert.equal(staleReview({ ...base, holderComments: [day(5)], now: now(12) }).action, 'release');
  const approved = { id: 2, user: { login: 'maint' }, state: 'APPROVED', submitted_at: day(2), commit_id: 'a' };
  assert.equal(staleReview({ ...base, reviews: [rq, approved], now: now(20) }).action, 'none', 'approved later');
  const comment = { id: 3, user: { login: 'maint' }, state: 'COMMENTED', submitted_at: day(2), commit_id: 'a' };
  assert.equal(staleReview({ ...base, reviews: [rq, comment], now: now(9) }).action, 'release', 'a comment does not cancel the request');
  assert.equal(staleReview({ ...base, reviews: [], now: now(20) }).action, 'none', 'unreviewed never expires');
  assert.equal(staleReview({ ...base, reviews: [{ ...rq, user: { login: 'alice' } }], now: now(20) }).action, 'none', 'own review ignored');
});
