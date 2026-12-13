import test from 'node:test';
import assert from 'node:assert/strict';
import { gitCommands, safeRepoName } from '../lib/fork.mjs';

const ok = { forkUrl: 'https://github.com/alice/proj.git', upstreamUrl: 'https://github.com/org/proj.git', branch: 'task-7', dir: 'proj' };

test('gitCommands separates options from the URL and directory', () => {
  const g = gitCommands(ok);
  assert.equal(g.new_clone[0], 'git clone --branch task-7 -- https://github.com/alice/proj.git proj');
  assert.equal(g.push, 'git push https://github.com/alice/proj.git task-7');
});

test('gitCommands refuses values that could change the shell line', () => {
  const bad = [
    { forkUrl: 'https://github.com/alice/proj.git; rm -rf ~' }, { forkUrl: '--upload-pack=x' }, { forkUrl: 'http://github.com/alice/proj.git' },
    { upstreamUrl: 'https://github.com/org/$(id).git' }, { upstreamUrl: undefined },
    { branch: 'task-1 && x' }, { branch: '-f' },
    { dir: '-ux' }, { dir: '..' }, { dir: 'a b' }, { dir: '../x' }, { dir: 7 },
  ];
  for (const b of bad) assert.throws(() => gitCommands({ ...ok, ...b }), /Refusing to build git commands/, JSON.stringify(b));
});

test('safeRepoName accepts owner/name only', () => {
  assert.equal(safeRepoName('alice/my-proj.v2'), true);
  for (const n of ['alice/-x', '-a/x', 'a/b/c', 'a/b c', 'a', null]) assert.equal(safeRepoName(n), false, String(n));
});
