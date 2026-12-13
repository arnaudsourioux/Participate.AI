import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openLedger, toMicros } from '../lib/ledger.mjs';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ledger-'));
after(() => fs.rmSync(root, { recursive: true, force: true }));
const tmp = () => fs.mkdtempSync(path.join(root, 'l-'));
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
  const l2 = openLedger({ dir, capUsd: 1 });
  assert.equal(l2.reserve('b', 0.1).ok, false, 'still blocked after restart');
  l2.close();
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

test('invalid amounts are refused without touching the ledger', () => {
  const dir = tmp();
  const l = openLedger({ dir, capUsd: 1 });
  for (const bad of [-0.1, NaN, Infinity, '0.1', undefined]) assert.equal(l.reserve(`r${String(bad)}`, bad).ok, false, String(bad));
  assert.equal(l.reserve('', 0.1).ok, false, 'empty id');
  assert.equal(l.reserve(7, 0.1).ok, false, 'non-string id');
  assert.equal(l.reserve('a', 0.1).ok, true);
  assert.match(l.settle('a', -1).reason, /invalid amount/);
  assert.equal(l.status().reserved_usd, 0.1, 'still open after a refused settle');
  assert.equal(l.settle('a', 0).ok, true);
  assert.equal(fs.readFileSync(journal(dir), 'utf8').trim().split('\n').length, 3, 'cap, reserve, settle: refusals write nothing');
});

test('settle fails closed when the journal cannot be written, and the reservation stays counted', () => {
  const l = openLedger({ dir: tmp(), capUsd: 1 });
  l.reserve('a', 0.3);
  l.close();
  assert.equal(l.settle('a', 0.1).ok, false);
  assert.equal(l.status().state, 'failed');
  assert.equal(l.status().reserved_usd, 0.3);
  assert.equal(l.settle('a', 0.1).ok, false, 'failed ledger refuses settlement too');
  l.close(); // closing twice is harmless
});

test('fails closed when the journal directory cannot be created; ack without a breach is invalid', () => {
  const file = path.join(tmp(), 'not-a-dir');
  fs.writeFileSync(file, '');
  const l = openLedger({ dir: file, capUsd: 1 });
  assert.equal(l.status().state, 'failed');
  assert.match(l.status().reason, /journal unreadable/);
  assert.equal(l.reserve('a', 0.1).ok, false);
  const dir = tmp();
  fs.writeFileSync(journal(dir), '{"t":"cap","cap":1000000}\n{"t":"ack"}\n');
  assert.match(openLedger({ dir, capUsd: 1 }).status().reason, /invalid journal line 2/);
  // reasons are reported only for a failed ledger
  assert.equal(openLedger({ dir: tmp(), capUsd: 1 }).status().reason, undefined);
});

test('a duplicate reservation id in the journal is refused on replay', () => {
  const dir = tmp();
  fs.writeFileSync(journal(dir), '{"t":"cap","cap":1000000}\n{"t":"reserve","id":"a","amt":1}\n{"t":"settle","id":"a","amt":1}\n{"t":"reserve","id":"a","amt":1}\n');
  assert.match(openLedger({ dir, capUsd: 1 }).status().reason, /invalid journal line 4/);
});

test('an empty journal file is initialised like a new one', () => {
  const dir = tmp();
  fs.writeFileSync(journal(dir), '');
  const l = openLedger({ dir, capUsd: 1 });
  assert.equal(l.status().state, 'ok');
  assert.equal(fs.readFileSync(journal(dir), 'utf8'), '{"t":"cap","cap":1000000}\n');
});

const lockFile = (dir) => path.join(dir, 'journal.lock');

test('lock: a second open on the same directory fails closed until the first is closed', () => {
  const dir = tmp();
  const l = openLedger({ dir, capUsd: 1 });
  assert.equal(JSON.parse(fs.readFileSync(lockFile(dir), 'utf8')).pid, process.pid);
  assert.equal(l.reserve('a', 0.6).ok, true);
  const l2 = openLedger({ dir, capUsd: 1 });
  assert.equal(l2.status().state, 'failed');
  assert.match(l2.status().reason, new RegExp(`journal locked by .*journal\\.lock \\(pid ${process.pid}\\)`));
  assert.equal(l2.reserve('b', 0.6).ok, false, 'the second ledger cannot spend the same cap again');
  l2.close(); // a refused ledger must not release the lock it does not hold
  assert.ok(fs.existsSync(lockFile(dir)));
  assert.equal(openLedger({ dir, capUsd: 1 }).status().state, 'failed', 'still locked');
  l.close();
  assert.ok(!fs.existsSync(lockFile(dir)), 'close removes the lock');
  const l3 = openLedger({ dir, capUsd: 1 });
  assert.equal(l3.status().state, 'ok');
  assert.equal(l3.status().spent_usd, 0.6, 'open reservation counted as spent after reopen');
  l3.close();
});

test('lock: a leftover lock file blocks with a clear reason, also when unreadable', () => {
  const dir = tmp();
  fs.writeFileSync(lockFile(dir), '{"pid":4242,"started":"2026-01-01T00:00:00Z"}\n');
  assert.match(openLedger({ dir, capUsd: 1 }).status().reason, /journal locked by .*journal\.lock \(pid 4242\).*no proxy runs/);
  assert.ok(!fs.existsSync(journal(dir)), 'the journal is not touched while locked');
  fs.writeFileSync(lockFile(dir), 'garbage');
  assert.match(openLedger({ dir, capUsd: 1 }).status().reason, /pid unknown/);
  fs.unlinkSync(lockFile(dir)); // operator clears the stale lock
  const l = openLedger({ dir, capUsd: 1 });
  assert.equal(l.status().state, 'ok');
  fs.unlinkSync(lockFile(dir)); // removed under a running ledger: close still succeeds
  const other = openLedger({ dir, capUsd: 1 }); // and another ledger takes the directory
  assert.equal(other.status().state, 'ok');
  l.close();
  assert.ok(fs.existsSync(lockFile(dir)), 'close never removes a lock it no longer owns');
  other.close();
  assert.ok(!fs.existsSync(lockFile(dir)));
});

// Covers the non-EEXIST branch of lock(). Without it the branch is only reported by
// some test processes, so merged coverage changed between runs (flaky threshold).
test('lock: a lock file that cannot be created fails closed and leaves no journal', (t) => {
  const dir = tmp();
  const real = fs.writeFileSync;
  t.mock.method(fs, 'writeFileSync', (file, ...rest) => {
    if (String(file).endsWith('journal.lock')) throw Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' });
    return real.call(fs, file, ...rest);
  });
  const l = openLedger({ dir, capUsd: 1 });
  assert.equal(l.status().state, 'failed');
  assert.match(l.status().reason, /journal unreadable: EACCES/);
  assert.equal(l.reserve('a', 0.1).ok, false);
  assert.ok(!fs.existsSync(journal(dir)) && !fs.existsSync(lockFile(dir)));
  l.close();
});

test('property: concurrent ledgers on one directory never exceed the cap together', () => {
  let seed = 7;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
  for (let run = 0; run < 200; run++) {
    const dir = tmp();
    const capUsd = 1;
    const ledgers = [openLedger({ dir, capUsd }), openLedger({ dir, capUsd })];
    let granted = 0;
    for (let step = 0; step < 30; step++) {
      const i = rnd() < 0.5 ? 0 : 1;
      if (rnd() < 0.1) { ledgers[i].close(); ledgers[i] = openLedger({ dir, capUsd }); }
      const amt = Math.round(rnd() * 0.4 * 1e6) / 1e6;
      if (ledgers[i].reserve(`r${run}-${step}`, amt).ok) granted += toMicros(amt);
      assert.ok(granted <= toMicros(capUsd), `run ${run} step ${step}: ${granted}`);
    }
    for (const l of ledgers) l.close();
    fs.rmSync(dir, { recursive: true });
  }
});
