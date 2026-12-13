import test from 'node:test';
import assert from 'node:assert/strict';
import { scan, stripInlineCode, slug, anchors, links, mermaidBlocks } from '../lib/markdown.mjs';

test('scan tags fenced lines with their info string and closes on a matching fence', () => {
  const s = scan('a\n```js\nx\n~~~\n```\nb\n~~~~\n```\n~~~~~\nc');
  assert.deepEqual(s.map((l) => l.fence), [null, '', 'js', 'js', '', null, '', '', '', null]);
  assert.equal(scan('```\nx').at(-1).fence, '');
  assert.equal(scan('```\nx\n``` not a close').at(-1).fence, '');
});

test('stripInlineCode blanks code spans and keeps the length', () => {
  assert.equal(stripInlineCode('a `[x](y)` b'), 'a ' + ' '.repeat(8) + ' b');
  assert.equal(stripInlineCode('``a ` b``'), ' '.repeat(9));
});

test('slug follows GitHub heading anchors', () => {
  assert.equal(slug('Configuration (`.contrib-ai.yml`)'), 'configuration-contrib-aiyml');
  assert.equal(slug('Budget proxy (E3a, in progress, not audited)'), 'budget-proxy-e3a-in-progress-not-audited');
  assert.equal(slug('See [the plan](x.md) <b>now</b>'), 'see-the-plan-now');
  assert.equal(slug('a <<b>i>x'), 'a-x');
  assert.equal(slug('Use `--out <dir>`'), 'use---out-dir');
  assert.equal(slug('Écrire_vite - ok'), 'écrire_vite---ok');
});

test('anchors: headings with duplicate suffixes and explicit ids, not headings in code', () => {
  const a = anchors('# Title\n## Notes\n## Notes ##\n```\n# not a heading\n```\n<a id="Custom"></a> <a name="other">');
  assert.deepEqual([...a].sort(), ['custom', 'notes', 'notes-1', 'other', 'title']);
});

test('links: inline, images, titles, angle targets, reference definitions, href, bare URLs; nothing in code', () => {
  const md = [
    'See [a](a.md#x) and ![img](img/p.png "t") and [b](<b c.md>).',
    '[ref]: ./ref.md#top',
    '<a href="h.md">h</a> and `[no](code.md)` and https://example.com/x. and [w](https://w.org)',
    '```',
    '[no](fenced.md)',
    '```',
  ].join('\n');
  assert.deepEqual(links(md), [
    { line: 1, target: 'a.md#x' }, { line: 1, target: 'img/p.png' }, { line: 1, target: 'b c.md' },
    { line: 2, target: './ref.md#top' },
    { line: 3, target: 'https://w.org' }, { line: 3, target: 'h.md' }, { line: 3, target: 'https://example.com/x' },
  ]);
});

test('mermaidBlocks returns each block with its fence line, including an unclosed one', () => {
  const md = 'x\n```mermaid\nflowchart LR\n  A --> B\n```\n```js\nno\n```\n```mermaid\ngraph TD';
  assert.deepEqual(mermaidBlocks(md), [
    { line: 2, code: 'flowchart LR\n  A --> B\n' },
    { line: 9, code: 'graph TD\n' },
  ]);
  assert.deepEqual(mermaidBlocks('```mermaid\n```'), []);
});

test('links and anchors stay linear on long pathological lines', () => {
  const t = Date.now();
  for (const s of ['](<', '](a', '](a "']) links(s.repeat(20000));
  anchors('<a '.repeat(20000));
  assert.ok(Date.now() - t < 1000, `took ${Date.now() - t} ms`);
});
