#!/usr/bin/env node
// Start the budget proxy on 127.0.0.1. Configuration (environment):
//   BUDGET_CAP_USD          hard cap in USD (required)
//   BUDGET_DIR              journal directory (default ./.budget); one proxy per directory (journal.lock)
//   BUDGET_PRICES           signed price table JSON file (required)
//   BUDGET_PRICES_PUBKEY    Ed25519 public key PEM file (required)
//   BUDGET_PRICES_MAX_AGE_DAYS  default 30
//   BUDGET_UPSTREAM_KEY_FILE    file holding the real provider key (or BUDGET_UPSTREAM_KEY)
//   BUDGET_UPSTREAM_URL     default https://api.anthropic.com
//   BUDGET_PORT             default 8787
//   BUDGET_CLIENT_TOKEN_FILE  file holding the local token agents must send; if unset, a new random token
//                           is written to <BUDGET_DIR>/client-token (mode 0600) at each start
// Options:
//   --accept-breach         reopen a ledger blocked by an actual cost above its reservation, after operator review.
//                           A flag, not an environment variable, so it cannot stay set by accident.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { openLedger } from '../lib/ledger.mjs';
import { loadPriceTable } from '../lib/prices.mjs';
import { createProxy } from '../lib/server.mjs';

const env = process.env;
const die = (m) => { console.error(`budget-proxy: ${m}`); process.exit(1); };
const args = process.argv.slice(2);
const unknown = args.filter((a) => a !== '--accept-breach');
if (unknown.length) die(`unknown option ${unknown[0]} (only --accept-breach is accepted)`);
const acceptBreach = args.includes('--accept-breach');
const capUsd = Number(env.BUDGET_CAP_USD);
if (!(capUsd > 0)) die('BUDGET_CAP_USD must be a positive number');
if (!env.BUDGET_PRICES || !env.BUDGET_PRICES_PUBKEY) die('BUDGET_PRICES and BUDGET_PRICES_PUBKEY are required');
const prices = loadPriceTable(fs.readFileSync(env.BUDGET_PRICES, 'utf8'), {
  publicKey: fs.readFileSync(env.BUDGET_PRICES_PUBKEY, 'utf8'),
  maxAgeDays: Number(env.BUDGET_PRICES_MAX_AGE_DAYS || 30),
});
if (!prices.ok) die(prices.reason);
const apiKey = env.BUDGET_UPSTREAM_KEY_FILE ? fs.readFileSync(env.BUDGET_UPSTREAM_KEY_FILE, 'utf8').trim() : env.BUDGET_UPSTREAM_KEY;
if (!apiKey) die('BUDGET_UPSTREAM_KEY_FILE or BUDGET_UPSTREAM_KEY is required');
delete env.BUDGET_UPSTREAM_KEY;

const dir = env.BUDGET_DIR || '.budget';
let ledger = openLedger({ dir, capUsd });
let s = ledger.status();
if (s.state === 'breached') {
  if (!acceptBreach) die(`ledger breached: an actual cost exceeded its reservation (spent ${s.spent_usd} USD, reserved ${s.reserved_usd} USD, cap ${s.cap_usd} USD). Review the journal and the price table, then rerun with --accept-breach`);
  // Reopen with the acknowledgement: the ledger writes one `ack` entry to the journal.
  ledger.close();
  ledger = openLedger({ dir, capUsd, acceptBreach: true });
  s = ledger.status();
  console.error(`budget-proxy: breach acknowledged by operator (spent ${s.spent_usd} USD, cap ${s.cap_usd} USD)`);
} else if (acceptBreach) {
  console.error('budget-proxy: --accept-breach ignored: ledger is not breached, nothing written');
}
if (s.state !== 'ok') die(`ledger ${s.state}: ${s.reason || 'operator review needed'}`);
let clientToken;
if (env.BUDGET_CLIENT_TOKEN_FILE) {
  clientToken = fs.readFileSync(env.BUDGET_CLIENT_TOKEN_FILE, 'utf8').trim();
  if (!clientToken) die('BUDGET_CLIENT_TOKEN_FILE is empty');
} else {
  clientToken = crypto.randomBytes(32).toString('base64url');
  const file = path.join(dir, 'client-token');
  // Remove first: writeFileSync's mode only applies to a new file, an old one could keep looser permissions.
  fs.rmSync(file, { force: true });
  fs.writeFileSync(file, clientToken + '\n', { mode: 0o600, flag: 'wx' });
}
const port = Number(env.BUDGET_PORT || 8787);
const server = createProxy({ ledger, table: prices.table, apiKey, clientToken, upstream: env.BUDGET_UPSTREAM_URL, log: (m) => console.error(`budget-proxy: ${m}`) });
// BUDGET_PORT=0 picks a free port: print the one actually bound.
server.listen(port, '127.0.0.1', () => console.error(`budget-proxy: http://127.0.0.1:${server.address().port}, cap ${s.cap_usd} USD, remaining ${s.remaining_usd} USD`));
// On SIGINT/SIGTERM, let running requests settle their reservations, then close the journal. A second signal kills.
const stop = () => server.close(() => { ledger.close(); process.exit(0); });
process.once('SIGINT', stop);
process.once('SIGTERM', stop);
