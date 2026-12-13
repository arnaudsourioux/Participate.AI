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
import fs from 'node:fs';
import { openLedger } from '../lib/ledger.mjs';
import { loadPriceTable } from '../lib/prices.mjs';
import { createProxy } from '../lib/server.mjs';

const env = process.env;
const die = (m) => { console.error(`budget-proxy: ${m}`); process.exit(1); };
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

const ledger = openLedger({ dir: env.BUDGET_DIR || '.budget', capUsd });
const s = ledger.status();
if (s.state !== 'ok') die(`ledger ${s.state}: ${s.reason || 'operator review needed'}`);
const port = Number(env.BUDGET_PORT || 8787);
const server = createProxy({ ledger, table: prices.table, apiKey, upstream: env.BUDGET_UPSTREAM_URL, log: (m) => console.error(`budget-proxy: ${m}`) });
// BUDGET_PORT=0 picks a free port: print the one actually bound.
server.listen(port, '127.0.0.1', () => console.error(`budget-proxy: http://127.0.0.1:${server.address().port}, cap ${s.cap_usd} USD, remaining ${s.remaining_usd} USD`));
// On SIGINT/SIGTERM, let running requests settle their reservations, then close the journal. A second signal kills.
const stop = () => server.close(() => { ledger.close(); process.exit(0); });
process.once('SIGINT', stop);
process.once('SIGTERM', stop);
