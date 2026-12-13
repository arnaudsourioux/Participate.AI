// End-to-end flow against the in-memory GitHub: claim -> race -> PR -> merge -> registry.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fakeGitHub } from './fake-github.mjs';
import { client } from '../lib/github.mjs';
import { reconcileIssue, checkPR, closedPR, sweep, buildRegistry, findPRForRun } from '../lib/ops.mjs';
import { decodeState } from '../lib/core.mjs';

const repo = 'org/proj';
const t0 = new Date('2026-12-14T10:00:00Z');
const at = (min) => new Date(t0.getTime() + min * 60000);
const quiet = () => {};

function setup() {
  const fake = fakeGitHub({ repo, config: 'category: civic\nlease:\n  max_active: 1\npaths:\n  allow: ["src/**"]\n' });
  return { fake, gh: client({ token: 'x', fetchImpl: fake.fetch }) };
}
const state = (fake, n) => decodeState(fake.stateOf(n)?.body || '');
const prBody = (task, who = 'alice') => `Closes #${task}\n\nTask: #${task}\nContributor: @${who}\nAgent: Codex\nModel: gpt-5\nEffort: unknown\nEffort-Source: declared`;

test('two contributors claim the same task: first wins, second is refused', async () => {
  const { fake, gh } = setup();
  fake.addIssue(1);
  fake.comment(1, 'alice', '/claim');
  fake.comment(1, 'bob', '/claim');
  await reconcileIssue(gh, repo, 1, { now: t0, log: quiet });
  assert.equal(state(fake, 1).lease.user, 'alice');
  assert.deepEqual(fake.db.reactions.map((r) => r.content), ['+1', '-1']);
  assert.ok(fake.db.issues.get(1).labels.some((l) => l.name === 'contrib:claimed'));
  // idempotent: re-running does not reprocess
  await reconcileIssue(gh, repo, 1, { now: t0, log: quiet });
  assert.equal(fake.db.reactions.length, 2);
});

test('max_active per account across issues', async () => {
  const { fake, gh } = setup();
  fake.addIssue(1); fake.addIssue(2);
  fake.comment(1, 'alice', '/claim');
  await reconcileIssue(gh, repo, 1, { now: t0, log: quiet });
  fake.comment(2, 'alice', '/claim');
  await reconcileIssue(gh, repo, 2, { now: t0, log: quiet });
  assert.equal(state(fake, 2).lease, null);
});

test('unvalidated proposal is ignored; expiry via sweep frees the task', async () => {
  const { fake, gh } = setup();
  fake.addIssue(5, { labels: ['task:proposed'] });
  fake.comment(5, 'alice', '/claim');
  assert.equal((await reconcileIssue(gh, repo, 5, { now: t0, log: quiet })).skipped, 'not a task issue');
  fake.addIssue(1);
  fake.comment(1, 'alice', '/claim');
  await reconcileIssue(gh, repo, 1, { now: t0, log: quiet });
  await sweep(gh, repo, { now: at(121), log: quiet });
  assert.equal(state(fake, 1).lease, null);
  assert.ok(!fake.db.issues.get(1).labels.some((l) => l.name === 'contrib:claimed'));
});

test('PR by holder is linked, frozen, then merged; registry counts it', async () => {
  const { fake, gh } = setup();
  fake.addIssue(1);
  fake.comment(1, 'alice', '/claim');
  await reconcileIssue(gh, repo, 1, { now: t0, log: quiet });

  const bad = fake.addPull(10, { login: 'bob', body: prBody(1, 'bob'), files: ['src/a.js'] });
  assert.equal((await checkPR(gh, repo, bad, { now: t0 })).blocking, true);
  assert.equal(fake.db.statuses.at(-1).state, 'failure');

  const out = fake.addPull(11, { login: 'alice', body: prBody(1), files: ['README.md'] });
  assert.equal((await checkPR(gh, repo, out, { now: t0 })).blocking, true, 'outside allowed paths');

  const pr = fake.addPull(12, { login: 'alice', body: prBody(1), files: ['src/a.js'] });
  assert.equal((await checkPR(gh, repo, pr, { now: t0 })).ok, true);
  assert.equal(fake.db.statuses.at(-1).state, 'success');
  assert.equal(state(fake, 1).pr, 12);
  await sweep(gh, repo, { now: at(10000), log: quiet });
  assert.equal(state(fake, 1).lease.user, 'alice', 'no expiry while in review');

  Object.assign(pr, { state: 'closed', merged_at: '2026-12-14T12:00:00Z' });
  await closedPR(gh, repo, pr, { now: at(120) });
  assert.equal(state(fake, 1).lease, null);
  assert.match(state(fake, 1).history.at(-1).event, /merged PR #12/);
  assert.match(fake.stateOf(1).body, /Done: PR #12 by @alice was merged/);
  fake.db.issues.get(1).state = 'open'; // reopened by a maintainer
  await reconcileIssue(gh, repo, 1, { now: at(130), log: quiet });
  assert.match(fake.stateOf(1).body, /Open: comment `\/claim`/);

  fake.addPull(13, { login: 'maint', body: 'chore', state: 'closed', merged_at: '2026-12-14T13:00:00Z' });
  const reg = await buildRegistry(gh, [repo], { now: at(300) });
  const p = reg.projects[0];
  assert.equal(p.merged, 2); assert.equal(p.via_platform, 1); assert.equal(p.via_platform_ratio, 0.5);
  assert.equal(p.contributors, 1); assert.equal(p.category, 'civic');
  assert.equal(reg.contributions.find((c) => c.pr === 12).agent, 'Codex');
});

test('state comment forged by another account (even a bot) is ignored', async () => {
  const { fake, gh } = setup();
  fake.addIssue(1);
  const forged = { lease: { user: 'mallory', expiresAt: '2099-01-01T00:00:00Z', hardLimit: '2099-01-01T00:00:00Z' }, pr: null, last: 0, history: [] };
  fake.db.comments.push({ id: 1, issue: 1, user: { login: 'evil-app[bot]', type: 'Bot' }, body: `<!-- contrib-ai:state ${JSON.stringify(forged)} -->` });
  fake.comment(1, 'alice', '/claim');
  await reconcileIssue(gh, repo, 1, { now: t0, log: quiet });
  assert.equal(state(fake, 1).lease.user, 'alice');
});

test('missed "PR closed" event: the sweep frees the task', async () => {
  const { fake, gh } = setup();
  fake.addIssue(1);
  fake.comment(1, 'alice', '/claim');
  await reconcileIssue(gh, repo, 1, { now: t0, log: quiet });
  const pr = fake.addPull(12, { login: 'alice', body: prBody(1), files: ['src/a.js'] });
  await checkPR(gh, repo, pr, { now: t0 });
  pr.state = 'closed'; // no closedPR() call: the event was lost
  await sweep(gh, repo, { now: at(30), log: quiet });
  assert.equal(state(fake, 1).lease, null);
  assert.match(state(fake, 1).history.at(-1).event, /closed without merge/);
});

test('workflow_run: PR found by head SHA, open or closed', async () => {
  const { fake, gh } = setup();
  fake.addPull(20, { login: 'alice', body: 'x' });
  fake.addPull(21, { login: 'bob', body: 'y', state: 'closed' });
  assert.equal((await findPRForRun(gh, repo, { head_sha: 'sha20' })).number, 20);
  assert.equal((await findPRForRun(gh, repo, { head_sha: 'sha21' })).number, 21);
  assert.equal(await findPRForRun(gh, repo, { head_sha: 'nope' }), null);
});

test('holder PR merged before any check linked it: task done; sweep cleans closed claimed tasks', async () => {
  const { fake, gh } = setup();
  fake.addIssue(1); fake.addIssue(2);
  fake.comment(1, 'alice', '/claim'); fake.comment(2, 'bob', '/claim');
  await reconcileIssue(gh, repo, 1, { now: t0, log: quiet });
  await reconcileIssue(gh, repo, 2, { now: t0, log: quiet });
  const pr = fake.addPull(30, { login: 'alice', body: prBody(1), files: ['src/a.js'], state: 'closed', merged_at: '2026-12-14T11:00:00Z' });
  await closedPR(gh, repo, pr, { now: at(60) });
  assert.equal(state(fake, 1).lease, null);
  assert.match(fake.stateOf(1).body, /Done: PR #30 by @alice/);
  const other = fake.addPull(31, { login: 'mallory', body: prBody(2, 'mallory'), state: 'closed', merged_at: '2026-12-14T11:00:00Z' });
  await closedPR(gh, repo, other, { now: at(60) });
  assert.equal(state(fake, 2).lease.user, 'bob', 'a non-holder merge does not touch the task');
  // issue 2 closed by hand while still claimed, close event lost: the sweep clears it
  fake.db.issues.get(2).state = 'closed';
  await sweep(gh, repo, { now: at(61), log: quiet });
  assert.equal(state(fake, 2).lease, null);
  assert.ok(!fake.db.issues.get(2).labels.some((l) => l.name === 'contrib:claimed'));
});

test('sweep frees a task whose PR stalls after changes are requested', async () => {
  const { fake, gh } = setup();
  fake.addIssue(1);
  fake.comment(1, 'alice', '/claim');
  await reconcileIssue(gh, repo, 1, { now: t0, log: quiet });
  const pr = fake.addPull(40, { login: 'alice', body: prBody(1), files: ['src/a.js'] });
  await checkPR(gh, repo, pr, { now: t0 });
  fake.db.reviews.set(40, [{ id: 9, user: { login: 'maint' }, state: 'CHANGES_REQUESTED', submitted_at: t0.toISOString(), commit_id: 'sha40' }]);
  const day = (d) => new Date(t0.getTime() + d * 864e5);
  await sweep(gh, repo, { now: day(6.5), log: quiet });
  assert.equal(state(fake, 1).pr, 40);
  const warnings = () => fake.db.comments.filter((c) => c.issue === 40 && /within 24 h/.test(c.body)).length;
  assert.equal(warnings(), 1);
  await sweep(gh, repo, { now: day(6.6), log: quiet });
  assert.equal(warnings(), 1, 'warned once');
  await sweep(gh, repo, { now: day(7.1), log: quiet });
  assert.equal(state(fake, 1).lease, null);
  assert.match(state(fake, 1).history.at(-1).event, /stalled after review/);
  assert.ok(fake.db.comments.some((c) => c.issue === 40 && /task #1 is freed/.test(c.body)));
  assert.ok(!fake.db.issues.get(1).labels.some((l) => l.name === 'contrib:claimed'));
});

test('peer review through issue comments: eligibility from merged PRs, verdicts in the state', async () => {
  const fake = fakeGitHub({ repo, config: 'review:\n  peer_reviews: 1\npaths:\n  allow: ["src/**"]\n' });
  const gh = client({ token: 'x', fetchImpl: fake.fetch });
  fake.addIssue(1);
  fake.comment(1, 'alice', '/claim');
  await reconcileIssue(gh, repo, 1, { now: t0, log: quiet });
  await checkPR(gh, repo, fake.addPull(12, { login: 'alice', body: prBody(1), files: ['src/a.js'] }), { now: t0 });
  fake.addPull(3, { login: 'bob', body: 'x', state: 'closed', merged_at: '2026-12-01T00:00:00Z' });
  fake.comment(1, 'newbie', '/claim-review');
  fake.comment(1, 'bob', '/claim-review');
  fake.comment(1, 'bob', '/review accept\nRan npm test: all pass. Read the diff.');
  await reconcileIssue(gh, repo, 1, { now: at(5), log: quiet });
  const st = state(fake, 1);
  assert.deepEqual(st.reviews.map((r) => [r.user, r.verdict]), [['bob', 'accept']]);
  assert.ok(fake.db.comments.some((c) => /@newbie refused: reviewers need at least 1 merged/.test(c.body)));
  assert.match(fake.stateOf(1).body, /Peer reviews: @bob accept/);
  assert.equal(st.lease.user, 'alice', 'the task lease is untouched');
});

test('contrib-ai/review status follows the reviews; registry credits reviewers; off = nothing', async () => {
  const fake = fakeGitHub({ repo, config: 'review:\n  peer_reviews: 2\npaths:\n  allow: ["src/**"]\n' });
  const gh = client({ token: 'x', fetchImpl: fake.fetch });
  const reviewStatuses = () => fake.db.statuses.filter((s) => s.context === 'contrib-ai/review');
  fake.addIssue(1);
  fake.comment(1, 'alice', '/claim');
  await reconcileIssue(gh, repo, 1, { now: t0, log: quiet });
  const pr = fake.addPull(12, { login: 'alice', body: prBody(1), files: ['src/a.js'] });
  await checkPR(gh, repo, pr, { now: t0 });
  assert.equal(reviewStatuses().at(-1).state, 'pending');
  for (const u of ['bob', 'carol']) fake.addPull(100 + u.length, { login: u, body: 'x', state: 'closed', merged_at: '2026-12-01T00:00:00Z' });
  fake.comment(1, 'bob', '/claim-review'); fake.comment(1, 'carol', '/claim-review');
  fake.comment(1, 'bob', '/review accept npm test passes');
  fake.comment(1, 'carol', '/review fix the regex misses 1h30');
  await reconcileIssue(gh, repo, 1, { now: at(5), log: quiet });
  assert.equal(reviewStatuses().at(-1).state, 'failure');
  fake.comment(1, 'carol', '/review accept fixed, npm test passes');
  await reconcileIssue(gh, repo, 1, { now: at(10), log: quiet });
  assert.equal(reviewStatuses().at(-1).state, 'success');

  Object.assign(pr, { state: 'closed', merged_at: '2026-12-14T12:00:00Z' });
  await closedPR(gh, repo, pr, { now: at(20) });
  const reg = await buildRegistry(gh, [repo], { now: at(30) });
  const p = reg.projects[0];
  assert.equal(p.contributors, 3); assert.equal(p.reviews, 2); assert.equal(p.merged, 3, 'review entries are not PRs');
  assert.deepEqual(reg.contributions.filter((c) => c.kind === 'review').map((c) => [c.author, c.verdict]).sort(), [['bob', 'accept'], ['carol', 'accept']]);

  // feature off: no review status
  const off = fakeGitHub({ repo, config: 'paths:\n  allow: ["src/**"]\n' });
  const gh2 = client({ token: 'x', fetchImpl: off.fetch });
  off.addIssue(1); off.comment(1, 'alice', '/claim');
  await reconcileIssue(gh2, repo, 1, { now: t0, log: quiet });
  await checkPR(gh2, repo, off.addPull(12, { login: 'alice', body: prBody(1), files: ['src/a.js'] }), { now: t0 });
  assert.equal(off.db.statuses.filter((s) => s.context === 'contrib-ai/review').length, 0);
});

test('incremental registry: same result as a full scan, no double count in the overlap, stops paging early', async () => {
  const { fake, gh } = setup();
  const iso = (d, h = 0) => new Date(Date.UTC(2026, 10, d, h)).toISOString();
  for (let i = 0; i < 150; i++) fake.addPull(1000 + i, { login: `old${i % 7}`, body: 'chore', state: 'closed', merged_at: iso(1 + (i % 20)) });
  fake.addPull(1, { login: 'alice', body: prBody(9), state: 'closed', merged_at: iso(25) });
  fake.addIssue(9, { state: 'closed' });
  const first = await buildRegistry(gh, [repo], { now: new Date(iso(26)) });

  // after the first run: one PR merged within the overlap window was already counted, one new PR, one closed unmerged
  fake.addPull(2, { login: 'bob', body: 'fix', state: 'closed', merged_at: iso(25, 12) });
  fake.addPull(3, { login: 'carol', body: 'feat', state: 'closed', merged_at: iso(27) });
  fake.addPull(4, { login: 'dave', body: 'nope', state: 'closed', updated_at: iso(27) });
  const prevWithB = { ...first, generated_at: iso(26), contributions: [...first.contributions, { repo, pr: 2, task: null, merged_at: iso(25, 12), author: 'bob', via_platform: false }] };

  fake.pullPagesRead = 0;
  const inc = await buildRegistry(gh, [repo], { now: new Date(iso(28)), previous: prevWithB });
  assert.equal(fake.pullPagesRead, 1, 'stopped after the first page');
  fake.pullPagesRead = 0;
  const full = await buildRegistry(gh, [repo], { now: new Date(iso(28)) });
  assert.equal(fake.pullPagesRead, 2);

  const strip = (r) => JSON.stringify({ projects: r.projects, contributions: r.contributions.map(({ repo: rp, pr, author, merged_at, kind }) => ({ rp, pr, author, merged_at, kind })) });
  assert.equal(strip(inc), strip(full));
  assert.equal(inc.contributions.filter((c) => c.pr === 2).length, 1, 'PR in the overlap counted once');
  assert.equal(inc.projects[0].merged, 153);

  // no previous, or an unusable one: full scan
  assert.equal(strip(await buildRegistry(gh, [repo], { now: new Date(iso(28)), previous: { junk: true } })), strip(full));
});
