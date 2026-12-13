// Operations that combine core logic with GitHub calls. Used by the CLI and the workflows.
import { parse as parseYaml } from 'yaml';
import { reviewStatus, reviewEntries, currentReviews, staleReview, applyReviewCommand, applyCommand, expire, parseCommand, parseMetadata, checkPullRequest, mergeConfig, CHECK_MARKER, LABEL_TASK, LABEL_CLAIMED, isActive, registryEntry, summarize } from './core.mjs';
import { loadState, saveState, setClaimedLabel, isBot, isPlatform, openTasks, readConfig } from './github.mjs';
import { holderReplyDates } from './pr.mjs';

const MAINTAINER = new Set(['OWNER', 'MEMBER', 'COLLABORATOR']);

export async function getConfig(gh, repo, ref) {
  const raw = await readConfig(gh, repo, ref);
  return mergeConfig(raw ? parseYaml(raw) : {});
}

/** Active leases per user on task issues other than `except`. Read once per run. */
async function leaseCounts(gh, repo, now, except) {
  const issues = await gh.all(`/repos/${repo}/issues?state=open&labels=${encodeURIComponent(LABEL_CLAIMED)}`);
  const counts = {};
  for (const i of issues) {
    if (i.number === except || i.pull_request) continue;
    const { state } = await loadState(gh, repo, i.number);
    if (state.lease && (state.pr || isActive(state.lease, now))) counts[state.lease.user] = (counts[state.lease.user] || 0) + 1;
  }
  return counts;
}

/** Process unhandled commands on one task issue, then expire. Idempotent. */
export async function reconcileIssue(gh, repo, number, { now = new Date(), config, log = console.log } = {}) {
  const issue = await gh.get(`/repos/${repo}/issues/${number}`);
  if (issue.pull_request || !issue.labels.some((l) => l.name === LABEL_TASK)) return { skipped: 'not a task issue' };
  config ||= await getConfig(gh, repo);
  const { comments, stateComment, state: initial } = await loadState(gh, repo, number);
  let state = initial, counts = null, reviewChanged = false;
  const before = JSON.stringify(state);

  for (const c of comments) {
    if (c.id <= state.last || isBot(c)) continue;
    const cmd = parseCommand(c.body);
    state = { ...state, last: c.id };
    if (!cmd) continue;
    if (issue.state !== 'open') { await reply(gh, repo, number, c, false, 'task is closed'); continue; }
    if (['claim-review', 'review', 'release-review'].includes(cmd.cmd)) {
      const facts = await reviewFacts(gh, repo, state, c.user.login, cmd.cmd === 'claim-review');
      const r = applyReviewCommand(state, cmd, { actor: c.user.login, now, config, ...facts });
      state = r.state;
      log(`#${number} ${c.user.login} ${cmd.cmd}: ${r.ok ? 'ok' : 'refused'} (${r.message})`);
      await reply(gh, repo, number, c, r.ok, r.message);
      if (r.ok) reviewChanged = true;
      continue;
    }
    if (cmd.cmd === 'claim') counts ||= await leaseCounts(gh, repo, now, number);
    const r = applyCommand(state, cmd, { actor: c.user.login, now, config, activeCount: counts?.[c.user.login] || 0, isMaintainer: MAINTAINER.has(c.author_association) });
    state = r.state;
    log(`#${number} ${c.user.login} ${cmd.cmd}: ${r.ok ? 'ok' : 'refused'} (${r.message})`);
    await reply(gh, repo, number, c, r.ok, r.message);
  }
  if (issue.state !== 'open' && state.lease) state = { ...state, lease: null, pr: null };
  if (!!state.closed !== (issue.state !== 'open')) state = { ...state, closed: issue.state !== 'open' };
  // A missed "closed" PR event would freeze the task forever: check the linked PR is still open.
  if (state.pr) {
    const pr = await gh.get(`/repos/${repo}/pulls/${state.pr}`).catch(() => null);
    if (pr && pr.state !== 'open') {
      const event = pr.merged_at ? `merged PR #${pr.number}` : `PR #${pr.number} closed without merge`;
      state = { ...state, lease: null, pr: null, ...(pr.merged_at ? { done: { pr: pr.number, user: pr.user?.login || 'unknown' } } : {}), history: [...state.history, { at: now.toISOString(), user: pr.user?.login || 'unknown', event }].slice(-20) };
    } else if (pr && state.lease) state = await checkStaleReview(gh, repo, pr, state, { now, config, task: number });
  }
  state = expire(state, now).state;

  if (JSON.stringify(state) !== before || !stateComment) await saveState(gh, repo, number, stateComment, state);
  await setClaimedLabel(gh, repo, number, !!state.lease, issue.labels);
  // A recorded review changes the PR's contrib-ai/review status.
  if (reviewChanged && state.pr) {
    const pr = await gh.get(`/repos/${repo}/pulls/${state.pr}`).catch(() => null);
    if (pr?.state === 'open') await checkPR(gh, repo, pr, { now, config });
  }
  return { state };
}

/** Changes requested and no push or reply from the holder for review_stale_days: warn once 24 h before, then free the task. */
async function checkStaleReview(gh, repo, pr, state, { now, config, task }) {
  const holder = state.lease.user, days = config.review?.stale_days ?? 7;
  const reviews = await gh.all(`/repos/${repo}/pulls/${pr.number}/reviews`);
  if (!reviews.length) return state;
  const holderComments = holderReplyDates(holder, await gh.all(`/repos/${repo}/issues/${pr.number}/comments`), await gh.all(`/repos/${repo}/pulls/${pr.number}/comments`));
  const r = staleReview({ reviews, headSha: pr.head?.sha, holder, holderComments, now, days, warned: state.staleWarn || null });
  if (r.action === 'warn') {
    await gh.req('POST', `/repos/${repo}/issues/${pr.number}/comments`, { body: `@${holder} changes were requested on this PR and nothing has moved since ${r.since.slice(0, 10)}. Push a fix or reply within 24 h, otherwise task #${task} will be freed for someone else.` });
    return { ...state, staleWarn: `${r.reviewId}@${r.since}` };
  }
  if (r.action === 'release') {
    await gh.req('POST', `/repos/${repo}/issues/${pr.number}/comments`, { body: `@${holder} no push or reply for ${days} days after changes were requested: task #${task} is freed. You can claim it again if it is still open.` });
    const { staleWarn, ...rest } = state;
    return { ...rest, lease: null, pr: null, history: [...state.history, { at: now.toISOString(), user: holder, event: `released, PR #${pr.number} stalled after review`, reason: 'out_of_time' }].slice(-20) };
  }
  return state;
}

/** PR author and organization, and the actor's merged PR count (only for /claim-review). */
async function reviewFacts(gh, repo, state, actor, needMerged) {
  const pr = state.pr ? await gh.get(`/repos/${repo}/pulls/${state.pr}`).catch(() => null) : null;
  const facts = { prAuthor: pr?.user?.login || null, prOrganization: pr ? parseMetadata(pr.body || '').fields.Organization || null : null, mergedCount: 0 };
  if (pr && needMerged) {
    const q = encodeURIComponent(`repo:${repo} is:pr is:merged author:${actor}`);
    facts.mergedCount = (await gh.get(`/search/issues?q=${q}&per_page=1`).catch(() => null))?.total_count || 0;
  }
  return facts;
}

async function reply(gh, repo, number, comment, ok, message) {
  await gh.req('POST', `/repos/${repo}/issues/comments/${comment.id}/reactions`, { content: ok ? '+1' : '-1' }).catch(() => {});
  if (!ok) await gh.req('POST', `/repos/${repo}/issues/${number}/comments`, { body: `@${comment.user.login} refused: ${message}.` });
}

/** Check one PR: commit status, feedback comment, link PR to its task. */
export async function checkPR(gh, repo, pr, { now = new Date(), config } = {}) {
  config ||= await getConfig(gh, repo);
  const author = pr.user.login;
  const files = (await gh.all(`/repos/${repo}/pulls/${pr.number}/files`)).flatMap((f) => [f.filename, f.previous_filename].filter(Boolean));
  const body = pr.body || '';
  const taskNo = parseMetadata(body).task;
  let state = null, task = null, ctx = null;
  if (taskNo) {
    task = await gh.get(`/repos/${repo}/issues/${taskNo}`).catch(() => null);
    if (task && !task.pull_request) { ctx = await loadState(gh, repo, task.number); state = ctx.state; }
  }
  const verdict = checkPullRequest({
    body, author, files, state, config,
    issueOpen: task?.state === 'open', isTaskIssue: !!task && !task.pull_request && task.labels.some((l) => l.name === LABEL_TASK), issueBody: task?.body || '',
  });

  // Commit status (maintainers can make it required).
  const description = verdict.ok ? (verdict.meta.task ? `Task #${verdict.meta.task} OK` : 'No task linked') : verdict.errors[0].slice(0, 130);
  await gh.req('POST', `/repos/${repo}/statuses/${pr.head.sha}`, { state: verdict.blocking ? 'failure' : 'success', context: 'contrib-ai/task', description });
  const needed = config.review?.peer_reviews || 0;
  if (needed > 0 && verdict.meta.task && ctx) {
    const reviews = state.pr === pr.number ? currentReviews(state) : [];
    await gh.req('POST', `/repos/${repo}/statuses/${pr.head.sha}`, { ...reviewStatus(reviews, needed), context: 'contrib-ai/review' });
  }

  // One feedback comment, updated in place.
  const comments = await gh.all(`/repos/${repo}/issues/${pr.number}/comments`);
  const mine = comments.find((c) => isPlatform(c) && c.body?.includes(CHECK_MARKER));
  const issues = [...verdict.errors, ...verdict.warnings];
  const text = issues.length
    ? `**contrib-ai check: ${verdict.blocking ? 'blocking' : 'warning'}**\n\n${issues.map((e) => `- ${e}`).join('\n')}\n\nSee AGENT.md for the expected PR body.\n<!-- ${CHECK_MARKER} -->`
    : `**contrib-ai check: OK** (task #${verdict.meta.task}, agent ${verdict.meta.fields.Agent}, model ${verdict.meta.fields.Model}).\n<!-- ${CHECK_MARKER} -->`;
  if (issues.length || verdict.meta.task) {
    if (mine) { if (mine.body !== text) await gh.req('PATCH', `/repos/${repo}/issues/comments/${mine.id}`, { body: text }); }
    else await gh.req('POST', `/repos/${repo}/issues/${pr.number}/comments`, { body: text });
  } else if (mine) {
    // The Task line was removed: say so instead of leaving an outdated verdict.
    const none = `**contrib-ai check: no task linked.** This PR is not checked against a task.\n<!-- ${CHECK_MARKER} -->`;
    if (mine.body !== none) await gh.req('PATCH', `/repos/${repo}/issues/comments/${mine.id}`, { body: none });
  }

  // Link: a valid PR from the holder freezes the lease until the PR is closed.
  if (ctx && !verdict.blocking && state.lease?.user === author && state.pr !== pr.number && pr.state === 'open') {
    const next = { ...state, pr: pr.number, history: [...state.history, { at: now.toISOString(), user: author, event: `opened PR #${pr.number}` }].slice(-20) };
    await saveState(gh, repo, task.number, ctx.stateComment, next);
  }
  return verdict;
}

/** PR closed: merged -> task done; not merged -> task released. */
export async function closedPR(gh, repo, pr, { now = new Date() } = {}) {
  const meta = parseMetadata(pr.body || '');
  if (!meta.task) return;
  const ctx = await loadState(gh, repo, meta.task).catch(() => null);
  if (!ctx) return;
  // Linked PR, or a holder's PR merged before any check could link it (e.g. a cancelled pending run).
  const holderMerged = pr.merged_at && !ctx.state.pr && ctx.state.lease?.user === pr.user.login;
  if (ctx.state.pr !== pr.number && !holderMerged) return;
  const event = pr.merged_at ? `merged PR #${pr.number}` : `PR #${pr.number} closed without merge`;
  // A merged task PR carries "Closes #n" (required by the check), so GitHub closes the issue.
  const done = pr.merged_at ? { done: { pr: pr.number, user: pr.user.login }, closed: true } : {};
  const state = { ...ctx.state, lease: null, pr: null, ...done, history: [...ctx.state.history, { at: now.toISOString(), user: pr.user.login, event }].slice(-20) };
  await saveState(gh, repo, meta.task, ctx.stateComment, state);
  const issue = await gh.get(`/repos/${repo}/issues/${meta.task}`);
  await setClaimedLabel(gh, repo, meta.task, false, issue.labels);
}

/**
 * PR for a workflow_run event. Only GitHub-recorded fields are trusted (head_sha, head_repository);
 * nothing produced by the PR's own run (artifacts, logs) is read.
 */
export async function findPRForRun(gh, repo, run) {
  const sha = run.head_sha, headRepo = run.head_repository?.full_name;
  const match = (p) => p.head?.sha === sha && (!headRepo || !p.head?.repo || p.head.repo.full_name === headRepo);
  const open = (await gh.all(`/repos/${repo}/pulls?state=open`)).find(match);
  if (open) return open;
  const recent = (await gh.get(`/repos/${repo}/pulls?state=closed&sort=updated&direction=desc&per_page=50`)) || [];
  return recent.find(match) || null;
}

/** Periodic safety net: commands missed by cancelled runs, expiries, PR links. */
export async function sweep(gh, repo, { now = new Date(), log = console.log } = {}) {
  const config = await getConfig(gh, repo);
  for (const i of await openTasks(gh, repo)) await reconcileIssue(gh, repo, i.number, { now, config, log });
  // Closed tasks still labelled as claimed: a missed close event left a lease behind.
  const stale = await gh.all(`/repos/${repo}/issues?state=closed&labels=${encodeURIComponent(`${LABEL_TASK},${LABEL_CLAIMED}`)}`);
  for (const i of stale) if (!i.pull_request) await reconcileIssue(gh, repo, i.number, { now, config, log });
  for (const pr of await gh.all(`/repos/${repo}/pulls?state=open`)) {
    if (/^\s*Task:/im.test(pr.body || '')) await checkPR(gh, repo, pr, { now, config });
  }
}

const entryKey = (e) => `${e.repo}#${e.pr}#${e.kind || 'pr'}#${e.author}`;
export const OVERLAP_MS = 864e5; // re-read one day before the previous run, in case of clock skew or late updates

/**
 * Registry of merged PRs for a list of repos. With `previous` (an earlier registry.json), only PRs updated since
 * its generated_at minus OVERLAP_MS are fetched; its contributions for these repos are kept and deduplicated.
 */
export async function buildRegistry(gh, repos, { now = new Date(), previous = null } = {}) {
  const since = previous && Array.isArray(previous.contributions) && Date.parse(previous.generated_at) ? Date.parse(previous.generated_at) - OVERLAP_MS : null;
  const byKey = new Map();
  if (since !== null) for (const e of previous.contributions) if (repos.includes(e.repo)) byKey.set(entryKey(e), e);
  for (const repo of repos) {
    scan: for await (const page of gh.pages(`/repos/${repo}/pulls?state=closed&sort=updated&direction=desc`)) {
      for (const pr of page) {
        if (since !== null && pr.updated_at && Date.parse(pr.updated_at) < since) break scan; // sorted by update time: the rest is older
        if (!pr.merged_at) continue;
        const entry = registryEntry(repo, pr);
        const fresh = [entry, ...(entry.task ? reviewEntries(repo, pr, entry.task, (await loadState(gh, repo, entry.task).catch(() => null))?.state) : [])];
        for (const e of fresh) byKey.set(entryKey(e), e);
      }
    }
  }
  const entries = [...byKey.values()];
  entries.sort((a, b) => b.merged_at.localeCompare(a.merged_at) || entryKey(a).localeCompare(entryKey(b)));
  const stats = Object.fromEntries(summarize(entries, now).map((s) => [s.repo, s]));
  const projects = [];
  for (const repo of repos) {
    const info = await gh.get(`/repos/${repo}`);
    const config = await getConfig(gh, repo);
    const open = (await openTasks(gh, repo)).filter((i) => !i.labels.some((l) => l.name === LABEL_CLAIMED)).length;
    projects.push({
      repo, url: info.html_url, description: info.description, license: info.license?.spdx_id || null,
      language: info.language, category: config.category, created_at: info.created_at, open_tasks: open,
      ...(stats[repo] || { merged: 0, via_platform: 0, reviews: 0, via_platform_ratio: 0, contributors: 0, contributors_30d: 0, organizations: [], first_contribution: null }),
    });
  }
  return { generated_at: now.toISOString(), projects, contributions: entries };
}
