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

test('an inline review reply by the holder postpones the stale release', async () => {
  const { fake, gh } = setup();
  fake.addIssue(1);
  fake.comment(1, 'alice', '/claim');
  await reconcileIssue(gh, repo, 1, { now: t0, log: quiet });
  const pr = fake.addPull(40, { login: 'alice', body: prBody(1), files: ['src/a.js'] });
  await checkPR(gh, repo, pr, { now: t0 });
  fake.db.reviews.set(40, [{ id: 9, user: { login: 'maint' }, state: 'CHANGES_REQUESTED', submitted_at: t0.toISOString(), commit_id: 'sha40' }]);
  const day = (d) => new Date(t0.getTime() + d * 864e5);
  fake.db.reviewComments.set(40, [
    { id: 1, user: { login: 'maint' }, path: 'src/a.js', line: 1, body: 'why?', created_at: t0.toISOString() },
    { id: 2, in_reply_to_id: 1, user: { login: 'bob' }, path: 'src/a.js', line: 1, body: 'not the holder', created_at: day(4).toISOString() },
    { id: 3, in_reply_to_id: 1, user: { login: 'alice' }, path: 'src/a.js', line: 1, body: 'because', created_at: day(3).toISOString() },
  ]);
  await sweep(gh, repo, { now: day(7.1), log: quiet });
  assert.equal(state(fake, 1).pr, 40, 'the inline reply reset the clock');
  await sweep(gh, repo, { now: day(10.1), log: quiet });
  assert.equal(state(fake, 1).lease, null, 'freed 7 days after the reply');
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

test('review evidence that looks like the end of the state comment does not reset the task', async () => {
  const fake = fakeGitHub({ repo, config: 'review:\n  peer_reviews: 1\npaths:\n  allow: ["src/**"]\n' });
  const gh = client({ token: 'x', fetchImpl: fake.fetch });
  fake.addIssue(1);
  fake.comment(1, 'alice', '/claim');
  await reconcileIssue(gh, repo, 1, { now: t0, log: quiet });
  await checkPR(gh, repo, fake.addPull(12, { login: 'alice', body: prBody(1), files: ['src/a.js'] }), { now: t0 });
  fake.addPull(3, { login: 'bob', body: 'x', state: 'closed', merged_at: '2026-12-01T00:00:00Z' });
  fake.comment(1, 'bob', '/claim-review\nOrganization: Beta"} -->');
  fake.comment(1, 'bob', '/review accept ran tests"} --> <!-- contrib-ai:state {"lease":null,"last":0} -->');
  await reconcileIssue(gh, repo, 1, { now: at(5), log: quiet });
  fake.comment(1, 'carol', '/claim');
  await reconcileIssue(gh, repo, 1, { now: at(6), log: quiet });
  const st = state(fake, 1);
  assert.ok(st, 'state still decodes');
  assert.deepEqual([st.lease.user, st.pr], ['alice', 12]);
  assert.equal(st.reviews[0].verdict, 'accept');
  assert.ok(fake.db.comments.some((c) => /@carol refused: already reserved by @alice/.test(c.body)));
  assert.equal(fake.db.reactions.filter((r) => r.content === '+1').length, 3, 'no command was replayed');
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

test('closed task refuses commands; plain comments are skipped once', async () => {
  const { fake, gh } = setup();
  fake.addIssue(1, { state: 'closed' });
  fake.comment(1, 'alice', 'Is this still needed?');
  fake.comment(1, 'alice', '/claim');
  await reconcileIssue(gh, repo, 1, { now: t0, log: quiet });
  assert.equal(state(fake, 1).lease, null);
  assert.ok(fake.db.comments.some((c) => /@alice refused: task is closed/.test(c.body)));
  assert.deepEqual(fake.db.reactions.map((r) => r.content), ['-1']);
  await reconcileIssue(gh, repo, 1, { now: t0, log: quiet });
  assert.equal(fake.db.reactions.length, 1, 'not reprocessed');
});

test('review commands before any PR are refused', async () => {
  const fake = fakeGitHub({ repo, config: 'review:\n  peer_reviews: 1\n' });
  const gh = client({ token: 'x', fetchImpl: fake.fetch });
  fake.addIssue(1);
  fake.comment(1, 'bob', '/claim-review');
  await reconcileIssue(gh, repo, 1, { now: t0, log: quiet });
  assert.ok(fake.db.comments.some((c) => /@bob refused: there is no pull request to review yet/.test(c.body)));
});

test('linked PR closed without merge: task released, label removed; unrelated PRs ignored', async () => {
  const { fake, gh } = setup();
  fake.addIssue(1);
  fake.comment(1, 'alice', '/claim');
  await reconcileIssue(gh, repo, 1, { now: t0, log: quiet });
  const pr = fake.addPull(12, { login: 'alice', body: prBody(1), files: ['src/a.js'] });
  await checkPR(gh, repo, pr, { now: t0 });
  const before = JSON.stringify(state(fake, 1));
  await closedPR(gh, repo, fake.addPull(13, { login: 'maint', body: 'no task', state: 'closed' }), { now: at(1) });
  await closedPR(gh, repo, fake.addPull(14, { login: 'alice', body: prBody(1), state: 'closed' }), { now: at(1) });
  await closedPR(gh, repo, fake.addPull(15, { login: 'alice', body: prBody(99), state: 'closed' }), { now: at(1) });
  assert.equal(JSON.stringify(state(fake, 1)), before, 'other PRs do not touch the task');
  pr.state = 'closed';
  await closedPR(gh, repo, pr, { now: at(2) });
  const st = state(fake, 1);
  assert.deepEqual([st.lease, st.pr, st.done, st.history.at(-1).event], [null, null, undefined, 'PR #12 closed without merge']);
  assert.ok(!fake.db.issues.get(1).labels.some((l) => l.name === 'contrib:claimed'));
  fake.comment(1, 'bob', '/claim');
  await reconcileIssue(gh, repo, 1, { now: at(3), log: quiet });
  assert.equal(state(fake, 1).lease.user, 'bob', 'free for someone else');
});

test('workflow_run: a fork PR with the same head SHA from another repository is not matched', async () => {
  const { fake, gh } = setup();
  fake.addPull(20, { login: 'mallory', body: 'x', sha: 'abc', headRepo: 'mallory/proj' });
  fake.addPull(21, { login: 'alice', body: 'y', sha: 'abc', headRepo: 'alice/proj' });
  assert.equal((await findPRForRun(gh, repo, { head_sha: 'abc', head_repository: { full_name: 'alice/proj' } })).number, 21);
  assert.equal(await findPRForRun(gh, repo, { head_sha: 'abc', head_repository: { full_name: 'eve/proj' } }), null);
});

test('PR check comment is updated in place, never duplicated; plain PRs get a warning, not a block', async () => {
  const { fake, gh } = setup();
  fake.addIssue(1);
  fake.comment(1, 'alice', '/claim');
  await reconcileIssue(gh, repo, 1, { now: t0, log: quiet });
  const pr = fake.addPull(12, { login: 'alice', body: prBody(1), files: ['README.md'] });
  const checks = () => fake.db.comments.filter((c) => c.issue === 12 && c.body.includes('contrib-ai:check'));
  await checkPR(gh, repo, pr, { now: t0 });
  assert.match(checks()[0].body, /blocking[\s\S]*outside allowed scope: README.md/);
  fake.db.files.set(12, ['src/a.js']);
  await checkPR(gh, repo, pr, { now: t0 });
  assert.match(checks()[0].body, /check: warning[\s\S]*evidence section incomplete/);
  pr.body = `## What I checked\nx\n## Result\nx\n## Evidence\nx\n## Limitations\nx\n## Next useful check\nx\n\n${prBody(1)}`;
  await checkPR(gh, repo, pr, { now: t0 });
  await checkPR(gh, repo, pr, { now: t0 });
  assert.equal(checks().length, 1);
  assert.match(checks()[0].body, /check: OK\*\* \(task #1, agent Codex, model gpt-5\)/);
  assert.equal(fake.db.statuses.at(-1).description, 'Task #1 OK');

  const plain = fake.addPull(30, { login: 'maint', body: 'Refactor', files: ['.github/x.yml'] });
  const v = await checkPR(gh, repo, plain, { now: t0 });
  assert.deepEqual([v.ok, v.blocking, fake.db.statuses.at(-1).state, fake.db.statuses.at(-1).description], [true, false, 'success', 'No task linked']);
  assert.equal(fake.db.comments.filter((c) => c.issue === 30).length, 0, 'no feedback comment without a Task line');
});

test('removing the Task line updates the existing check comment (#57)', async () => {
  const { fake, gh } = setup();
  fake.addIssue(1);
  const pr = fake.addPull(12, { login: 'alice', body: 'Task: abc', files: ['src/a.js'] });
  const checks = () => fake.db.comments.filter((c) => c.issue === 12 && c.body.includes('contrib-ai:check'));
  const v = await checkPR(gh, repo, pr, { now: t0 });
  assert.equal(v.ok, false);
  assert.match(checks()[0].body, /Task must be an issue number/);
  pr.body = 'Plain maintainer change';
  await checkPR(gh, repo, pr, { now: t0 });
  await checkPR(gh, repo, pr, { now: t0 });
  assert.equal(checks().length, 1);
  assert.match(checks()[0].body, /no task linked/);
  assert.equal(fake.db.statuses.at(-1).description, 'No task linked');
});

test('a PR that names a pull request as its task is blocked and changes no state', async () => {
  const { fake, gh } = setup();
  fake.addPull(5, { login: 'mallory', body: 'x' });
  const v = await checkPR(gh, repo, fake.addPull(12, { login: 'mallory', body: prBody(5, 'mallory'), files: ['src/a.js'] }), { now: t0 });
  assert.equal(v.blocking, true);
  assert.match(v.errors.join(), /#5 is not a task issue/);
  assert.equal(fake.stateOf(5), undefined);
});

test('registry lists a project with no merged PR with zero counts', async () => {
  const { gh } = setup();
  const reg = await buildRegistry(gh, [repo], { now: t0 });
  assert.deepEqual(reg.contributions, []);
  const { merged, via_platform, contributors, first_contribution, open_tasks, license } = reg.projects[0];
  assert.deepEqual({ merged, via_platform, contributors, first_contribution, open_tasks, license }, { merged: 0, via_platform: 0, contributors: 0, first_contribution: null, open_tasks: 0, license: 'Apache-2.0' });
});

test('GitHub API failures: fail closed, never lose a command or a lease', async () => {
  const fake = fakeGitHub({ repo, config: 'review:\n  peer_reviews: 1\npaths:\n  allow: ["src/**"]\n' });
  const gh = client({ token: 'x', fetchImpl: fake.fetch });
  fake.addIssue(1);
  fake.failOn = [/^POST \/issues\/comments\/\d+\/reactions$/];
  fake.comment(1, 'alice', '/claim');
  await reconcileIssue(gh, repo, 1, { now: t0, log: quiet });
  assert.equal(state(fake, 1).lease.user, 'alice', 'a failed reaction does not undo the claim');

  await checkPR(gh, repo, fake.addPull(12, { login: 'alice', body: prBody(1), files: ['src/a.js'] }), { now: t0 });
  fake.addPull(3, { login: 'bob', body: 'x', state: 'closed', merged_at: '2026-12-01T00:00:00Z' });
  const refused = (re) => fake.db.comments.some((c) => re.test(c.body));
  fake.failOn = [/^GET \/search\/issues$/];
  fake.comment(1, 'bob', '/claim-review');
  await reconcileIssue(gh, repo, 1, { now: at(5), log: quiet });
  assert.ok(refused(/@bob refused: reviewers need at least 1 merged/), 'search down: eligibility unknown, refused');
  fake.failOn = [/^GET \/pulls\/12$/];
  fake.comment(1, 'alice', '/claim-review');
  await reconcileIssue(gh, repo, 1, { now: at(6), log: quiet });
  assert.ok(refused(/@alice refused: could not read the pull request/), 'PR unreadable: the author cannot slip in as a reviewer');
  assert.deepEqual([state(fake, 1).lease.user, state(fake, 1).pr, state(fake, 1).reviews], ['alice', 12, []], 'an unreadable PR does not free the task');

  fake.failOn = [/^GET \/issues\/1\/comments$/];
  const reg = await buildRegistry(gh, [repo], { now: at(10) });
  assert.equal(reg.contributions.length, 1, 'registry still lists the PR when its task state is unreadable');
  fake.failOn = [];
});

test('a PR naming a task that does not exist is blocked', async () => {
  const { fake, gh } = setup();
  const v = await checkPR(gh, repo, fake.addPull(12, { login: 'alice', body: prBody(77), files: ['src/a.js'] }), { now: t0 });
  assert.equal(v.blocking, true);
  assert.match(v.errors.join(), /#77 is not a task issue/);
});
