// `contrib doctor`: checks that a repository is set up for contrib-ai.
import { parse as parseYaml } from 'yaml';
import { readConfig } from './github.mjs';
import { LABELS } from './seed.mjs';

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

/** Runs every check. Returns [{ check, ok, message }]. */
export async function doctor(gh, repo) {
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
  return results;
}
