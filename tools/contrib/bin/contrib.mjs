#!/usr/bin/env node
// Usage:
//   contrib issue <number>            process commands on one task issue
//   contrib sweep                     all open tasks + open PRs (scheduled safety net)
//   contrib pr                        handle the PR event in $GITHUB_EVENT_PATH (workflow_run or pull_request_target)
//   contrib registry <out-dir> [repos.json] [--previous <path-or-https-url>]   write registry.json; incremental with --previous
//   contrib doctor                    check .contrib-ai.yml and labels; exit 1 if a check fails
//   contrib labels                    create the labels task, task:proposed, contrib:claimed
//   contrib seed <dir> [--dry-run]    create one `task` issue per <dir>/*.md not already present (by title)
// Repo comes from $GITHUB_REPOSITORY (owner/name), token from $GITHUB_TOKEN.
import { readFile, writeFile, mkdir, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { client } from '../lib/github.mjs';
import { doctor } from '../lib/doctor.mjs';
import { ensureLabels, seedTasks, parseSeedTask } from '../lib/seed.mjs';
import { validateRepoList } from '../lib/core.mjs';
import { reconcileIssue, sweep, checkPR, closedPR, buildRegistry, findPRForRun } from '../lib/ops.mjs';

const [cmd, arg, arg2] = process.argv.slice(2);
const repo = process.env.GITHUB_REPOSITORY;
if (!repo && cmd !== undefined) { console.error('set GITHUB_REPOSITORY=owner/name'); process.exit(2); }
const gh = client();

/** Previous registry.json from a file or an https URL; null (full scan) on any failure. */
async function loadPrevious(src) {
  try {
    const text = /^https:\/\//.test(src) ? await fetch(src).then((r) => { if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.text(); }) : await readFile(src, 'utf8');
    const data = JSON.parse(text);
    if (!Array.isArray(data.contributions) || !Date.parse(data.generated_at)) throw new Error('not a registry.json');
    return data;
  } catch (e) {
    console.error(`previous registry unavailable (${e.message}): full scan`);
    return null;
  }
}

try {
  if (cmd === 'issue') await reconcileIssue(gh, repo, Number(arg));
  else if (cmd === 'sweep') await sweep(gh, repo);
  else if (cmd === 'pr') {
    const event = JSON.parse(await readFile(process.env.GITHUB_EVENT_PATH, 'utf8'));
    // workflow_run (default): the PR is looked up through the API from the run's head SHA.
    // pull_request_target (still supported where the repository's Actions policy allows it): PR in the payload.
    const pr = event.workflow_run ? await findPRForRun(gh, repo, event.workflow_run) : event.pull_request;
    if (!pr) console.log('no pull request found for this run');
    else if (pr.state === 'closed') await closedPR(gh, repo, pr);
    else console.log(JSON.stringify(await checkPR(gh, repo, pr)));
  } else if (cmd === 'registry') {
    const rest = process.argv.slice(4);
    const p = rest.indexOf('--previous');
    const prevSrc = p >= 0 ? rest.splice(p, 2)[1] : null;
    // Validated before any API call: a bad catalogue list fails with a clear message, not halfway through the scan.
    const extra = rest[0] ? validateRepoList(JSON.parse(await readFile(rest[0], 'utf8'))) : [];
    const repos = [...new Set([repo, ...extra])]; // this repo is always listed
    const previous = prevSrc ? await loadPrevious(prevSrc) : null;
    console.log(previous ? `incremental from ${previous.generated_at}` : 'full scan');
    await mkdir(arg, { recursive: true });
    await writeFile(`${arg}/registry.json`, JSON.stringify(await buildRegistry(gh, repos, { previous }), null, 2));
  } else if (cmd === 'doctor') {
    const results = await doctor(gh, repo);
    for (const r of results) console.log(`${r.ok ? 'ok' : 'error'}: ${r.check}: ${r.message}`);
    if (results.some((r) => !r.ok)) process.exit(1);
  } else if (cmd === 'labels') await ensureLabels(gh, repo);
  else if (cmd === 'seed') {
    const files = (await readdir(arg)).filter((f) => f.endsWith('.md') && f.toLowerCase() !== 'readme.md').sort();
    const tasks = await Promise.all(files.map(async (f) => parseSeedTask(await readFile(join(arg, f), 'utf8'))));
    await seedTasks(gh, repo, tasks, { dryRun: arg2 === '--dry-run' });
  } else {
    console.error('usage: contrib issue <n> | sweep | pr | registry <out-dir> [repos.json] [--previous <path-or-url>] | doctor | labels | seed <dir> [--dry-run]');
    process.exit(2);
  }
} catch (e) {
  console.error(e.message);
  process.exit(1);
}
