#!/usr/bin/env node
// Coverage ratchet: coverage of each package must stay equal or increase.
//   node tools/coverage/check.mjs            run tests with coverage, compare with baseline.json
//   node tools/coverage/check.mjs --update   same, then write the new figures (refused if lower)
// Measures lines, branches and functions of the package's own files (tests excluded),
// with Node's built-in coverage (lcov reporter). No dependencies.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../..');
const BASELINE = path.join(here, 'baseline.json');
const PACKAGES = ['tools/contrib', 'tools/budget-proxy', 'tools/docs-check', 'tools/ci-gate'];
const METRICS = ['lines', 'branches', 'functions'];

/** Package source files (.mjs outside test/ and node_modules/), relative to the package. */
export function sourceFiles(dir, rel = '') {
  return fs.readdirSync(path.join(dir, rel), { withFileTypes: true }).flatMap((e) => {
    const r = path.join(rel, e.name);
    if (e.isDirectory()) return e.name === 'test' || e.name === 'node_modules' ? [] : sourceFiles(dir, r);
    return e.name.endsWith('.mjs') ? [r] : [];
  });
}

/**
 * Parse an lcov file into percentages, ignoring test files. Files in `unloaded`
 * (source files no test imported) count as fully uncovered: `unloaded` maps
 * relative path -> number of code lines.
 */
export function parseLcov(text, pkgDir, unloaded = {}) {
  const t = { lines: [0, 0], branches: [0, 0], functions: [0, 0] };
  let skip = false;
  for (const line of text.split('\n')) {
    if (line.startsWith('SF:')) {
      const rel = path.relative(pkgDir, path.resolve(pkgDir, line.slice(3)));
      skip = rel.startsWith('..') || rel.split(path.sep)[0] === 'test' || rel.split(path.sep).includes('node_modules');
    } else if (!skip) {
      const [k, v] = line.split(':');
      const n = Number(v);
      if (k === 'LF') t.lines[0] += n; else if (k === 'LH') t.lines[1] += n;
      else if (k === 'BRF') t.branches[0] += n; else if (k === 'BRH') t.branches[1] += n;
      else if (k === 'FNF') t.functions[0] += n; else if (k === 'FNH') t.functions[1] += n;
    }
  }
  for (const n of Object.values(unloaded)) t.lines[0] += n;
  return Object.fromEntries(METRICS.map((m) => [m, t[m][0] ? Math.floor((t[m][1] / t[m][0]) * 10000) / 100 : 100]));
}

// Same figures locally and in CI: drop variables that code under test reads.
const cleanEnv = () => Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(GITHUB_|CONTRIB_|BUDGET_|RUNNER_|ACTIONS_|CI$)/.test(k)));

function measure(pkg) {
  const dir = path.join(root, pkg);
  const out = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'cov-')), 'lcov.info');
  const tests = fs.readdirSync(path.join(dir, 'test')).filter((f) => f.endsWith('.test.mjs')).map((f) => `test/${f}`);
  execFileSync(process.execPath, ['--test', '--experimental-test-coverage', '--test-reporter=lcov', `--test-reporter-destination=${out}`, '--test-reporter=dot', '--test-reporter-destination=stderr', ...tests], { cwd: dir, env: cleanEnv(), stdio: ['ignore', 'ignore', 'inherit'] });
  const text = fs.readFileSync(out, 'utf8');
  const seen = new Set(text.split('\n').filter((l) => l.startsWith('SF:')).map((l) => path.relative(dir, path.resolve(dir, l.slice(3)))));
  const unloaded = {};
  for (const f of sourceFiles(dir)) {
    if (!seen.has(f)) unloaded[f] = fs.readFileSync(path.join(dir, f), 'utf8').split('\n').filter((l) => l.trim() && !l.trim().startsWith('//')).length;
  }
  if (Object.keys(unloaded).length) console.log(`${pkg}: not loaded by any test: ${Object.keys(unloaded).join(', ')}`);
  return parseLcov(text, dir, unloaded);
}

/** Return the list of drops (empty when coverage is equal or higher). */
export function compare(baseline, current) {
  const drops = [];
  for (const [pkg, base] of Object.entries(baseline)) {
    const cur = current[pkg];
    if (!cur) { drops.push(`${pkg}: not measured`); continue; }
    for (const m of METRICS) if (cur[m] < base[m]) drops.push(`${pkg} ${m}: ${cur[m]}% < ${base[m]}%`);
  }
  return drops;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const update = process.argv.includes('--update');
  const baseline = fs.existsSync(BASELINE) ? JSON.parse(fs.readFileSync(BASELINE, 'utf8')) : {};
  const current = Object.fromEntries(PACKAGES.map((p) => [p, measure(p)]));
  for (const [p, c] of Object.entries(current)) {
    console.log(`${p}: ${METRICS.map((m) => `${m} ${c[m]}% (baseline ${baseline[p]?.[m] ?? '-'}%)`).join(', ')}`);
  }
  const drops = compare(baseline, current);
  if (drops.length) {
    console.error(`Coverage decreased:\n- ${drops.join('\n- ')}\nAdd tests; coverage must stay equal or increase.`);
    process.exit(1);
  }
  if (update) {
    fs.writeFileSync(BASELINE, JSON.stringify(current, null, 2) + '\n');
    console.log('baseline.json updated');
  } else if (compare(current, baseline).length) {
    console.log('Coverage increased: run `node tools/coverage/check.mjs --update` and commit baseline.json to lock it in.');
  }
}
