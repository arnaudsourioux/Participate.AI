// Budget ledger: the golden rule "spend never exceeds the cap".
// Every request reserves its worst-case cost before it is sent; the reservation
// is fsynced to an append-only journal first. Settlement replaces it with the
// actual cost. Anything unexpected fails closed: no new reservation is granted.
import fs from 'node:fs';
import path from 'node:path';

const JOURNAL = 'journal.jsonl';
const LOCK = 'journal.lock';

// Lock files held by this process (path -> content written), removed on normal exit. One listener for all ledgers.
const held = new Map();
// Remove a lock only if it still holds our content: an operator may have deleted it and another proxy taken it.
function unlock(file, mine) {
  try { if (fs.readFileSync(file, 'utf8') === mine) fs.unlinkSync(file); } catch {}
  held.delete(file);
}
process.on('exit', () => { for (const [f, mine] of held) unlock(f, mine); });

/** USD -> integer micro-dollars, rounded up (a reservation is never under-counted). */
export function toMicros(usd) {
  if (typeof usd !== 'number' || !Number.isFinite(usd) || usd < 0) throw new Error(`invalid amount: ${usd}`);
  return Math.ceil(Math.round(usd * 1e9) / 1000);
}
export const toUsd = (micros) => micros / 1e6;

/**
 * Open (or create) the ledger in `dir`.
 * The cap is written in the first journal line; opening with another cap fails closed.
 * `acceptBreach: true` records that an operator reviewed a breach and lets the ledger work again.
 * One process per directory: `journal.lock` (created with `wx`) holds the owner's pid and start time.
 * If it exists, the ledger fails closed; a stale lock is never removed automatically.
 */
export function openLedger({ dir, capUsd, acceptBreach = false }) {
  const cap = toMicros(capUsd);
  const file = path.join(dir, JOURNAL);
  const lockFile = path.join(dir, LOCK);
  let lockContent = null;
  const open = new Map(); // id -> reserved micros
  const seen = new Set();
  let spent = 0;
  let reserved = 0;
  let state = 'ok';
  let reason = '';
  let fd = null;

  const fail = (why) => { if (state !== 'failed') { state = 'failed'; reason = why; } };

  function append(entry) {
    const line = JSON.stringify(entry) + '\n';
    try {
      fs.writeSync(fd, line);
      fs.fsyncSync(fd);
    } catch (e) {
      fail(`journal write failed: ${e.message}`);
      throw e;
    }
  }

  try {
    fs.mkdirSync(dir, { recursive: true });
    lock();
    const exists = fs.existsSync(file);
    const text = exists ? fs.readFileSync(file, 'utf8') : '';
    fd = fs.openSync(file, 'a');
    if (!exists || text === '') {
      append({ t: 'cap', cap });
    } else {
      replay(text);
    }
  } catch (e) {
    fail(e.locked ? e.message : `journal unreadable: ${e.message}`);
  }

  function lock() {
    const content = JSON.stringify({ pid: process.pid, started: new Date().toISOString(), nonce: Math.random().toString(36).slice(2) }) + '\n';
    try {
      fs.writeFileSync(lockFile, content, { flag: 'wx' });
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
      let owner = 'unknown';
      try { owner = String(JSON.parse(fs.readFileSync(lockFile, 'utf8')).pid); } catch {}
      const err = new Error(`journal locked by ${lockFile} (pid ${owner}); another proxy may use this directory. Delete the file only after checking that no proxy runs`);
      err.locked = true;
      throw err;
    }
    lockContent = content;
    held.set(lockFile, content);
  }

  function replay(text) {
    if (!text.endsWith('\n')) return fail('journal ends with a partial line');
    const lines = text.slice(0, -1).split('\n');
    lines.forEach((line, i) => {
      if (state === 'failed') return;
      let e;
      try { e = JSON.parse(line); } catch { return fail(`corrupt journal line ${i + 1}`); }
      const amt = e.amt;
      const validAmt = Number.isSafeInteger(amt) && amt >= 0;
      if (i === 0) {
        if (e.t !== 'cap' || !Number.isSafeInteger(e.cap)) return fail('journal has no cap header');
        if (e.cap !== cap) return fail(`cap changed (journal ${toUsd(e.cap)} USD, requested ${toUsd(cap)} USD)`);
        return;
      }
      if (e.t === 'reserve' && validAmt && typeof e.id === 'string' && !seen.has(e.id)) {
        seen.add(e.id); open.set(e.id, amt); reserved += amt;
      } else if (e.t === 'settle' && validAmt && open.has(e.id)) {
        const r = open.get(e.id);
        open.delete(e.id); reserved -= r; spent += amt;
        if (amt > r) state = 'breached';
      } else if (e.t === 'ack' && state === 'breached') {
        state = 'ok';
      } else {
        fail(`invalid journal line ${i + 1}`);
      }
    });
    if (state === 'failed') return;
    // Reservations left open by a crash count as fully spent.
    for (const [id, r] of [...open]) {
      append({ t: 'settle', id, amt: r, lost: true });
      open.delete(id); reserved -= r; spent += r;
    }
    if (state === 'breached' && acceptBreach) { append({ t: 'ack' }); state = 'ok'; }
  }

  return {
    /** Reserve the worst-case cost of a request before sending it. */
    reserve(id, maxCostUsd) {
      if (state !== 'ok') return { ok: false, reason: state === 'breached' ? 'actual cost exceeded a reservation; operator review needed' : reason };
      if (typeof id !== 'string' || id === '' || seen.has(id)) return { ok: false, reason: 'invalid or duplicate reservation id' };
      let amt;
      try { amt = toMicros(maxCostUsd); } catch (e) { return { ok: false, reason: e.message }; }
      if (spent + reserved + amt > cap) return { ok: false, reason: `budget exhausted: ${toUsd(cap - spent - reserved)} USD left, ${toUsd(amt)} USD needed` };
      try { append({ t: 'reserve', id, amt }); } catch { return { ok: false, reason }; }
      seen.add(id); open.set(id, amt); reserved += amt;
      return { ok: true };
    },
    /** Replace a reservation by the actual cost. */
    settle(id, actualCostUsd) {
      if (!open.has(id)) return { ok: false, reason: 'unknown or already settled reservation' };
      if (state === 'failed') return { ok: false, reason };
      let amt;
      try { amt = toMicros(actualCostUsd); } catch (e) { return { ok: false, reason: e.message }; }
      const r = open.get(id);
      try { append({ t: 'settle', id, amt }); } catch { return { ok: false, reason }; }
      open.delete(id); reserved -= r; spent += amt;
      if (amt > r) state = 'breached';
      return { ok: true, breached: amt > r };
    },
    status() {
      return {
        cap_usd: toUsd(cap), spent_usd: toUsd(spent), reserved_usd: toUsd(reserved),
        remaining_usd: toUsd(Math.max(0, cap - spent - reserved)), state, reason: state === 'failed' ? reason : undefined,
      };
    },
    /** Close the journal and release the lock (only if this ledger holds it). */
    close() {
      if (fd !== null) { try { fs.closeSync(fd); } catch {} fd = null; }
      if (lockContent !== null) { unlock(lockFile, lockContent); lockContent = null; }
    },
  };
}
