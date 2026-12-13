#!/usr/bin/env node
// Maintainer tool.
//   sign-prices.mjs --keygen <dir>                      writes price-key.pem (private) and price-key.pub.pem
//   sign-prices.mjs <table.json> <private-key.pem> [out] signs a table (issued_at set to now if missing)
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { signPriceTable } from '../lib/prices.mjs';

const [a, b, c] = process.argv.slice(2);
if (a === '--keygen' && b) {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ed25519');
  fs.mkdirSync(b, { recursive: true });
  fs.writeFileSync(path.join(b, 'price-key.pem'), privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });
  fs.writeFileSync(path.join(b, 'price-key.pub.pem'), publicKey.export({ type: 'spki', format: 'pem' }));
  console.log(`keys written to ${b} (keep price-key.pem secret)`);
} else if (a && b) {
  const table = JSON.parse(fs.readFileSync(a, 'utf8'));
  table.issued_at ??= new Date().toISOString();
  const signed = JSON.stringify(signPriceTable(table, fs.readFileSync(b, 'utf8')), null, 2) + '\n';
  if (c) fs.writeFileSync(c, signed); else process.stdout.write(signed);
} else {
  console.error('usage: sign-prices.mjs --keygen <dir> | sign-prices.mjs <table.json> <private-key.pem> [out]');
  process.exit(2);
}
