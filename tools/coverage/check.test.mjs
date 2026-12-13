import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseLcov, compare, sourceFiles } from './check.mjs';

test('parseLcov sums package files and ignores tests', () => {
  const lcov = ['SF:/p/lib/a.mjs', 'FNF:4', 'FNH:3', 'BRF:10', 'BRH:5', 'LF:100', 'LH:90', 'end_of_record',
    'SF:/p/test/a.test.mjs', 'LF:100', 'LH:0', 'end_of_record',
    'SF:/p/bin/b.mjs', 'LF:100', 'LH:100', 'BRF:0', 'BRH:0', 'FNF:0', 'FNH:0', 'end_of_record',
    'SF:/other/x.mjs', 'LF:5', 'LH:0', 'end_of_record'].join('\n');
  assert.deepEqual(parseLcov(lcov, '/p'), { lines: 95, branches: 50, functions: 75 });
  assert.deepEqual(parseLcov('', '/p'), { lines: 100, branches: 100, functions: 100 });
  assert.equal(parseLcov(lcov, '/p', { 'bin/c.mjs': 100 }).lines, 63.33);
});

test('compare reports drops only', () => {
  const base = { a: { lines: 90, branches: 80, functions: 70 } };
  assert.deepEqual(compare(base, { a: { lines: 90, branches: 81, functions: 70 } }), []);
  assert.deepEqual(compare(base, { a: { lines: 89.99, branches: 80, functions: 70 } }), ['a lines: 89.99% < 90%']);
  assert.deepEqual(compare(base, {}), ['a: not measured']);
});

test('sourceFiles lists package code, not tests or dependencies', () => {
  const files = sourceFiles(new URL('../budget-proxy', import.meta.url).pathname).sort();
  assert.deepEqual(files, ['bin/budget-proxy.mjs', 'bin/sign-prices.mjs', 'lib/ledger.mjs', 'lib/prices.mjs', 'lib/server.mjs']);
  assert.ok(sourceFiles(new URL('../contrib', import.meta.url).pathname).every((f) => !f.startsWith('node_modules') && !f.startsWith('test')));
});
