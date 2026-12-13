import { test } from 'node:test';
import assert from 'node:assert/strict';
import { reviewStatus, applyReviewCommand, staleReview, missingEvidence, parseCommand, applyCommand, expire, emptyState, mergeConfig, parseMetadata, checkScope, taskPaths, decodeState, renderState, checkPullRequest, parseEffort, registryEntry } from '../lib/core.mjs';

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

test('parseCommand: review commands are not mistaken for /claim or /release', () => {
  assert.deepEqual(parseCommand('/claim-review\nOrganization: Acme'), { cmd: 'claim-review', organization: 'Acme' });
  assert.deepEqual(parseCommand('/claim-review'), { cmd: 'claim-review', organization: null });
  assert.deepEqual(parseCommand('/release-review'), { cmd: 'release-review' });
  assert.deepEqual(parseCommand('/review accept ran npm test: 34/34\nchecked the regex'), { cmd: 'review', verdict: 'accept', evidence: 'ran npm test: 34/34\nchecked the regex' });
  assert.deepEqual(parseCommand('/review FIX'), { cmd: 'review', verdict: 'fix', evidence: '' });
  assert.deepEqual(parseCommand('/review maybe'), { cmd: 'review', verdict: null, evidence: '' });
  assert.equal(parseCommand('/claim').cmd, 'claim');
});

test('applyReviewCommand: slots, eligibility, verdicts, release and expiry', () => {
  const now = new Date('2026-12-14T10:00:00Z');
  const later = (min) => new Date(now.getTime() + min * 60000);
  const config = mergeConfig({ review: { peer_reviews: 2 } });
  const base = { ...emptyState(), lease: { user: 'alice' }, pr: 7 };
  const ctx = (actor, extra = {}) => ({ actor, now, config, prAuthor: 'alice', prOrganization: 'Acme', mergedCount: 1, ...extra });
  const run = (state, body, c) => applyReviewCommand(state, parseCommand(body), c);

  assert.match(applyReviewCommand(base, { cmd: 'claim-review' }, { ...ctx('bob'), config: mergeConfig({}) }).message, /not enabled/);
  assert.match(run({ ...base, pr: null }, '/claim-review', ctx('bob')).message, /no pull request/);
  assert.match(run(base, '/claim-review', ctx('alice')).message, /own pull request/);
  assert.match(run(base, '/claim-review\nOrganization: acme', ctx('bob')).message, /organization/);
  assert.match(run(base, '/claim-review', ctx('bob', { mergedCount: 0 })).message, /at least 1 merged/);
  assert.match(run(base, '/review accept ok', ctx('bob')).message, /claim a review slot first/);

  let r = run(base, '/claim-review', ctx('bob')); assert.ok(r.ok);
  assert.equal(run(r.state, '/claim-review', ctx('bob')).message, 'already yours');
  r = run(r.state, '/claim-review', ctx('carol')); assert.ok(r.ok);
  assert.match(run(r.state, '/claim-review', ctx('dave')).message, /all 2 review slots are taken/);
  assert.match(run(r.state, '/review accept', ctx('bob')).message, /evidence is required/);
  r = run(r.state, '/review accept npm test 34/34', ctx('bob')); assert.ok(r.ok);
  r = run(r.state, '/review fix regex misses "1h30"', ctx('carol')); assert.ok(r.ok);
  assert.match(run(r.state, '/claim-review', ctx('carol')).message, /already reviewed/);
  r = run(r.state, '/review accept fixed in 2nd commit, npm test passes', ctx('carol')); assert.ok(r.ok);
  assert.deepEqual(r.state.reviews.map((x) => [x.user, x.status, x.verdict]), [['bob', 'done', 'accept'], ['carol', 'done', 'accept']]);
  assert.match(renderState(r.state), /Peer reviews: @bob accept, @carol accept/);

  // release and expiry free the slot; a new PR starts with no reviews
  let s = run(base, '/claim-review', ctx('bob')).state;
  assert.match(run(s, '/release-review', ctx('carol')).message, /do not hold/);
  assert.equal(run(s, '/release-review', ctx('bob')).state.reviews.length, 0);
  assert.equal(expire(s, later(121)).state.reviews.length, 0);
  assert.equal(expire(s, later(60)).state.reviews.length, 1);
  assert.match(run({ ...s, pr: 8 }, '/review accept x', ctx('bob')).message, /claim a review slot first/);
});

test('reviewStatus: pending, failure on any fix, success when enough accepts', () => {
  const d = (user, verdict) => ({ user, status: 'done', verdict });
  assert.equal(reviewStatus([], 2).state, 'pending');
  assert.equal(reviewStatus([d('a', 'accept'), { user: 'b', status: 'reserved' }], 2).state, 'pending');
  assert.match(reviewStatus([d('a', 'accept'), d('b', 'fix')], 2).description, /@b/);
  assert.equal(reviewStatus([d('a', 'accept'), d('b', 'fix')], 2).state, 'failure');
  assert.equal(reviewStatus([d('a', 'accept'), d('b', 'accept')], 2).state, 'success');
});
