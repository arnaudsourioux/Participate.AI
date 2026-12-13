import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { fakeGitHub } from './fake-github.mjs';
import { client } from '../lib/github.mjs';
import { parseSeedTask, seedTasks } from '../lib/seed.mjs';
import { taskPaths } from '../lib/core.mjs';

const dir = new URL('../../../docs/seed-tasks/', import.meta.url);
const quiet = () => {};

test('every seed file in docs/seed-tasks parses and declares allowed paths', async () => {
  const files = (await readdir(dir)).filter((f) => f.endsWith('.md') && f.toLowerCase() !== 'readme.md');
  assert.ok(files.length >= 3);
  for (const f of files) {
    const t = parseSeedTask(await readFile(new URL(f, dir), 'utf8'));
    assert.ok(t.title.length > 5, f);
    assert.ok(taskPaths(t.body)?.length, `${f}: Allowed paths`);
  }
});

test('seed creates labels and issues once, skips existing titles', async () => {
  const fake = fakeGitHub({ repo: 'org/proj' });
  const gh = client({ token: 'x', fetchImpl: fake.fetch });
  fake.addIssue(1, { title: 'Already there', state: 'closed' });
  const tasks = [{ title: 'Already there', body: 'x' }, { title: 'New task', body: '### Spec\nx' }];
  assert.deepEqual((await seedTasks(gh, 'org/proj', tasks, { log: quiet })).map((t) => t.title), ['New task']);
  assert.equal(fake.db.labels.length, 3);
  assert.equal(fake.db.issues.get(2).labels[0].name, 'task');
  assert.equal((await seedTasks(gh, 'org/proj', tasks, { log: quiet })).length, 0, 'idempotent');
});

test('parseSeedTask rejects files without title or spec', () => {
  assert.throws(() => parseSeedTask('no title'));
  assert.throws(() => parseSeedTask('# T\n### Context\nx'));
});
