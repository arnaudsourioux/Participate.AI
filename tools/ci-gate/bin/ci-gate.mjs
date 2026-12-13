#!/usr/bin/env node
// Posts the `ci-ok` status on CI_GATE_SHA once every other check passed (see tools/ci-gate/README.md).
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import { main, fetchClient } from '../lib/gate.mjs';

export const run = (env = process.env) =>
  main({ env, sleep, client: (token) => fetchClient(token, { api: env.GITHUB_API_URL || 'https://api.github.com', sleep }) });

if (process.argv[1] === fileURLToPath(import.meta.url)) process.exitCode = await run();
