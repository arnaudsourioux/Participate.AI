// `contrib doctor`: checks that a repository is set up for contrib-ai.
import { parse as parseYaml } from 'yaml';
import { readConfig } from './github.mjs';
import { LABELS } from './seed.mjs';
import { parseRepo, PLATFORM_REPO } from './init.mjs';

export const CATEGORIES = ['open-source', 'civic', 'general-interest', 'research'];
const KEYS = { category: 1, lease: 1, metadata: 1, paths: 1, review: 1, verifier: 1, auto_merge: 1 };
const LEASE_KEYS = ['minutes', 'extend_minutes', 'max_hours', 'max_active'];
const isObj = (v) => v && typeof v === 'object' && !Array.isArray(v);
const isStrArray = (v) => Array.isArray(v) && v.every((x) => typeof x === 'string');

/** Pure validation of a parsed .contrib-ai.yml. Returns a list of error strings (empty = valid). */
export function validateConfig(cfg) {
  if (!isObj(cfg)) return ['config must be a YAML mapping'];
  const errors = [];
  for (const k of Object.keys(cfg)) if (!KEYS[k]) errors.push(`unknown key "${k}"`);
  if ('category' in cfg && !CATEGORIES.includes(cfg.category)) errors.push(`category must be one of ${CATEGORIES.join(', ')}`);
  if ('lease' in cfg) {
    if (!isObj(cfg.lease)) errors.push('lease must be a mapping');
    else for (const [k, v] of Object.entries(cfg.lease)) {
      if (!LEASE_KEYS.includes(k)) errors.push(`unknown key "lease.${k}"`);
      else if (typeof v !== 'number' || !(v > 0)) errors.push(`lease.${k} must be a positive number`);
    }
  }
  if ('metadata' in cfg) {
    if (!isObj(cfg.metadata)) errors.push('metadata must be a mapping');
    else if ('mode' in cfg.metadata && !['warn', 'block'].includes(cfg.metadata.mode)) errors.push('metadata.mode must be warn or block');
  }
  if ('paths' in cfg) {
    if (!isObj(cfg.paths)) errors.push('paths must be a mapping');
    else for (const k of ['allow', 'deny']) if (k in cfg.paths && !isStrArray(cfg.paths[k])) errors.push(`paths.${k} must be a list of strings`);
  }
  if ('review' in cfg) {
    if (!isObj(cfg.review)) errors.push('review must be a mapping');
    else for (const [k, v] of Object.entries(cfg.review)) {
      if (!['stale_days', 'peer_reviews', 'review_minutes', 'min_merged_prs'].includes(k)) errors.push(`unknown key "review.${k}"`);
      else if (['peer_reviews', 'min_merged_prs'].includes(k) ? !Number.isInteger(v) || v < 0 : typeof v !== 'number' || !(v > 0)) errors.push(`review.${k} must be a ${['peer_reviews', 'min_merged_prs'].includes(k) ? 'non-negative integer' : 'positive number'}`);
    }
  }
  if ('verifier' in cfg && cfg.verifier !== null && typeof cfg.verifier !== 'string') errors.push('verifier must be a string');
  if ('auto_merge' in cfg && typeof cfg.auto_merge !== 'boolean') errors.push('auto_merge must be true or false');
  return errors;
}

/** The three Actions settings endpoints, in the order they are reported. */
export const SETTINGS_ENDPOINTS = { actions: '', workflow: '/workflow', forkApproval: '/fork-pr-contributor-approval' };
const show = (v) => JSON.stringify(v);

/**
 * Pure check of the repository's Actions settings (docs/ADOPTING.md section 1).
 * Each input is { data } (the endpoint's JSON) or { status } (an HTTP error). Fails closed: an unreadable
 * or unknown value is an error. Every failing line ends with the settings page link.
 */
export function checkSettings(repo, { actions, workflow, forkApproval }) {
  const link = `https://github.com/${parseRepo(repo)}/settings/actions`;
  const fail = (check, message) => ({ check, ok: false, message: `${message} ${link}` });
  const unreadable = (check, r) => fail(check, `cannot read (admin token needed; HTTP ${r.status}), or run with --skip-settings:`);
  const out = [];

  if (actions.status) out.push(unreadable('actions', actions));
  else if (actions.data?.enabled === false) out.push(fail('actions', 'Actions are disabled: under "Actions permissions", choose "Allow all actions and reusable workflows":'));
  else if (actions.data?.enabled !== true) out.push(fail('actions', `unexpected value enabled=${show(actions.data?.enabled)}:`));
  // "local_only" refuses every workflow from another repository, so the platform's reusable workflows cannot run.
  else if (actions.data.allowed_actions === 'local_only') out.push(fail('actions', `"Allow ${repo.split('/')[0]} actions and reusable workflows" blocks the platform's reusable workflows: under "Actions permissions", choose "Allow all actions and reusable workflows" or allow ${PLATFORM_REPO}:`));
  else out.push({ check: 'actions', ok: true, message: 'enabled' });

  if (workflow.status) out.push(unreadable('workflow token', workflow));
  else {
    const perm = workflow.data?.default_workflow_permissions;
    if (perm === 'write') out.push(fail('workflow token', 'the default token can write: under "Workflow permissions", choose "Read repository contents and packages permissions":'));
    else if (perm !== 'read') out.push(fail('workflow token', `unexpected value default_workflow_permissions=${show(perm)}:`));
    else out.push({ check: 'workflow token', ok: true, message: 'read-only by default' });
    const approve = workflow.data?.can_approve_pull_request_reviews;
    if (approve === true) out.push({ check: 'workflow token', ok: true, warn: true, message: `workflows can approve pull requests: under "Workflow permissions", untick "Allow GitHub Actions to create and approve pull requests" ${link}` });
    else if (approve !== false && approve !== undefined) out.push(fail('workflow token', `unexpected value can_approve_pull_request_reviews=${show(approve)}:`));
  }

  if (forkApproval.status) out.push(unreadable('fork PR approval', forkApproval));
  else {
    const policy = forkApproval.data?.approval_policy;
    if (policy === 'first_time_contributors' || policy === 'all_external_contributors') out.push({ check: 'fork PR approval', ok: true, message: policy });
    else if (policy === 'first_time_contributors_new_to_github') out.push(fail('fork PR approval', 'any account older than a few days runs workflows without approval: under "Approval for running fork pull request workflows from contributors", choose "Require approval for first-time contributors" or stricter:'));
    else out.push(fail('fork PR approval', `unexpected value approval_policy=${show(policy)}:`));
  }
  return out;
}

/** Reads one settings endpoint; 403 and 404 become { status } (reported, not thrown), other errors propagate. */
async function readSetting(gh, path) {
  try { return { data: await gh.get(path) }; } catch (e) {
    if (e.status === 403 || e.status === 404) return { status: e.status };
    throw e;
  }
}

/** Runs every check. Returns [{ check, ok, warn?, message }]. `skipSettings` leaves out the Actions settings (non-admin token). */
export async function doctor(gh, repo, { skipSettings = false } = {}) {
  parseRepo(repo);
  const results = [];
  const raw = await readConfig(gh, repo);
  if (raw === null) results.push({ check: '.contrib-ai.yml', ok: false, message: 'missing at the repository root' });
  else {
    let cfg, errors;
    try { cfg = parseYaml(raw); errors = validateConfig(cfg); } catch (e) { errors = [`invalid YAML: ${e.message.split('\n')[0]}`]; }
    results.push({ check: '.contrib-ai.yml', ok: errors.length === 0, message: errors.length ? errors.join('; ') : 'valid' });
  }
  const have = new Set((await gh.all(`/repos/${repo}/labels`)).map((l) => l.name));
  const missing = LABELS.map((l) => l.name).filter((n) => !have.has(n));
  results.push({ check: 'labels', ok: missing.length === 0, message: missing.length ? `missing ${missing.join(', ')}; create them with \`contrib labels\`` : 'present' });
  if (!skipSettings) {
    const read = {};
    for (const [k, sub] of Object.entries(SETTINGS_ENDPOINTS)) read[k] = await readSetting(gh, `/repos/${repo}/actions/permissions${sub}`);
    results.push(...checkSettings(repo, read));
  }
  return results;
}

/** One output line per result: ok, warn or error. */
export const formatResult = (r) => `${r.ok ? (r.warn ? 'warn' : 'ok') : 'error'}: ${r.check}: ${r.message}`;

/** Parses `contrib doctor` arguments; unknown ones are refused. */
export function parseDoctorArgs(args) {
  const out = { skipSettings: false };
  for (const a of args) {
    if (a === '--skip-settings') out.skipSettings = true;
    else throw new Error(`unknown doctor argument "${a}" (usage: contrib doctor [--skip-settings])`);
  }
  return out;
}
