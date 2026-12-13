// Pure coordination logic: no network, no clock reads. Everything is testable.

export const RELEASE_REASONS = ['task_wrong', 'missing_info', 'blocked', 'out_of_time', 'other'];
export const STATE_MARKER = 'contrib-ai:state';
export const CHECK_MARKER = 'contrib-ai:check';
export const LABEL_TASK = 'task';
export const LABEL_CLAIMED = 'contrib:claimed';

export const DEFAULT_CONFIG = {
  category: 'open-source',
  lease: { minutes: 120, extend_minutes: 120, max_hours: 12, max_active: 3 },
  review: { stale_days: 7, peer_reviews: 0, review_minutes: 120, min_merged_prs: 1 },
  metadata: { mode: 'warn' }, // warn | block
  paths: { allow: ['**'], deny: ['.github/**', '.contrib-ai.yml'] },
  verifier: null,
  auto_merge: false,
};

export function mergeConfig(user = {}) {
  const c = structuredClone(DEFAULT_CONFIG);
  for (const [k, v] of Object.entries(user || {})) {
    c[k] = v && typeof v === 'object' && !Array.isArray(v) && c[k] && typeof c[k] === 'object' ? { ...c[k], ...v } : v;
  }
  return c;
}

// ---- commands -------------------------------------------------------------

export function parseCommand(body = '') {
  for (const raw of body.split(/\r?\n/)) {
    const line = raw.trim();
    let m;
    // review commands first: "/claim-review" also matches /^\/claim\b/
    if (/^\/claim-review\b/i.test(line)) {
      const org = body.match(/^\s*Organization:\s*(.+?)\s*$/im);
      return { cmd: 'claim-review', organization: org ? org[1].slice(0, 100) : null };
    }
    if (/^\/release-review\b/i.test(line)) return { cmd: 'release-review' };
    if ((m = line.match(/^\/review\s+(accept|fix)\b\s*(.*)$/i))) {
      const after = body.split(/\r?\n/).slice(body.split(/\r?\n/).indexOf(raw) + 1).join('\n');
      return { cmd: 'review', verdict: m[1].toLowerCase(), evidence: `${m[2]}\n${after}`.trim().slice(0, 1000) };
    }
    if (/^\/review\b/i.test(line)) return { cmd: 'review', verdict: null, evidence: '' };
    if (/^\/claim\b/i.test(line)) return { cmd: 'claim' };
    if (/^\/heartbeat\b/i.test(line)) return { cmd: 'heartbeat' };
    if ((m = line.match(/^\/release\b\s*(\S+)?\s*(.*)$/i))) {
      const reason = (m[1] || 'other').toLowerCase();
      return { cmd: 'release', reason: RELEASE_REASONS.includes(reason) ? reason : 'other', note: (m[2] || '').slice(0, 500) };
    }
  }
  return null;
}

// ---- state (stored as hidden JSON in one bot comment per task issue) -------

export const emptyState = () => ({ v: 1, lease: null, pr: null, last: 0, history: [] });

export function decodeState(body = '') {
  const m = body.match(new RegExp(`<!-- ${STATE_MARKER} (\\{.*?\\}) -->`, 's'));
  if (!m) return null;
  try { return { ...emptyState(), ...JSON.parse(m[1]) }; } catch { return null; }
}

const fmt = (iso) => iso.replace('T', ' ').slice(0, 16) + ' UTC';

export function renderState(state) {
  const l = state.lease;
  let status;
  if (state.closed) status = state.done ? `Done: PR #${state.done.pr} by @${state.done.user} was merged.` : 'Closed.';
  else if (state.pr && l) status = `In review: PR #${state.pr} by @${l.user}.`;
  else if (l) status = `Reserved by @${l.user} until ${fmt(l.expiresAt)} (hard limit ${fmt(l.hardLimit)}). Extend with \`/heartbeat\`, give up with \`/release <reason>\`.`;
  else status = 'Open: comment `/claim` to reserve this task (type the whole command; GitHub\'s "/" menu does not list it).';
  const reviews = currentReviews(state);
  if (state.pr && reviews.length) {
    const parts = reviews.map((r) => r.status === 'done' ? `@${r.user} ${r.verdict}` : `@${r.user} reviewing until ${fmt(r.expiresAt)}`);
    status += `\nPeer reviews: ${parts.join(', ')}. Review with \`/claim-review\`, then \`/review accept|fix <evidence>\`.`;
  }
  const hist = state.history.slice(-5).map((h) => `- ${fmt(h.at)} @${h.user} ${h.event}${h.reason ? ` (${h.reason})` : ''}`).join('\n');
  // Escape < and > so user text in the state (review evidence, organization) cannot close the hidden block early.
  const hidden = JSON.stringify(state).replace(/</g, '\\u003c').replace(/>/g, '\\u003e');
  return `**Task status:** ${status}\n${hist ? `\n<details><summary>History</summary>\n\n${hist}\n</details>\n` : ''}\n<!-- ${STATE_MARKER} ${hidden} -->`;
}

export const isActive = (lease, now) => !!lease && Date.parse(lease.expiresAt) > now.getTime();

const addMin = (now, min) => new Date(now.getTime() + min * 60000).toISOString();
const log = (state, user, event, now, reason) => {
  state.history = [...state.history, { at: now.toISOString(), user, event, ...(reason ? { reason } : {}) }].slice(-20);
};

/**
 * Apply one command. `activeCount` = active leases held by actor on OTHER issues.
 * Returns { state, ok, message }. Never mutates the input state.
 */
export function applyCommand(input, command, { actor, now, config, activeCount = 0, isMaintainer = false }) {
  const state = structuredClone(input);
  const cfg = config.lease;
  const lease = isActive(state.lease, now) || state.pr ? state.lease : null;
  if (!lease && state.lease) { log(state, state.lease.user, 'expired', now); state.lease = null; }

  if (command.cmd === 'claim') {
    if (lease && lease.user === actor) return { state, ok: true, message: 'already yours' };
    if (lease) return { state, ok: false, message: `already reserved by @${lease.user}` };
    if (activeCount >= cfg.max_active) return { state, ok: false, message: `limit of ${cfg.max_active} active tasks reached` };
    state.lease = { user: actor, claimedAt: now.toISOString(), expiresAt: addMin(now, cfg.minutes), hardLimit: addMin(now, cfg.max_hours * 60) };
    log(state, actor, 'claimed', now);
    return { state, ok: true, message: 'reserved' };
  }
  if (command.cmd === 'heartbeat') {
    if (!lease || lease.user !== actor) return { state, ok: false, message: 'you do not hold this task' };
    if (state.pr) return { state, ok: true, message: 'in review, no expiry' };
    const next = Math.min(now.getTime() + cfg.extend_minutes * 60000, Date.parse(lease.hardLimit));
    state.lease = { ...lease, expiresAt: new Date(next).toISOString() };
    log(state, actor, 'heartbeat', now);
    return { state, ok: true, message: next === Date.parse(lease.hardLimit) ? 'extended to hard limit' : 'extended' };
  }
  if (command.cmd === 'release') {
    if (!lease) return { state, ok: false, message: 'task is not reserved' };
    if (lease.user !== actor && !isMaintainer) return { state, ok: false, message: 'only the holder or a maintainer can release' };
    log(state, actor, 'released', now, command.reason);
    state.lease = null; state.pr = null;
    return { state, ok: true, message: `released (${command.reason})` };
  }
  return { state, ok: false, message: 'unknown command' };
}

/** Expire leases without a PR, and review slots past their time. Returns { state, changed }. */
export function expire(input, now) {
  const reviewed = expireReviews(input, now);
  if (reviewed.changed) input = reviewed.state;
  if (!input.lease || input.pr || isActive(input.lease, now)) return { state: input, changed: reviewed.changed };
  const state = structuredClone(input);
  log(state, state.lease.user, 'expired', now, 'out_of_time');
  state.lease = null;
  return { state, changed: true };
}

// ---- PR metadata -----------------------------------------------------------

export const META_FIELDS = ['Task', 'Contributor', 'Organization', 'Agent', 'Model', 'Compute', 'Effort', 'Effort-Source'];
export const COMPUTE = ['api', 'subscription', 'local', 'rented']; // optional field
const REQUIRED = ['Task', 'Contributor', 'Agent', 'Model', 'Effort', 'Effort-Source'];

/** Without a closing keyword the merged PR leaves the task issue open and the task shows as open again. */
export const closingError = (task) => `PR body must contain "Closes #${task}" (add the line \`Closes #${task}\` to the PR body)`;

export function parseMetadata(body = '') {
  const fields = {};
  for (const line of body.split(/\r?\n/)) {
    const m = line.trim().match(/^([A-Za-z-]+):\s*(.+)$/);
    if (m) {
      const key = META_FIELDS.find((f) => f.toLowerCase() === m[1].toLowerCase());
      if (key && !(key in fields)) fields[key] = m[2].trim();
    }
  }
  const errors = REQUIRED.filter((f) => !fields[f]).map((f) => `missing field ${f}`);
  if (fields['Effort-Source'] && !['declared', 'measured'].includes(fields['Effort-Source'].toLowerCase())) errors.push('Effort-Source must be declared or measured');
  if (fields.Compute && !COMPUTE.includes(fields.Compute.toLowerCase())) errors.push(`Compute must be one of ${COMPUTE.join(', ')}`);
  const task = fields.Task ? Number((fields.Task.match(/#?(\d+)/) || [])[1]) || null : null;
  if (fields.Task && !task) errors.push('Task must be an issue number like #12');
  const closes = [...body.matchAll(/\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)\s+#(\d+)/gi)].map((m) => Number(m[1]));
  // Not a metadata error: checkPullRequest blocks on it in every mode (see closingError).
  const closing = task && !closes.includes(task) ? closingError(task) : null;
  return { fields, task, errors, closing };
}

// ---- evidence (format borrowed from Open Task Relay, MIT) ---------------------

export const EVIDENCE_HEADINGS = ['What I checked', 'Result', 'Evidence', 'Limitations', 'Next useful check'];

/** Missing evidence headings ("## What I checked", "**Result**", "Result:" all accepted). */
export function missingEvidence(body = '') {
  return EVIDENCE_HEADINGS.filter((h) => !new RegExp(`^\\s*(?:#{1,6}\\s*|\\*\\*)?${h}\\b`, 'im').test(body));
}

// ---- path scope ------------------------------------------------------------

export function globToRegExp(glob) {
  let re = '';
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === '*') {
      if (glob[i + 1] === '*') { i++; if (glob[i + 1] === '/') { i++; re += '(?:.*/)?'; } else re += '.*'; }
      else re += '[^/]*';
    } else if (c === '?') re += '[^/]';
    else re += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${re}$`);
}

export function checkScope(files, { allow = ['**'], deny = [] } = {}) {
  const A = allow.map(globToRegExp), D = deny.map(globToRegExp);
  return files.filter((f) => !A.some((r) => r.test(f)) || D.some((r) => r.test(f)));
}

/** Task issue body may declare "### Allowed paths" with one glob per line (issue form). */
export function taskPaths(issueBody = '') {
  const m = issueBody.match(/###\s*Allowed paths\s*\n([\s\S]*?)(?=\n###|$)/i);
  if (!m) return null;
  const globs = m[1].split('\n').map((s) => s.replace(/^[-*]\s*/, '').replace(/`/g, '').trim()).filter((s) => s && s !== '_No response_');
  return globs.length ? globs : null;
}

/** Full PR verdict, given facts fetched by the caller. */
export function checkPullRequest({ body, author, files, state, issueOpen, isTaskIssue, config, issueBody }) {
  const meta = parseMetadata(body);
  // No Task line at all: a maintainer PR. Metadata is optional there, so report nothing.
  // A Task line that is present but invalid or malformed (empty, "**Task:** #5", "Task : #5")
  // keeps its errors, so the contributor learns the task was not linked.
  if (!('Task' in meta.fields) && !/^[\s>*_`]*task[\s*_`]*:/im.test(body)) meta.errors = [];
  const errors = [...meta.errors];
  if (meta.closing) errors.push(meta.closing);
  if (meta.task) {
    if (!isTaskIssue) errors.push(`#${meta.task} is not a task issue`);
    else if (!issueOpen) errors.push(`task #${meta.task} is closed`);
    const holder = state?.lease?.user;
    if (!holder) errors.push(`task #${meta.task} is not reserved; comment /claim on it first`);
    else if (holder !== author) errors.push(`task #${meta.task} is reserved by @${holder}, not @${author}`);
    if (meta.fields.Contributor && meta.fields.Contributor.replace(/^@/, '') !== author) errors.push(`Contributor must be @${author}`);
  }
  // Scope applies only to PRs that claim a task: maintainers' own PRs are not restricted.
  if (meta.task) {
    const allow = taskPaths(issueBody) || config.paths.allow;
    const outside = checkScope(files, { allow, deny: config.paths.deny });
    if (outside.length) errors.push(`files outside allowed scope: ${outside.slice(0, 10).join(', ')}`);
  }
  const taskErrors = errors.filter((e) => !meta.errors.includes(e));
  const blocking = taskErrors.length > 0 || (config.metadata.mode === 'block' && meta.errors.length > 0);
  const missing = meta.task ? missingEvidence(body) : [];
  const warnings = missing.length ? [`evidence section incomplete, missing: ${missing.join(', ')}`] : [];
  return { ok: errors.length === 0, blocking, errors, warnings, meta };
}

// ---- registry --------------------------------------------------------------

const REPO_NAME = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})\/[A-Za-z0-9._-]{1,100}$/;
/** True for a well-formed `owner/name` (a name made only of dots is not a repository). */
export const isRepoName = (r) => typeof r === 'string' && REPO_NAME.test(r) && r.split('/')[1].replace(/\./g, '') !== '';

/**
 * Validate the catalogue list (catalogue/repos.json): a sorted array of unique `owner/name` strings.
 * Returns the list; throws with every problem found, so a bad registration PR fails before any API call.
 */
export function validateRepoList(json) {
  if (!Array.isArray(json)) throw new Error('repos.json: expected an array of "owner/name" strings');
  const errors = [];
  const seen = new Set();
  json.forEach((r, i) => {
    if (typeof r !== 'string') errors.push(`entry ${i}: expected a string, got ${r === null ? 'null' : typeof r}`);
    else if (!isRepoName(r)) errors.push(`entry ${i}: "${r}" is not "owner/name"`);
    else if (seen.has(r.toLowerCase())) errors.push(`entry ${i}: "${r}" is listed twice`);
    else seen.add(r.toLowerCase());
  });
  if (!errors.length) {
    const sorted = [...json].sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase(), 'en'));
    const at = json.findIndex((r, i) => r !== sorted[i]);
    if (at >= 0) errors.push(`entry ${at}: list is not sorted ("${json[at]}" should come after "${sorted[at]}")`);
  }
  if (errors.length) throw new Error(`repos.json: ${errors.join('; ')}`);
  return json;
}

export function registryEntry(repo, pr) {
  const { fields, task } = parseMetadata(pr.body || '');
  return {
    repo, pr: pr.number, task, merged_at: pr.merged_at, author: pr.user?.login,
    organization: fields.Organization || null, agent: fields.Agent || null, model: fields.Model || null, compute: (fields.Compute || '').toLowerCase() || null,
    effort: fields.Effort || null, effort_parsed: parseEffort(fields.Effort), effort_source: (fields['Effort-Source'] || '').toLowerCase() || null,
    via_platform: !!task,
  };
}

export function summarize(entries, now, days = 30) {
  const since = now.getTime() - days * 864e5;
  const byRepo = {};
  for (const e of entries) {
    const r = (byRepo[e.repo] ||= { repo: e.repo, merged: 0, via_platform: 0, contributors: new Set(), contributors_30d: new Set(), organizations: new Set(), first: e.merged_at });
    if (e.kind === 'review') {
      r.reviews = (r.reviews || 0) + 1;
      r.contributors.add(e.author); if (Date.parse(e.merged_at) >= since) r.contributors_30d.add(e.author); if (e.organization) r.organizations.add(e.organization);
      continue;
    }
    r.merged++;
    if (e.via_platform) { r.via_platform++; r.contributors.add(e.author); if (Date.parse(e.merged_at) >= since) r.contributors_30d.add(e.author); if (e.organization) r.organizations.add(e.organization); }
    if (e.merged_at < r.first) r.first = e.merged_at;
  }
  return Object.values(byRepo).map((r) => ({
    repo: r.repo, merged: r.merged, via_platform: r.via_platform, reviews: r.reviews || 0,
    via_platform_ratio: r.merged ? +(r.via_platform / r.merged).toFixed(3) : 0,
    contributors: r.contributors.size, contributors_30d: r.contributors_30d.size,
    organizations: [...r.organizations].sort(), first_contribution: r.first,
  }));
}

// ---- effort ----------------------------------------------------------------

const scale = (n, s = '') => n * ({ k: 1e3, m: 1e6 }[s.toLowerCase()] || 1);

/**
 * Best-effort numbers from the free-text Effort field, e.g. "120k in / 8k out, $0.42, 25 min".
 * Missing or unparseable values are null. Never throws.
 */
export function parseEffort(text) {
  const out = { tokens_in: null, tokens_out: null, cost_usd: null, minutes: null };
  if (typeof text !== 'string' || !text.trim() || /^\s*unknown\s*$/i.test(text)) return out;
  const t = text.replace(/(\d),(?=\d{3}\b)/g, '$1'); // 120,000 -> 120000
  const N = '(\\d+(?:\\.\\d+)?)\\s*([kKmM])?\\b';
  let m;
  if ((m = t.match(new RegExp(`${N}\\s*(?:tokens?\\s*)?(?:in(?:put)?)\\b`, 'i')))) out.tokens_in = Math.round(scale(+m[1], m[2]));
  if ((m = t.match(new RegExp(`${N}\\s*(?:tokens?\\s*)?(?:out(?:put)?)\\b`, 'i')))) out.tokens_out = Math.round(scale(+m[1], m[2]));
  if ((m = t.match(/\$\s*(\d+(?:\.\d+)?)/) || t.match(/(\d+(?:\.\d+)?)\s*(?:USD|\$)/i))) out.cost_usd = +m[1];
  let minutes = 0, found = false;
  if ((m = t.match(/(\d+(?:\.\d+)?)\s*h(?:ours?|rs?)?\b/i))) { minutes += +m[1] * 60; found = true; }
  if ((m = t.match(/(\d+(?:\.\d+)?)\s*(?:min(?:utes?|s)?|m)\b(?!\s*(?:in|out|tokens?))/i))) { minutes += +m[1]; found = true; }
  if (found) out.minutes = Math.round(minutes * 10) / 10;
  return out;
}

// ---- stalled review ----------------------------------------------------------

/**
 * Decide what to do with a task PR after a reviewer requested changes.
 * reviews: PR reviews ({ id, user, state, submitted_at, commit_id }); headSha: current PR head;
 * holderComments: ISO dates of comments by the holder on the PR; warned: review id already warned about.
 * Returns { action: 'none' | 'warn' | 'release', reviewId, since }.
 */
export function staleReview({ reviews = [], headSha, holder, holderComments = [], now, days = 7, warned = null }) {
  const latest = {};
  for (const r of [...reviews].sort((a, b) => a.submitted_at.localeCompare(b.submitted_at))) {
    if (!r.user || r.user.login === holder || r.state === 'PENDING') continue;
    if (r.state !== 'COMMENTED' || !latest[r.user.login]) latest[r.user.login] = r;
  }
  const requests = Object.values(latest).filter((r) => r.state === 'CHANGES_REQUESTED').sort((a, b) => b.submitted_at.localeCompare(a.submitted_at));
  const req = requests[0];
  if (!req) return { action: 'none' };
  if (req.commit_id && headSha && req.commit_id !== headSha) return { action: 'none', reviewId: req.id }; // pushed since the request
  const since = [req.submitted_at, ...holderComments.filter((d) => d > req.submitted_at)].sort().at(-1);
  const age = now.getTime() - Date.parse(since), limit = days * 864e5;
  if (age >= limit) return { action: 'release', reviewId: req.id, since };
  if (age >= limit - 864e5 && warned !== `${req.id}@${since}`) return { action: 'warn', reviewId: req.id, since };
  return { action: 'none', reviewId: req.id, since };
}

// ---- peer review (D18) -------------------------------------------------------

/** Reviews of the currently linked PR (a new PR starts with none). */
export const currentReviews = (state) => (state.pr && state.reviewsFor === state.pr ? state.reviews || [] : []);

export function expireReviews(input, now) {
  const reviews = currentReviews(input);
  const late = reviews.filter((r) => r.status === 'reserved' && Date.parse(r.expiresAt) <= now.getTime());
  if (!late.length) return { state: input, changed: false };
  const state = structuredClone(input);
  state.reviews = reviews.filter((r) => !late.includes(r));
  for (const r of late) log(state, r.user, 'review slot expired', now);
  return { state, changed: true };
}

/**
 * Apply /claim-review, /review, /release-review. Facts fetched by the caller:
 * prAuthor, prOrganization (PR metadata), mergedCount (actor's merged PRs in the repo, only needed for claim-review).
 */
export function applyReviewCommand(input, command, { actor, now, config, prAuthor, prOrganization = null, mergedCount = 0 }) {
  const cfg = { peer_reviews: 0, review_minutes: 120, min_merged_prs: 1, ...(config.review || {}) };
  if (!(cfg.peer_reviews > 0)) return { state: input, ok: false, message: 'peer review is not enabled for this project' };
  if (!input.pr) return { state: input, ok: false, message: 'there is no pull request to review yet' };
  let state = expireReviews(input, now).state;
  state = structuredClone(state);
  if (state.reviewsFor !== state.pr) { state.reviewsFor = state.pr; state.reviews = []; }
  const mine = state.reviews.find((r) => r.user === actor);

  if (command.cmd === 'claim-review') {
    // Without the PR author the self-review rule cannot be checked: refuse rather than guess.
    if (!prAuthor) return { state, ok: false, message: 'could not read the pull request; try again later' };
    if (actor === prAuthor) return { state, ok: false, message: 'you cannot review your own pull request' };
    if (command.organization && prOrganization && command.organization.toLowerCase() === prOrganization.toLowerCase()) return { state, ok: false, message: 'a reviewer cannot be from the author\'s organization' };
    if (mine) return { state, ok: mine.status === 'reserved', message: mine.status === 'reserved' ? 'already yours' : 'you already reviewed this pull request; use /review to change your verdict' };
    if (state.reviews.length >= cfg.peer_reviews) return { state, ok: false, message: `all ${cfg.peer_reviews} review slots are taken` };
    if (mergedCount < cfg.min_merged_prs) return { state, ok: false, message: `reviewers need at least ${cfg.min_merged_prs} merged pull request(s) in this repository` };
    state.reviews.push({ user: actor, status: 'reserved', expiresAt: addMin(now, cfg.review_minutes), at: now.toISOString(), ...(command.organization ? { organization: command.organization } : {}) });
    log(state, actor, `claimed a review of PR #${state.pr}`, now);
    return { state, ok: true, message: 'review slot reserved' };
  }
  if (command.cmd === 'review') {
    if (!mine) return { state, ok: false, message: 'claim a review slot first with /claim-review' };
    if (!command.verdict) return { state, ok: false, message: 'use /review accept <evidence> or /review fix <evidence>' };
    if (!command.evidence) return { state, ok: false, message: 'evidence is required: what you checked and the command you ran' };
    Object.assign(mine, { status: 'done', verdict: command.verdict, evidence: command.evidence, at: now.toISOString() });
    delete mine.expiresAt;
    log(state, actor, `review of PR #${state.pr}: ${command.verdict}`, now);
    return { state, ok: true, message: `review recorded (${command.verdict})` };
  }
  if (command.cmd === 'release-review') {
    if (!mine || mine.status !== 'reserved') return { state, ok: false, message: 'you do not hold a review slot' };
    state.reviews = state.reviews.filter((r) => r !== mine);
    log(state, actor, 'released a review slot', now);
    return { state, ok: true, message: 'review slot released' };
  }
  return { state, ok: false, message: 'unknown command' };
}

/** Commit status for contrib-ai/review. reviews: current reviews of the PR; needed: review.peer_reviews. */
export function reviewStatus(reviews = [], needed) {
  const done = reviews.filter((r) => r.status === 'done');
  const fix = done.filter((r) => r.verdict === 'fix');
  const accepted = done.filter((r) => r.verdict === 'accept').length;
  if (fix.length) return { state: 'failure', description: `Changes requested by ${fix.map((r) => '@' + r.user).join(', ')}`.slice(0, 130) };
  if (accepted >= needed) return { state: 'success', description: `${accepted}/${needed} peer reviews accepted` };
  return { state: 'pending', description: `${accepted}/${needed} peer reviews accepted; review with /claim-review on the task` };
}

/** Registry entries for the done reviews of a merged task PR. */
export function reviewEntries(repo, pr, task, state) {
  if (!state || state.reviewsFor !== pr.number) return [];
  return (state.reviews || []).filter((r) => r.status === 'done').map((r) => ({
    repo, pr: pr.number, task, kind: 'review', merged_at: pr.merged_at, reviewed_at: r.at, author: r.user, verdict: r.verdict,
    organization: r.organization || null, agent: null, model: null, compute: null, effort: null, effort_source: null, via_platform: true,
  }));
}
