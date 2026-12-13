import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openLedger, toMicros } from '../lib/ledger.mjs';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ledger-'));
const journal = (dir) => path.join(dir, 'journal.jsonl');

test('toMicros rounds up and rejects bad amounts', () => {
  assert.equal(toMicros(0.1), 100000);
  assert.equal(toMicros(0.0000001), 1);
  assert.throws(() => toMicros(-1));
  assert.throws(() => toMicros(NaN));
});

test('reserve and settle', () => {
  const l = openLedger({ dir: tmp(), capUsd: 1 });
  assert.equal(l.reserve('a', 0.5).ok, true);
  assert.equal(l.status().reserved_usd, 0.5);
  assert.equal(l.settle('a', 0.2).ok, true);
  assert.deepEqual([l.status().spent_usd, l.status().reserved_usd, l.status().remaining_usd], [0.2, 0, 0.8]);
  assert.equal(l.settle('a', 0.1).ok, false, 'double settle');
  assert.equal(l.reserve('a', 0.1).ok, false, 'reused id');
});

test('refuses at the cap, counting open reservations', () => {
  const l = openLedger({ dir: tmp(), capUsd: 1 });
  assert.equal(l.reserve('a', 0.6).ok, true);
  const r = l.reserve('b', 0.5);
  assert.equal(r.ok, false);
  assert.match(r.reason, /budget exhausted/);
  assert.equal(l.reserve('c', 0.4).ok, true);
  assert.equal(l.reserve('d', 0.000001).ok, false);
});

test('reservation is on disk before reserve returns', () => {
  const dir = tmp();
  const l = openLedger({ dir, capUsd: 1 });
  l.reserve('a', 0.3);
  assert.match(fs.readFileSync(journal(dir), 'utf8'), /"t":"reserve","id":"a"/);
});

test('restart: unsettled reservation counts as spent', () => {
  const dir = tmp();
  const l = openLedger({ dir, capUsd: 1 });
  l.reserve('a', 0.7); l.reserve('b', 0.2); l.settle('b', 0.1); l.close();
  const l2 = openLedger({ dir, capUsd: 1 });
  assert.equal(l2.status().spent_usd, 0.8);
  assert.equal(l2.status().reserved_usd, 0);
  assert.equal(l2.settle('a', 0.1).ok, false, 'lost reservation cannot be settled later');
  assert.equal(l2.reserve('c', 0.3).ok, false);
  assert.equal(l2.reserve('c', 0.2).ok, true);
});

test('fails closed on corrupt journal, partial line, cap change', () => {
  for (const content of ['{"t":"cap","cap":1000000}\nnot json\n', '{"t":"cap","cap":1000000}\n{"t":"reserve"', '{"t":"reserve","id":"a","amt":1}\n', '{"t":"cap","cap":1000000}\n{"t":"settle","id":"zz","amt":1}\n']) {
    const dir = tmp();
    fs.writeFileSync(journal(dir), content);
    const l = openLedger({ dir, capUsd: 1 });
    assert.equal(l.status().state, 'failed', content);
    assert.equal(l.reserve('x', 0.01).ok, false);
  }
  const dir = tmp();
  openLedger({ dir, capUsd: 1 }).close();
  const l = openLedger({ dir, capUsd: 2 });
  assert.match(l.reserve('x', 0.01).reason, /cap changed/);
});

test('fails closed when the journal cannot be written', () => {
  const dir = tmp();
  const l = openLedger({ dir, capUsd: 1 });
  l.close(); // writes now hit a closed descriptor
  assert.equal(l.reserve('a', 0.1).ok, false);
  assert.equal(l.status().state, 'failed');
});

test('actual cost above the reservation blocks the ledger until acknowledged', () => {
  const dir = tmp();
  const l = openLedger({ dir, capUsd: 1 });
  l.reserve('a', 0.1);
  assert.equal(l.settle('a', 0.2).breached, true);
  assert.equal(l.reserve('b', 0.1).ok, false);
  l.close();
  assert.equal(openLedger({ dir, capUsd: 1 }).reserve('b', 0.1).ok, false, 'still blocked after restart');
  const l3 = openLedger({ dir, capUsd: 1, acceptBreach: true });
  assert.equal(l3.reserve('b', 0.1).ok, true);
});

// Invariant "spend <= cap": random interleavings of reserve/settle with random
// crashes (restart without settling). Actual cost never exceeds the reservation,
// as the proxy enforces max_tokens.
test('property: spend never exceeds the cap under random interleavings and restarts', () => {
  let seed = 42;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
  for (let run = 0; run < 1000; run++) {
    const dir = tmp();
    const capUsd = Math.round(rnd() * 5e6) / 1e6 + 0.000001;
    let l = openLedger({ dir, capUsd });
    let open = [];
    let n = 0;
    for (let step = 0; step < 40; step++) {
      const x = rnd();
      if (x < 0.5) {
        const id = `r${n++}`;
        const amt = Math.round(rnd() * capUsd * 0.6 * 1e6) / 1e6;
        if (l.reserve(id, amt).ok) open.push([id, amt]);
      } else if (x < 0.9 && open.length) {
        const [id, amt] = open.splice(Math.floor(rnd() * open.length), 1)[0];
        assert.equal(l.settle(id, Math.floor(rnd() * amt * 1e6) / 1e6).ok, true);
      } else if (x >= 0.95) {
        l.close(); l = openLedger({ dir, capUsd }); open = [];
      }
      const s = l.status();
      assert.ok(toMicros(s.spent_usd) + toMicros(s.reserved_usd) <= toMicros(capUsd), `run ${run} step ${step}`);
      assert.equal(s.state, 'ok');
    }
    l.close();
    const final = openLedger({ dir, capUsd }).status();
    assert.ok(final.spent_usd <= capUsd, `run ${run}: ${final.spent_usd} > ${capUsd}`);
    fs.rmSync(dir, { recursive: true });
  }
});
