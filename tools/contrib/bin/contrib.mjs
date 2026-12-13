#!/usr/bin/env node
// Usage:
//   contrib issue <number>            process commands on one task issue
//   contrib sweep                     all open tasks + open PRs (scheduled safety net)
//   contrib pr                        handle the pull_request_target event in $GITHUB_EVENT_PATH
//   contrib registry <out-dir> [repos.json]   write registry.json for the catalogue
//   contrib labels                    create the labels task, task:proposed, contrib:claimed
//   contrib seed <dir> [--dry-run]    create one `task` issue per <dir>/*.md not already present (by title)
// Repo comes from $GITHUB_REPOSITORY (owner/name), token from $GITHUB_TOKEN.
import { readFile, writeFile, mkdir, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { client } from '../lib/github.mjs';
import { ensureLabels, seedTasks, parseSeedTask } from '../lib/seed.mjs';
import { reconcileIssue, sweep, checkPR, closedPR, buildRegistry } from '../lib/ops.mjs';

const [cmd, arg, arg2] = process.argv.slice(2);
const repo = process.env.GITHUB_REPOSITORY;
if (!repo && cmd !== undefined) { console.error('set GITHUB_REPOSITORY=owner/name'); process.exit(2); }
const gh = client();

try {
  if (cmd === 'issue') await reconcileIssue(gh, repo, Number(arg));
  else if (cmd === 'sweep') await sweep(gh, repo);
  else if (cmd === 'pr') {
    const event = JSON.parse(await readFile(process.env.GITHUB_EVENT_PATH, 'utf8'));
    if (event.action === 'closed') await closedPR(gh, repo, event.pull_request);
    else console.log(JSON.stringify(await checkPR(gh, repo, event.pull_request)));
  } else if (cmd === 'registry') {
    const extra = arg2 ? JSON.parse(await readFile(arg2, 'utf8')) : [];
    const repos = [...new Set([repo, ...extra])]; // this repo is always listed
    await mkdir(arg, { recursive: true });
    await writeFile(`${arg}/registry.json`, JSON.stringify(await buildRegistry(gh, repos), null, 2));
  } else if (cmd === 'labels') await ensureLabels(gh, repo);
  else if (cmd === 'seed') {
    const files = (await readdir(arg)).filter((f) => f.endsWith('.md') && f.toLowerCase() !== 'readme.md').sort();
    const tasks = await Promise.all(files.map(async (f) => parseSeedTask(await readFile(join(arg, f), 'utf8'))));
    await seedTasks(gh, repo, tasks, { dryRun: arg2 === '--dry-run' });
  } else {
    console.error('usage: contrib issue <n> | sweep | pr | registry <out-dir> [repos.json] | labels | seed <dir> [--dry-run]');
    process.exit(2);
  }
} catch (e) {
  console.error(e.message);
  process.exit(1);
}
