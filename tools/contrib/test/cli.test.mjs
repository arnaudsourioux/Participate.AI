// Smoke tests of the real `contrib` process (bin/contrib.mjs) against the GitHub fake served over HTTP:
// the same entry point the workflows run, with its argument parsing, exit codes and output.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { fakeGitHub } from './fake-github.mjs';
import { decodeState } from '../lib/core.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const CLI = path.join(here, '../bin/contrib.mjs');
const SEEDS = path.join(here, '../../../docs/seed-tasks');
const repo = 'org/proj';
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'contrib-cli-'));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

let fake, srv;
before(async () => {
  fake = fakeGitHub({ repo, config: 'category: civic\npaths:\n  allow: ["src/**"]\n' });
  srv = await fake.serve();
});
after(() => srv.close());

/** Run the CLI without inheriting the runner's GitHub variables. Resolves with { code, stdout, stderr }. */
function run(args, env = {}) {
  const base = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(GITHUB_|CONTRIB_)/.test(k)));
  return new Promise((resolve) => {
    execFile(process.execPath, [CLI, ...args], { env: { ...base, GITHUB_REPOSITORY: repo, GITHUB_TOKEN: 'test-token', GITHUB_API_URL: srv.url, ...env } }, (err, stdout, stderr) => {
      resolve({ code: err ? err.code : 0, stdout, stderr });
    });
  });
}
const state = (n) => decodeState(fake.stateOf(n)?.body || '');
const event = (name, payload) => { const f = path.join(tmp, name); fs.writeFileSync(f, JSON.stringify(payload)); return f; };
const prBody = (task, who) => `Closes #${task}\n\nTask: #${task}\nContributor: @${who}\nAgent: a\nModel: m\nEffort: unknown\nEffort-Source: declared`;

test('usage errors exit with code 2', async () => {
  const none = await run([], { GITHUB_REPOSITORY: '' });
  assert.equal(none.code, 2); assert.match(none.stderr, /usage: contrib <command>/);
  const noRepo = await run(['sweep'], { GITHUB_REPOSITORY: '' });
  assert.equal(noRepo.code, 2); assert.match(noRepo.stderr, /set GITHUB_REPOSITORY/);
  assert.equal((await run(['bogus'])).code, 2);
});

test('issue: processes /claim with the token from the environment; API errors exit 1', async () => {
  fake.addIssue(1);
  fake.comment(1, 'alice', '/claim');
  const r = await run(['issue', '1']);
  assert.equal(r.code, 0, r.stderr);
  assert.equal(state(1).lease.user, 'alice');
  assert.ok(fake.requests.every((q) => q.authorization === 'Bearer test-token'));
  const missing = await run(['issue', '999']);
  assert.equal(missing.code, 1); assert.match(missing.stderr, /404/);
});

test('pr: pull_request and workflow_run events, open and closed PRs', async () => {
  const pr = fake.addPull(12, { login: 'alice', body: prBody(1, 'alice'), files: ['src/a.js'] });
  const checked = await run(['pr'], { GITHUB_EVENT_PATH: event('pr.json', { pull_request: pr }) });
  assert.equal(checked.code, 0, checked.stderr);
  assert.equal(JSON.parse(checked.stdout).ok, true);
  assert.equal(state(1).pr, 12);

  const none = await run(['pr'], { GITHUB_EVENT_PATH: event('run-none.json', { workflow_run: { head_sha: 'unknown' } }) });
  assert.match(none.stdout, /no pull request found/);

  pr.state = 'closed'; pr.merged_at = '2026-12-14T12:00:00Z';
  const closed = await run(['pr'], { GITHUB_EVENT_PATH: event('run.json', { workflow_run: { head_sha: 'sha12' } }) });
  assert.equal(closed.code, 0, closed.stderr);
  assert.equal(state(1).lease, null);
  assert.match(fake.stateOf(1).body, /Done: PR #12 by @alice/);
});

test('sweep, labels, doctor', async () => {
  assert.equal((await run(['sweep'])).code, 0);
  const bad = await run(['doctor']);
  assert.equal(bad.code, 1); assert.match(bad.stdout, /error: labels: missing/);
  assert.match((await run(['labels'])).stdout, /label task created/);
  const ok = await run(['doctor']);
  assert.equal(ok.code, 0, ok.stdout); assert.match(ok.stdout, /ok: \.contrib-ai\.yml: valid\nok: labels: present\nok: actions: enabled\n/);
  fake.db.settings.workflow = 403;
  const noAdmin = await run(['doctor']);
  assert.equal(noAdmin.code, 1); assert.match(noAdmin.stdout, /error: workflow token: cannot read \(admin token needed; HTTP 403\).* https:\/\/github\.com\/org\/proj\/settings\/actions/);
  const skipped = await run(['doctor', '--skip-settings']);
  assert.equal(skipped.code, 0, skipped.stdout); assert.doesNotMatch(skipped.stdout, /actions|workflow token/);
  const typo = await run(['doctor', '--skip']);
  assert.equal(typo.code, 2); assert.match(typo.stderr, /unknown doctor argument/);
  fake.db.settings.workflow = { default_workflow_permissions: 'read', can_approve_pull_request_reviews: false };
});

test('seed: dry run creates nothing, then one issue per seed file', async () => {
  const files = fs.readdirSync(SEEDS).filter((f) => f.endsWith('.md') && f.toLowerCase() !== 'readme.md');
  const before = fake.db.issues.size;
  const dry = await run(['seed', SEEDS, '--dry-run']);
  assert.equal(dry.code, 0, dry.stderr);
  assert.equal(dry.stdout.match(/would create/g).length, files.length);
  assert.equal(fake.db.issues.size, before);
  const real = await run(['seed', SEEDS]);
  assert.equal(real.stdout.match(/created #/g).length, files.length);
  assert.equal((await run(['seed', SEEDS])).stdout.match(/skip \(exists\)/g).length, files.length, 'idempotent');
});

test('registry: an invalid repos.json exits 1 with the validation message before any API call', async () => {
  const list = path.join(tmp, 'bad-repos.json'); fs.writeFileSync(list, JSON.stringify(['z/z', 'a/a', 'not a repo']));
  const before = fake.requests.length;
  const r = await run(['registry', path.join(tmp, 'never'), list]);
  assert.equal(r.code, 1);
  assert.match(r.stderr, /repos.json: entry 2: "not a repo" is not "owner\/name"/);
  assert.equal(fake.requests.length, before, 'no API call');
  assert.equal(fs.existsSync(path.join(tmp, 'never')), false);
});

test('registry: full scan, extra repos list, incremental from a file, unusable previous falls back', async () => {
  const out = path.join(tmp, 'site');
  const full = await run(['registry', out]);
  assert.equal(full.code, 0, full.stderr); assert.match(full.stdout, /full scan/);
  const reg = JSON.parse(fs.readFileSync(path.join(out, 'registry.json'), 'utf8'));
  assert.deepEqual(reg.projects.map((p) => p.repo), [repo]);
  assert.equal(reg.contributions.find((c) => c.pr === 12).author, 'alice');

  const list = path.join(tmp, 'repos.json'); fs.writeFileSync(list, JSON.stringify([repo]));
  const prev = path.join(out, 'registry.json');
  const inc = await run(['registry', out, list, '--previous', prev]);
  assert.match(inc.stdout, new RegExp(`incremental from ${reg.generated_at}`));
  assert.equal(JSON.parse(fs.readFileSync(prev, 'utf8')).projects.length, 1, 'repo listed twice counts once');

  fs.writeFileSync(path.join(tmp, 'junk.json'), '{"x":1}');
  for (const src of [path.join(tmp, 'junk.json'), path.join(tmp, 'absent.json'), 'https://127.0.0.1:9/registry.json']) {
    const r = await run(['registry', out, '--previous', src]);
    assert.equal(r.code, 0, r.stderr); assert.match(r.stderr, /previous registry unavailable/); assert.match(r.stdout, /full scan/);
  }
});
