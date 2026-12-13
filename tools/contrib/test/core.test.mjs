import { test } from 'node:test';
import assert from 'node:assert/strict';
import { summarize, reviewEntries, globToRegExp, reviewStatus, applyReviewCommand, staleReview, missingEvidence, parseCommand, applyCommand, expire, emptyState, mergeConfig, parseMetadata, checkScope, taskPaths, decodeState, renderState, checkPullRequest, parseEffort, registryEntry, validateRepoList } from '../lib/core.mjs';
import { readFileSync } from 'node:fs';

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
  assert.match(parseMetadata('Task: #3\n').closing, /Closes #3/);
  assert.equal(parseMetadata('Task: #3\n').errors.some((e) => /Closes/.test(e)), false, 'not a metadata error');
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
  // maintainer PR without a Task line: no metadata errors, never blocked, scope not applied (#57)
  const plain = checkPullRequest({ ...base, body: 'refactor\nAgent: x', files: ['.github/x.yml'] });
  assert.deepEqual([plain.ok, plain.blocking, plain.errors, plain.warnings], [true, false, [], []]);
  const blockMode = checkPullRequest({ ...base, body: 'refactor', config: mergeConfig({ metadata: { mode: 'block' } }) });
  assert.deepEqual([blockMode.ok, blockMode.blocking], [true, false]);
  // a Task line that is present but invalid keeps its errors
  const bad = checkPullRequest({ ...base, body: 'Task: abc' });
  assert.equal(bad.ok, false);
  assert.match(bad.errors.join(), /Task must be an issue number/);
  assert.match(bad.errors.join(), /missing field Contributor/);
  // a malformed Task line is not a maintainer PR: the contributor is told the task is missing
  for (const body of ['Task:', '**Task:** #5', 'Task : #5']) assert.match(checkPullRequest({ ...base, body }).errors.join(), /missing field Task/, body);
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
  // Two reviewers requesting changes: the most recent request sets the clock.
  const rq2 = { id: 4, user: { login: 'peer' }, state: 'CHANGES_REQUESTED', submitted_at: day(3), commit_id: 'a' };
  const two = staleReview({ ...base, reviews: [rq2, rq], now: now(9) });
  assert.deepEqual([two.action, two.reviewId], ['warn', 4]);
  assert.equal(staleReview({ ...base, reviews: [rq, { ...rq, id: 5, state: 'PENDING', submitted_at: day(3) }], now: now(8) }).action, 'release', 'pending reviews ignored');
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
  assert.match(run(base, '/claim-review', ctx('alice', { prAuthor: null, mergedCount: 5 })).message, /could not read the pull request/, 'unknown author: refused, not assumed someone else');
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

test('commands: case, CRLF, defaults and truncation', () => {
  assert.deepEqual(parseCommand('/CLAIM'), { cmd: 'claim' });
  assert.deepEqual(parseCommand('thanks\r\n/release'), { cmd: 'release', reason: 'other', note: '' });
  assert.equal(parseCommand(`/release other ${'x'.repeat(600)}`).note.length, 500);
  assert.equal(parseCommand('/claim-review\nOrganization: ' + 'o'.repeat(200)).organization.length, 100);
  assert.equal(parseCommand(''), null);
  assert.equal(parseCommand(), null);
});

test('applyCommand: refusals, idempotent claim, in-review heartbeat, unknown command', () => {
  assert.match(applyCommand(emptyState(), { cmd: 'release', reason: 'other' }, ctx('alice')).message, /not reserved/);
  assert.match(applyCommand(emptyState(), { cmd: 'heartbeat' }, ctx('alice')).message, /do not hold/);
  assert.equal(applyCommand(emptyState(), { cmd: 'claim' }, ctx('bob', t0, { activeCount: 2 })).ok, true, 'below max_active');
  const s = applyCommand(emptyState(), { cmd: 'claim' }, ctx('alice')).state;
  const again = applyCommand(s, { cmd: 'claim' }, ctx('alice', at(5)));
  assert.deepEqual([again.ok, again.message, again.state.lease], [true, 'already yours', s.lease]);
  const review = applyCommand({ ...s, pr: 7 }, { cmd: 'heartbeat' }, ctx('alice', at(5000)));
  assert.deepEqual([review.ok, review.message], [true, 'in review, no expiry']);
  assert.equal(applyCommand(s, { cmd: 'dance' }, ctx('alice')).ok, false);
  // a claim after expiry records the expiry of the previous holder first
  const taken = applyCommand(s, { cmd: 'claim' }, ctx('bob', at(121))).state;
  assert.deepEqual(taken.history.slice(-2).map((h) => [h.user, h.event]), [['alice', 'expired'], ['bob', 'claimed']]);
  // the input state is never mutated
  assert.equal(s.lease.user, 'alice'); assert.equal(s.history.length, 1);
});

test('history keeps the last 20 events', () => {
  let s = applyCommand(emptyState(), { cmd: 'claim' }, ctx('alice')).state;
  for (let i = 1; i <= 30; i++) s = applyCommand(s, { cmd: 'heartbeat' }, ctx('alice', at(i))).state;
  assert.equal(s.history.length, 20);
  assert.equal(s.history.at(-1).at, at(30).toISOString());
});

test('decodeState: missing marker or malformed JSON gives null; renderState statuses', () => {
  assert.equal(decodeState('no state here'), null);
  assert.equal(decodeState('<!-- contrib-ai:state {"v":1,} -->'), null);
  assert.equal(decodeState(), null);
  assert.deepEqual(decodeState('<!-- contrib-ai:state {"pr":3} -->'), { ...emptyState(), pr: 3 }, 'defaults fill missing keys');
  const lease = { user: 'alice', expiresAt: at(120).toISOString(), hardLimit: at(720).toISOString() };
  assert.match(renderState(emptyState()), /Open: comment `\/claim`/);
  assert.match(renderState({ ...emptyState(), lease }), /Reserved by @alice until 2026-12-14 12:00 UTC \(hard limit 2026-12-14 22:00 UTC\)/);
  assert.match(renderState({ ...emptyState(), lease, pr: 9 }), /In review: PR #9 by @alice/);
  assert.match(renderState({ ...emptyState(), closed: true }), /\*\*Task status:\*\* Closed\./);
  const reserving = { ...emptyState(), lease, pr: 9, reviewsFor: 9, reviews: [{ user: 'bob', status: 'reserved', expiresAt: at(60).toISOString() }] };
  assert.match(renderState(reserving), /Peer reviews: @bob reviewing until 2026-12-14 11:00 UTC/);
  assert.doesNotMatch(renderState({ ...reserving, reviewsFor: 8 }), /Peer reviews/, 'reviews of an older PR are not shown');
  // Free text from users (review evidence, organization) cannot end the hidden block early:
  // a decode failure would reset the task to an empty state and replay every command.
  for (const evil of ['a --> <b>', 'ok"} --> hi', '"} -->', '<!-- contrib-ai:state {"lease":null} -->']) {
    const tricky = { ...emptyState(), lease: { user: 'alice' }, pr: 3, reviewsFor: 3, reviews: [{ user: 'bob', status: 'done', verdict: 'accept', evidence: evil, organization: evil }] };
    const text = renderState(tricky);
    assert.deepEqual(decodeState(text), tricky, evil);
    assert.equal(text.match(/-->/g).length, 1, 'only the closing marker');
  }
});

test('metadata: bad task number, case-insensitive keys, first value wins, closing keywords', () => {
  assert.match(parseMetadata('Task: soon\n').errors.join(), /issue number/);
  const m = parseMetadata('task: #4\nTASK: #5\nFixes #4\ncontributor: @a\nagent: x\nmodel: y\neffort: unknown\neffort-source: Measured');
  assert.deepEqual([m.task, m.errors], [4, []]);
  for (const kw of ['Close', 'closed', 'fix', 'Fixed', 'resolves', 'Resolved']) assert.equal(parseMetadata(body().replace('Closes #3', `${kw} #3`)).closing, null, kw);
  assert.match(parseMetadata(body().replace('Closes #3', 'Closes #33')).closing, /Closes #3/);
  assert.deepEqual(parseMetadata('').errors, ['missing field Task', 'missing field Contributor', 'missing field Agent', 'missing field Model', 'missing field Effort', 'missing field Effort-Source']);
});

test('globs: ?, *, ** and escaping', () => {
  assert.ok(globToRegExp('src/?.js').test('src/a.js'));
  assert.ok(!globToRegExp('src/?.js').test('src/ab.js'));
  assert.ok(!globToRegExp('src/*.js').test('src/a/b.js'));
  assert.ok(globToRegExp('src/**/*.js').test('src/b.js'));
  assert.ok(globToRegExp('src/**/*.js').test('src/a/b/c.js'));
  assert.ok(globToRegExp('docs/**').test('docs/a/b.md'));
  assert.ok(!globToRegExp('a.b').test('axb'), 'dot is literal');
  assert.ok(!globToRegExp('docs/').test('docs/a.md'), 'a bare directory matches nothing (write dir/**)');
  assert.deepEqual(checkScope(['x.md']), [], 'default allow is everything');
  assert.equal(taskPaths('### Allowed paths\n\n_No response_\n'), null, 'empty issue-form answer');
  assert.equal(taskPaths('### Spec\nx'), null);
});

test('PR verdict: closed task, non-task issue, unreserved task, wrong Contributor', () => {
  const state = applyCommand(emptyState(), { cmd: 'claim' }, ctx('alice')).state;
  const base = { body: body(), author: 'alice', files: ['src/a.js'], state, issueOpen: true, isTaskIssue: true, config, issueBody: '' };
  const errs = (o) => checkPullRequest({ ...base, ...o }).errors.join('; ');
  assert.match(errs({ issueOpen: false }), /task #3 is closed/);
  assert.match(errs({ isTaskIssue: false }), /#3 is not a task issue/);
  assert.match(errs({ state: emptyState() }), /not reserved; comment \/claim/);
  assert.match(errs({ state: null }), /not reserved/);
  assert.match(errs({ body: body().replace('@alice', '@bob') }), /Contributor must be @alice/);
  assert.equal(checkPullRequest({ ...base, issueBody: '### Allowed paths\ndocs/**\n' }).blocking, true, 'task paths replace the config paths');
  assert.equal(checkPullRequest({ ...base, files: ['src/a.js', '.contrib-ai.yml'] }).blocking, true, 'deny wins over allow');
  // metadata errors alone block only in block mode
  const noEffort = { ...base, body: body().replace(/Effort: .*\n/, '') };
  assert.deepEqual([checkPullRequest(noEffort).ok, checkPullRequest(noEffort).blocking], [false, false]);
  assert.equal(checkPullRequest({ ...noEffort, config: mergeConfig({ metadata: { mode: 'block' } }) }).blocking, true);
});

test('checkPullRequest: a task PR without "Closes #n" blocks in every metadata mode', () => {
  const state = { ...emptyState(), lease: { user: 'alice' } };
  const base = { body: body(), author: 'alice', files: ['src/a.js'], state, issueOpen: true, isTaskIssue: true, config, issueBody: '' };
  const noClose = { ...base, body: body().replace('Closes #3\n', '') };
  for (const mode of ['warn', 'block']) {
    const cfg = mergeConfig({ metadata: { mode } });
    const v = checkPullRequest({ ...noClose, config: cfg });
    assert.equal(v.blocking, true, mode);
    assert.match(v.errors.join('; '), /add the line `Closes #3` to the PR body/, mode);
    assert.equal(checkPullRequest({ ...base, config: cfg }).blocking, false, `${mode}: with Closes #3`);
  }
  // a PR without a Task: line has no task to close: unaffected
  const plain = checkPullRequest({ ...base, body: 'refactor, see #3', files: ['.github/x.yml'] });
  assert.equal(plain.blocking, false);
  assert.equal(plain.errors.some((e) => /Closes/.test(e)), false);
});

test('mergeConfig: sections merge one level deep, scalars and lists replace', () => {
  assert.deepEqual(mergeConfig(null), mergeConfig({}));
  const c = mergeConfig({ lease: { minutes: 30 }, paths: { allow: ['src/**'] }, auto_merge: true, extra: 1 });
  assert.equal(c.lease.minutes, 30); assert.equal(c.lease.max_active, 3);
  assert.deepEqual(c.paths, { allow: ['src/**'], deny: ['.github/**', '.contrib-ai.yml'] });
  assert.equal(c.auto_merge, true);
  c.lease.minutes = 1;
  assert.equal(mergeConfig({}).lease.minutes, 120, 'defaults are not shared');
});

test('summarize: 30-day window, organizations, reviews, empty repo ratio', () => {
  const now = new Date('2026-12-31T00:00:00Z');
  const e = (o) => ({ repo: 'o/r', merged_at: '2026-12-20T00:00:00Z', via_platform: true, organization: null, ...o });
  const [s] = summarize([
    e({ author: 'a', organization: 'Acme' }), e({ author: 'b', merged_at: '2026-10-01T00:00:00Z', organization: 'Beta' }),
    e({ author: 'c', via_platform: false }), e({ author: 'd', kind: 'review', organization: 'Acme' }), e({ author: 'f', kind: 'review', merged_at: '2026-01-01T00:00:00Z' }),
  ], now);
  assert.deepEqual(s, { repo: 'o/r', merged: 3, via_platform: 2, reviews: 2, via_platform_ratio: 0.667, contributors: 4, contributors_30d: 2, organizations: ['Acme', 'Beta'], first_contribution: '2026-10-01T00:00:00Z' });
  assert.deepEqual(summarize([e({ author: 'r', kind: 'review' })], now)[0].via_platform_ratio, 0);
});

test('peer review: verdict required, release of a done review refused, no config section, unknown command', () => {
  const now = t0;
  const cfg = mergeConfig({ review: { peer_reviews: 1 } });
  const base = { ...emptyState(), lease: { user: 'alice' }, pr: 7 };
  const c = (actor, extra = {}) => ({ actor, now, config: cfg, prAuthor: 'alice', mergedCount: 1, ...extra });
  let s = applyReviewCommand(base, { cmd: 'claim-review', organization: 'Beta' }, c('bob')).state;
  assert.equal(s.reviews[0].organization, 'Beta', 'organization recorded for the registry');
  assert.match(applyReviewCommand(s, { cmd: 'review', verdict: null, evidence: '' }, c('bob')).message, /use \/review accept/);
  assert.equal(applyReviewCommand(s, { cmd: 'bogus' }, c('bob')).ok, false);
  s = applyReviewCommand(s, { cmd: 'review', verdict: 'accept', evidence: 'ran the tests' }, c('bob')).state;
  assert.equal(s.reviews[0].expiresAt, undefined, 'a done review never expires');
  assert.equal(expire(s, at(100000)).state.reviews.length, 1);
  assert.match(applyReviewCommand(s, { cmd: 'release-review' }, c('bob')).message, /do not hold/);
  assert.match(applyReviewCommand(base, { cmd: 'claim-review' }, c('bob', { config: { lease: config.lease } })).message, /not enabled/);
  assert.equal(applyReviewCommand(base, { cmd: 'claim-review', organization: 'Beta' }, c('bob', { prOrganization: null })).ok, true, 'unknown author organization does not block');
});

test('reviewEntries: only done reviews of the merged PR', () => {
  const pr = { number: 7, merged_at: '2026-12-14T00:00:00Z' };
  const state = { reviewsFor: 7, reviews: [{ user: 'b', status: 'done', verdict: 'accept', at: 'x' }, { user: 'c', status: 'reserved' }] };
  assert.deepEqual(reviewEntries('o/r', pr, 1, state).map((r) => [r.author, r.kind, r.verdict, r.organization]), [['b', 'review', 'accept', null]]);
  assert.deepEqual(reviewEntries('o/r', pr, 1, { ...state, reviewsFor: 6 }), []);
  assert.deepEqual(reviewEntries('o/r', pr, 1, null), []);
  assert.deepEqual(reviewEntries('o/r', pr, 1, { reviewsFor: 7 }), []);
});

test('validateRepoList: valid and empty lists are returned as is', () => {
  assert.deepEqual(validateRepoList([]), []);
  const ok = ['acme/Site', 'beta-org/x.y_z', 'Zed/repo'];
  assert.equal(validateRepoList(ok), ok);
});

test('validateRepoList: refuses non-arrays, other value types, bad formats, duplicates and unsorted lists', () => {
  for (const v of [null, {}, 'o/r', 3]) assert.throws(() => validateRepoList(v), /expected an array/);
  assert.throws(() => validateRepoList(['o/r', 3, null]), /entry 1: expected a string, got number; entry 2: expected a string, got null/);
  for (const bad of ['o', 'o/r/x', '/r', 'o/', '-o/r', 'o r/x', 'o/..', 'https://github.com/o/r', 'o/r '])
    assert.throws(() => validateRepoList([bad]), new RegExp(`"${bad.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')}" is not "owner/name"`), bad);
  assert.throws(() => validateRepoList(['a/b', 'A/B']), /entry 1: "A\/B" is listed twice/);
  assert.throws(() => validateRepoList(['b/x', 'a/x']), /entry 0: list is not sorted \("b\/x" should come after "a\/x"\)/);
});

test('catalogue/repos.json of this repository is valid', () => {
  const list = JSON.parse(readFileSync(new URL('../../../catalogue/repos.json', import.meta.url), 'utf8'));
  assert.deepEqual(validateRepoList(list), list);
});
