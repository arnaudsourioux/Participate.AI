// docs/ADOPTING.md must only document commands that `contrib help` lists.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { USAGE } from '../lib/init.mjs';

const guide = readFileSync(new URL('../../../docs/ADOPTING.md', import.meta.url), 'utf8');
const listed = new Set([...USAGE.matchAll(/^\s*contrib (\w+)/gm)].map((m) => m[1]));

test('every contrib command used in ADOPTING.md is listed by contrib help', () => {
  // `contrib <word>` in code: inline code spans and fenced blocks, after the alias is defined.
  const used = new Set([...guide.matchAll(/(?:^|[`\s])contrib ([a-z]+)\b/gm)].map((m) => m[1]));
  for (const cmd of ['init', 'labels', 'doctor', 'seed', 'registry', 'help']) assert.ok(used.has(cmd), `guide should mention contrib ${cmd}`);
  const unknown = [...used].filter((c) => !listed.has(c));
  assert.deepEqual(unknown, [], `not in contrib help: ${unknown.join(', ')}`);
});
