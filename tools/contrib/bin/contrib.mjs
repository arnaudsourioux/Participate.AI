#!/usr/bin/env node
// Usage: see USAGE in lib/init.mjs (`contrib help`).
import { readFile, writeFile, mkdir, readdir } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { client } from '../lib/github.mjs';
import { doctor, formatResult, parseDoctorArgs } from '../lib/doctor.mjs';
import { ensureLabels, seedTasks, parseSeedTask } from '../lib/seed.mjs';
import { validateRepoList } from '../lib/core.mjs';
import { PLATFORM_REPO, TEMPLATES, USAGE, NEXT_STEPS, parseInitArgs, parseRepo, defaultRef, repoFromGitConfig, render, planInit, summarize } from '../lib/init.mjs';
import { reconcileIssue, sweep, checkPR, closedPR, buildRegistry, findPRForRun } from '../lib/ops.mjs';

const [cmd, arg, arg2] = process.argv.slice(2);
const readOrUndefined = (f) => readFile(f, 'utf8').catch((e) => { if (e.code === 'ENOENT') return undefined; throw e; });

/** `contrib init`: render the templates, compare with the target directory, write or report. */
async function init(args) {
  const opts = parseInitArgs(args);
  const pkg = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
  const ref = opts.ref || defaultRef(pkg.version);
  const target = opts.repo || process.env.GITHUB_REPOSITORY || repoFromGitConfig(await readOrUndefined(join(opts.dir, '.git/config')));
  if (!target) throw new Error('cannot tell the repository: pass --repo owner/name (no github.com origin found)');
  const vars = { PLATFORM_REPO, REF: ref, REPO: parseRepo(target) };
  const files = await Promise.all(TEMPLATES.map(async (t) => ({ path: t.dest, content: render(await readFile(new URL(`../templates/${t.src}`, import.meta.url), 'utf8'), vars) })));
  const existing = {};
  for (const f of files) { const c = await readOrUndefined(join(opts.dir, f.path)); if (c !== undefined) existing[f.path] = c; }
  const { write, drift, lines } = summarize(planInit(files, existing, opts), opts);
  console.log(`contrib init: ${target} -> ${PLATFORM_REPO}@${ref}${opts.check ? ' (check only)' : ''}`);
  for (const l of lines) console.log(`  ${l}`);
  for (const f of write) {
    await mkdir(dirname(join(opts.dir, f.path)), { recursive: true });
    await writeFile(join(opts.dir, f.path), f.content);
  }
  if (opts.check) { if (drift) process.exitCode = 1; }
  else console.log(NEXT_STEPS);
}

if (cmd === 'help' || cmd === '--help') { console.log(USAGE); process.exit(0); }
if (cmd === 'init') {
  try { await init(process.argv.slice(3)); } catch (e) { console.error(e.message); process.exit(2); }
  process.exit();
}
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
    let opts;
    try { opts = parseDoctorArgs(process.argv.slice(3)); } catch (e) { console.error(e.message); process.exit(2); }
    const results = await doctor(gh, repo, opts);
    for (const r of results) console.log(formatResult(r));
    if (results.some((r) => !r.ok)) process.exit(1);
  } else if (cmd === 'labels') await ensureLabels(gh, repo);
  else if (cmd === 'seed') {
    const files = (await readdir(arg)).filter((f) => f.endsWith('.md') && f.toLowerCase() !== 'readme.md').sort();
    const tasks = await Promise.all(files.map(async (f) => parseSeedTask(await readFile(join(arg, f), 'utf8'))));
    await seedTasks(gh, repo, tasks, { dryRun: arg2 === '--dry-run' });
  } else {
    console.error(USAGE);
    process.exit(2);
  }
} catch (e) {
  console.error(e.message);
  process.exit(1);
}
