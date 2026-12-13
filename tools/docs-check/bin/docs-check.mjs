#!/usr/bin/env node
// Documentation checks (plan E2, section 13). No dependencies.
//   docs-check [--root <dir>]                      internal links + code/docs consistency; exit 1 on a failure
//   docs-check --mermaid-out <dir> [--root <dir>]  also write each ```mermaid block to <dir> as .mmd for mermaid-cli
//   docs-check --external [--root <dir>]           check external links (network); skip list in external-skip.txt
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runChecks, parseSkipList } from '../lib/repo.mjs';
import { checkExternal, formatErrors } from '../lib/check.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const opt = (name) => { const i = args.indexOf(name); return i < 0 ? null : args[i + 1]; };
const root = path.resolve(opt('--root') || path.join(here, '../../..'));

const io = {
  listMarkdown: () => execFileSync('git', ['ls-files', '-z', '--', '*.md'], { cwd: root, encoding: 'utf8' }).split('\0').filter(Boolean),
  read: (p) => fs.readFileSync(path.join(root, p), 'utf8'),
  exists: (p) => { try { return fs.statSync(path.join(root, p)).isDirectory() ? 'dir' : 'file'; } catch { return null; } },
};

const { errors, external, mermaid } = await runChecks(root, io);
const out = opt('--mermaid-out');
if (out) {
  fs.mkdirSync(out, { recursive: true });
  for (const b of mermaid) fs.writeFileSync(path.join(out, `${b.file.replace(/[/\\]/g, '__')}-L${b.line}.mmd`), b.code);
  console.log(`${mermaid.length} Mermaid block(s) written to ${out}`);
}
if (errors.length) {
  console.error(`${formatErrors(errors)}\n${errors.length} documentation error(s).`);
  process.exit(1);
}
console.log(`docs-check: ${io.listMarkdown().length} Markdown files, ${external.length} external links, ${mermaid.length} Mermaid blocks: OK`);

if (args.includes('--external')) {
  const skipFile = path.join(here, '../external-skip.txt');
  const skip = fs.existsSync(skipFile) ? parseSkipList(fs.readFileSync(skipFile, 'utf8')) : [];
  const failures = await checkExternal(external, { fetch, skip });
  if (failures.length) {
    for (const f of failures) console.error(`${f.status ? `HTTP ${f.status}` : f.error}: ${f.url} (${f.where.join(', ')})`);
    console.error(`${failures.length} external link(s) failed.`);
    process.exit(1);
  }
  console.log('external links: OK');
}
