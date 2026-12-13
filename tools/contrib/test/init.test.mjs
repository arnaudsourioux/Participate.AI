// `contrib init`: pure planning (lib/init.mjs), the shipped templates, and the real CLI on a temporary directory.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse as parseYaml } from 'yaml';
import { PLATFORM_REPO, CONFIG_PATH, TEMPLATES, USAGE, parseRef, defaultRef, parseRepo, parseInitArgs, repoFromGitConfig, render, planInit, summarize } from '../lib/init.mjs';
import { validateConfig } from '../lib/doctor.mjs';
import { DEFAULT_CONFIG, mergeConfig } from '../lib/core.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const CLI = path.join(here, '../bin/contrib.mjs');
const TPL = path.join(here, '../templates');
const VERSION = JSON.parse(fs.readFileSync(path.join(here, '../package.json'), 'utf8')).version;
const SHA = 'a'.repeat(40);
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'contrib-init-'));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

const rendered = (ref = 'v1.2.3', repo = 'acme/app') => TEMPLATES.map((t) => ({ path: t.dest, content: render(fs.readFileSync(path.join(TPL, t.src), 'utf8'), { PLATFORM_REPO, REF: ref, REPO: repo }) }));
const byPath = (files) => Object.fromEntries(files.map((f) => [f.path, f.content]));

function run(args, env = {}) {
  const base = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(GITHUB_|CONTRIB_)/.test(k)));
  return new Promise((resolve) => {
    execFile(process.execPath, [CLI, ...args], { env: { ...base, ...env } }, (err, stdout, stderr) => resolve({ code: err ? err.code : 0, stdout, stderr }));
  });
}
const freshDir = (name) => { const d = path.join(tmp, name); fs.mkdirSync(d); return d; };

test('PLATFORM_REPO is one owner/name constant', () => {
  assert.equal(parseRepo(PLATFORM_REPO), PLATFORM_REPO);
});

test('parseRef: release tags and full SHAs only; defaultRef follows package.json', () => {
  assert.equal(parseRef('v0.1.0'), 'v0.1.0');
  assert.equal(parseRef(SHA), SHA);
  for (const bad of ['main', 'v1.2', '1.2.3', 'v1.2.3-rc1', 'abc123', 'A'.repeat(40), `${SHA}0`, '', undefined]) assert.throws(() => parseRef(bad), /--ref must be/);
  assert.equal(defaultRef(VERSION), `v${VERSION}`);
  assert.throws(() => defaultRef('next'), /--ref must be/);
});

test('parseInitArgs: defaults, flags, refusals', () => {
  assert.deepEqual(parseInitArgs([]), { dir: '.', ref: null, repo: null, force: false, check: false });
  assert.deepEqual(parseInitArgs(['x', '--ref', SHA, '--repo', 'a/b', '--force', '--check']), { dir: 'x', ref: SHA, repo: 'a/b', force: true, check: true });
  assert.throws(() => parseInitArgs(['--ref', 'main']), /branch names are refused/);
  assert.throws(() => parseInitArgs(['--ref']), /--ref needs a value/);
  assert.throws(() => parseInitArgs(['--repo', '--force']), /--repo needs a value/);
  assert.throws(() => parseInitArgs(['--repo', 'nope']), /owner\/name/);
  assert.throws(() => parseInitArgs(['--bogus']), /unexpected argument "--bogus"/);
  assert.throws(() => parseInitArgs(['a', 'b']), /unexpected argument "b"/);
});

test('repoFromGitConfig: github.com origin only', () => {
  const cfg = (url, remote = 'origin') => `[core]\n\tbare = false\n[remote "${remote}"]\n\turl = ${url}\n\tfetch = +refs/heads/*:refs/remotes/origin/*\n`;
  assert.equal(repoFromGitConfig(cfg('https://github.com/acme/app.git')), 'acme/app');
  assert.equal(repoFromGitConfig(cfg('git@github.com:acme/app.git')), 'acme/app');
  assert.equal(repoFromGitConfig(cfg('ssh://git@github.com/acme/my.app')), 'acme/my.app');
  assert.equal(repoFromGitConfig(cfg('https://gitlab.com/acme/app.git')), null);
  assert.equal(repoFromGitConfig(cfg('https://github.com/acme/app.git', 'upstream')), null);
  assert.equal(repoFromGitConfig(), null);
});

test('render: fills known placeholders, refuses unknown ones', () => {
  assert.equal(render('{{A}}-{{A}}', { A: 'x' }), 'x-x');
  assert.throws(() => render('{{NOPE}}', {}), /unknown template placeholder \{\{NOPE\}\}/);
});

test('fresh repository: every file is created; re-run changes nothing', () => {
  const files = rendered();
  const first = planInit(files, {});
  assert.ok(first.every((p) => p.action === 'create'));
  const s = summarize(first);
  assert.equal(s.write.length, TEMPLATES.length);
  assert.equal(s.drift, true);
  const again = summarize(planInit(files, byPath(files)));
  assert.deepEqual(again.write, []);
  assert.equal(again.drift, false);
  assert.ok(again.lines.every((l) => l.startsWith('ok: ')));
});

test('modified file: kept and listed without --force, overwritten with it; .contrib-ai.yml always kept', () => {
  const files = rendered();
  const existing = { ...byPath(files), 'AGENT.md': 'mine', [CONFIG_PATH]: 'category: civic\n' };
  const plain = planInit(files, existing);
  assert.equal(plain.find((p) => p.path === 'AGENT.md').action, 'differs');
  assert.equal(plain.find((p) => p.path === CONFIG_PATH).action, 'kept');
  const s = summarize(plain);
  assert.deepEqual(s.write, []);
  assert.ok(s.lines.includes('differs (kept, use --force): AGENT.md'));
  assert.ok(s.lines.includes(`kept (project configuration): ${CONFIG_PATH}`));
  const forced = planInit(files, existing, { force: true });
  assert.equal(forced.find((p) => p.path === 'AGENT.md').action, 'overwrite');
  assert.equal(forced.find((p) => p.path === CONFIG_PATH).action, 'kept');
  assert.deepEqual(summarize(forced).write.map((f) => f.path), ['AGENT.md']);
});

test('--check: writes nothing; drift for missing or outdated files, not for the project configuration', () => {
  const files = rendered();
  const missing = summarize(planInit(files, {}), { check: true });
  assert.deepEqual(missing.write, []);
  assert.equal(missing.drift, true);
  assert.ok(missing.lines.every((l) => l.startsWith('missing: ')));
  const outdated = summarize(planInit(files, { ...byPath(files), 'AGENT.md': 'old' }, { force: true }), { check: true });
  assert.deepEqual(outdated.write, []);
  assert.equal(outdated.drift, true);
  assert.ok(outdated.lines.includes('outdated: AGENT.md'));
  assert.ok(summarize(planInit(files, { ...byPath(files), 'AGENT.md': 'old' }), { check: true }).lines.includes('outdated: AGENT.md'));
  const ownConfig = summarize(planInit(files, { ...byPath(files), [CONFIG_PATH]: 'category: civic\n' }), { check: true });
  assert.equal(ownConfig.drift, false);
});

test('generated .contrib-ai.yml is valid and matches DEFAULT_CONFIG', () => {
  const cfg = parseYaml(byPath(rendered())[CONFIG_PATH]);
  assert.deepEqual(validateConfig(cfg), []);
  assert.deepEqual(mergeConfig(cfg), DEFAULT_CONFIG);
});

test('generated workflows: valid YAML, explicit permissions, only pinned platform reusable workflows', () => {
  const files = rendered(SHA).filter((f) => f.path.startsWith('.github/workflows/'));
  assert.equal(files.length, 4);
  for (const f of files) {
    const wf = parseYaml(f.content);
    assert.ok('permissions' in wf, `${f.path}: permissions`);
    assert.equal(wf.concurrency?.group ?? 'contrib-ai-state', 'contrib-ai-state', f.path);
    const jobs = Object.values(wf.jobs);
    assert.ok(jobs.length > 0);
    for (const j of jobs) {
      assert.match(j.uses, new RegExp(`^${PLATFORM_REPO.replace('.', '\\.')}/\\.github/workflows/reusable-(commands|pr|pr-check|sweep)\\.yml@${SHA}$`), f.path);
      assert.deepEqual(Object.keys(j).filter((k) => !['uses', 'with'].includes(k)), [], `${f.path}: no steps in callers`);
      if (!j.uses.includes('reusable-pr.yml')) assert.equal(j.with.tools_ref, SHA, f.path);
    }
  }
  const pr = parseYaml(byPath(files)['.github/workflows/contrib-pr.yml']);
  assert.equal(pr.name, 'contrib-ai PR event');
  assert.deepEqual(pr.permissions, {});
  assert.deepEqual(parseYaml(byPath(files)['.github/workflows/contrib-pr-check.yml']).on.workflow_run.workflows, ['contrib-ai PR event']);
});

test('generated AGENT.md points the MCP setup to PLATFORM_REPO and the adopting repository', () => {
  const agent = byPath(rendered('v1.2.3', 'acme/app'))['AGENT.md'];
  assert.ok(agent.includes(`git clone https://github.com/${PLATFORM_REPO}`));
  assert.ok(agent.includes('checkout v1.2.3'));
  assert.ok(agent.includes('CONTRIB_REPOS=acme/app'));
  assert.ok(agent.includes('CONTRIB_REPOS = "acme/app"'));
  assert.ok(!/<owner>|<repo>|\{\{/.test(agent));
  assert.ok(!agent.includes('git clone https://github.com/acme/app'));
});

test('CLI help: exits 0 without environment variables and lists init', async () => {
  for (const a of ['help', '--help']) {
    const r = await run([a]);
    assert.equal(r.code, 0, r.stderr);
    assert.equal(r.stdout.trim(), USAGE);
    assert.match(r.stdout, /contrib init/);
  }
});

test('CLI init: fresh dir, re-run, --check, --force, repo from .git/config, refusals', async () => {
  const dir = freshDir('repo');
  fs.mkdirSync(path.join(dir, '.git'));
  fs.writeFileSync(path.join(dir, '.git/config'), '[remote "origin"]\n\turl = git@github.com:acme/app.git\n');
  const missing = await run(['init', dir, '--check']);
  assert.equal(missing.code, 1);
  assert.match(missing.stdout, /missing: AGENT\.md/);
  assert.equal(fs.existsSync(path.join(dir, 'AGENT.md')), false);

  const first = await run(['init', dir]);
  assert.equal(first.code, 0, first.stderr);
  assert.match(first.stdout, new RegExp(`acme/app -> ${PLATFORM_REPO.replace('.', '\\.')}@v${VERSION}`));
  assert.match(first.stdout, /Next steps:[\s\S]*contrib labels[\s\S]*contrib doctor/);
  for (const t of TEMPLATES) assert.ok(fs.existsSync(path.join(dir, t.dest)), t.dest);
  assert.match(fs.readFileSync(path.join(dir, 'AGENT.md'), 'utf8'), /CONTRIB_REPOS=acme\/app/);

  const clean = await run(['init', dir, '--check']);
  assert.equal(clean.code, 0, clean.stdout);

  fs.writeFileSync(path.join(dir, CONFIG_PATH), 'category: civic\n');
  fs.writeFileSync(path.join(dir, 'AGENT.md'), 'mine');
  const kept = await run(['init', dir]);
  assert.equal(kept.code, 0);
  assert.match(kept.stdout, /differs \(kept, use --force\): AGENT\.md/);
  assert.equal(fs.readFileSync(path.join(dir, 'AGENT.md'), 'utf8'), 'mine');
  assert.equal((await run(['init', dir, '--check'])).code, 1);

  const forced = await run(['init', dir, '--force', '--ref', SHA, '--repo', 'acme/other']);
  assert.equal(forced.code, 0, forced.stderr);
  assert.match(fs.readFileSync(path.join(dir, 'AGENT.md'), 'utf8'), /CONTRIB_REPOS=acme\/other/);
  assert.match(fs.readFileSync(path.join(dir, '.github/workflows/contrib-sweep.yml'), 'utf8'), new RegExp(`@${SHA}`));
  assert.equal(fs.readFileSync(path.join(dir, CONFIG_PATH), 'utf8'), 'category: civic\n');

  const env = await run(['init', freshDir('env'), '--check'], { GITHUB_REPOSITORY: 'acme/env' });
  assert.match(env.stdout, /acme\/env ->/);

  const branch = await run(['init', dir, '--ref', 'main']);
  assert.equal(branch.code, 2); assert.match(branch.stderr, /branch names are refused/);
  const noRepo = await run(['init', freshDir('norepo')]);
  assert.equal(noRepo.code, 2); assert.match(noRepo.stderr, /pass --repo owner\/name/);
  const unreadable = freshDir('unreadable');
  fs.mkdirSync(path.join(unreadable, 'AGENT.md'));
  const r = await run(['init', unreadable, '--repo', 'acme/app']);
  assert.equal(r.code, 2); assert.match(r.stderr, /EISDIR/);
});
