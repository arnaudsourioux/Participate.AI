// CI gate: one status (`ci-ok`) that passes only when every other check run and commit status
// on a commit has passed, so the ruleset needs one required check whatever checks are added later.
// Pure logic plus an injected GitHub client; no dependency.

/** Check run conclusions that count as passed. Anything else (failure, cancelled, timed_out, action_required, stale, startup_failure...) fails. */
export const OK_CONCLUSIONS = new Set(['success', 'neutral', 'skipped']);
export const DEFAULTS = { self: 'ci-ok', expect: ['contrib-ai/task'], exclude: ['contrib-ai/review'], intervalMs: 15_000, timeoutMs: 30 * 60_000 };
const SHA = /^[0-9a-f]{40}$/;

/** Keep the latest check run per name (a re-run creates a new run with a higher id). */
export function latestRuns(runs) {
  const by = new Map();
  for (const r of runs) if (!by.has(r.name) || by.get(r.name).id < r.id) by.set(r.name, r);
  return [...by.values()];
}

/**
 * Decide the gate from the commit's check runs and statuses (statuses are the latest per context).
 * Returns { state: 'success' | 'pending' | 'failure', failed, pending, passed, key }; `key` changes whenever the picture does.
 */
export function evaluate({ checkRuns, statuses, self = DEFAULTS.self, expect = DEFAULTS.expect, exclude = DEFAULTS.exclude }) {
  const skip = new Set([self, ...exclude]);
  const failed = [], pending = [], passed = [];
  for (const r of latestRuns(checkRuns)) {
    if (skip.has(r.name)) continue;
    if (r.status !== 'completed') pending.push(r.name);
    else (OK_CONCLUSIONS.has(r.conclusion) ? passed : failed).push(r.name);
  }
  const contexts = new Set();
  for (const s of statuses) {
    contexts.add(s.context);
    if (skip.has(s.context)) continue;
    if (s.state === 'pending') pending.push(s.context);
    else (s.state === 'success' ? passed : failed).push(s.context);
  }
  for (const e of expect) if (!skip.has(e) && !contexts.has(e) && !checkRuns.some((r) => r.name === e)) pending.push(e);
  for (const l of [failed, pending, passed]) l.sort();
  const state = failed.length ? 'failure' : pending.length ? 'pending' : 'success';
  return { state, failed, pending, passed, key: JSON.stringify([failed, pending, passed]) };
}

/** Status description, within GitHub's 140-character limit. */
export function describe(v) {
  const list = (names) => names.join(', ');
  const text = v.state === 'failure' ? `Failed: ${list(v.failed)}`
    : v.state === 'pending' ? `Waiting for: ${list(v.pending)}`
    : `All ${v.passed.length} checks passed`;
  return text.length > 140 ? text.slice(0, 139) + '…' : text;
}

/** Every item of a paginated list endpoint that reports `total_count` (check runs, combined status). */
export async function listAll(gh, path, key) {
  const out = [];
  for (let page = 1; ; page++) {
    const data = await gh.get(`${path}${path.includes('?') ? '&' : '?'}per_page=100&page=${page}`);
    const items = data[key] || [];
    out.push(...items);
    if (!items.length || out.length >= (data.total_count ?? 0)) return out;
  }
}

export async function snapshot(gh, repo, sha, opts) {
  const [checkRuns, statuses] = await Promise.all([
    listAll(gh, `/repos/${repo}/commits/${sha}/check-runs?filter=latest`, 'check_runs'),
    listAll(gh, `/repos/${repo}/commits/${sha}/status`, 'statuses'),
  ]);
  return evaluate({ checkRuns, statuses, ...opts });
}

/**
 * Poll until a check fails, or until nothing is pending on two polls in a row with the same
 * picture (a check that registers late still gets one interval to appear), or until the timeout.
 */
export async function waitForGate({ gh, repo, sha, now = Date.now, sleep, intervalMs = DEFAULTS.intervalMs, timeoutMs = DEFAULTS.timeoutMs, onPoll = () => {}, ...opts }) {
  const deadline = now() + timeoutMs;
  let lastKey = null;
  for (;;) {
    const v = await snapshot(gh, repo, sha, opts);
    onPoll(v);
    if (v.state === 'failure') return v;
    if (v.state === 'success' && v.key === lastKey) return v;
    lastKey = v.state === 'success' ? v.key : null;
    if (now() >= deadline) {
      const waiting = v.state === 'pending' ? v.pending : ['a stable result'];
      return { ...v, state: 'failure', failed: [], pending: waiting, timedOut: true };
    }
    await sleep(intervalMs);
  }
}

const csv = (s, d) => (s === undefined ? d : s.split(',').map((x) => x.trim()).filter(Boolean));

/** Read the gate's settings from the environment; throws on anything invalid (fail closed). */
export function config(env) {
  const repo = env.GITHUB_REPOSITORY, sha = env.CI_GATE_SHA;
  if (!env.GITHUB_TOKEN) throw new Error('GITHUB_TOKEN is not set');
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo || '')) throw new Error(`GITHUB_REPOSITORY is not owner/name: ${repo}`);
  if (!SHA.test(sha || '')) throw new Error(`CI_GATE_SHA is not a full commit SHA: ${sha}`);
  const minutes = env.CI_GATE_TIMEOUT_MINUTES === undefined ? DEFAULTS.timeoutMs / 60_000 : Number(env.CI_GATE_TIMEOUT_MINUTES);
  if (!(minutes > 0)) throw new Error(`CI_GATE_TIMEOUT_MINUTES must be a positive number: ${env.CI_GATE_TIMEOUT_MINUTES}`);
  const runUrl = env.GITHUB_RUN_ID ? `${env.GITHUB_SERVER_URL || 'https://github.com'}/${repo}/actions/runs/${env.GITHUB_RUN_ID}` : undefined;
  return {
    repo, sha, runUrl, timeoutMs: minutes * 60_000,
    self: env.CI_GATE_CONTEXT || DEFAULTS.self,
    expect: csv(env.CI_GATE_EXPECT, DEFAULTS.expect),
    exclude: csv(env.CI_GATE_EXCLUDE, DEFAULTS.exclude),
  };
}

/** Run the gate: pending status, wait, final status. Returns the process exit code (0 passed, 1 failed, 2 setup error). */
export async function main({ env, client, sleep, now = Date.now, log = console.log }) {
  let c;
  try { c = config(env); } catch (e) { log(`ci-gate: ${e.message}`); return 2; }
  const gh = client(env.GITHUB_TOKEN);
  const post = (state, description) => gh.post(`/repos/${c.repo}/statuses/${c.sha}`, { state, context: c.self, description, ...(c.runUrl ? { target_url: c.runUrl } : {}) });
  try {
    await post('pending', 'Waiting for the other checks');
    let last = '';
    const v = await waitForGate({ gh, repo: c.repo, sha: c.sha, now, sleep, timeoutMs: c.timeoutMs, self: c.self, expect: c.expect, exclude: c.exclude,
      onPoll: (p) => { const d = describe(p); if (d !== last) log(`ci-gate: ${d}`); last = d; } });
    const description = v.timedOut ? describe({ state: 'pending', pending: v.pending }).replace('Waiting for', 'Timed out waiting for').slice(0, 140) : describe(v);
    log(`ci-gate: ${v.state}: ${description}`);
    await post(v.state, description);
    return v.state === 'success' ? 0 : 1;
  } catch (e) {
    log(`ci-gate: error: ${e.message}`);
    await post('error', `Gate error: ${e.message}`.slice(0, 140)).catch(() => {});
    return 1;
  }
}

/** Minimal REST client on fetch. */
export function fetchClient(token, { api = 'https://api.github.com', fetchImpl = fetch } = {}) {
  async function req(method, path, body) {
    const res = await fetchImpl(api + path, {
      method,
      headers: { accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28', 'user-agent': 'participate-ai-ci-gate', authorization: `Bearer ${token}`, ...(body ? { 'content-type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    const data = await res.json().catch(() => null);
    if (!res.ok) throw new Error(`GitHub ${method} ${path} -> ${res.status} ${data?.message || ''}`.trim());
    return data;
  }
  return { get: (p) => req('GET', p), post: (p, b) => req('POST', p, b) };
}
