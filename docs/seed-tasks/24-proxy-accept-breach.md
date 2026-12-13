# Budget proxy: CLI option to reopen a breached ledger

### Spec
When an actual cost exceeds its reservation, the ledger is `breached` and blocks every request until `openLedger({ acceptBreach: true })` records an operator acknowledgement. The CLI has no way to pass it, so the only fix today is editing code or the journal.

- `bin/budget-proxy.mjs` accepts `--accept-breach` (not an environment variable, so it cannot stay set by accident). Without the flag, a breached ledger exits with the current spent, reserved and cap, and says to rerun with `--accept-breach` after review.
- With the flag on a ledger that is not breached, nothing is written and the proxy starts normally (log a notice).
- The acknowledgement is written to the journal once (existing `ack` entry).

### Acceptance criteria
- [ ] Tests (spawn the CLI with a temporary dir and a fake upstream): breached ledger exits non-zero without the flag; starts with the flag and records one `ack`; flag on a healthy ledger writes nothing.
- [ ] README documents the flag and when to use it.
- [ ] `npm test --prefix tools/budget-proxy` and `node tools/coverage/check.mjs` pass.

### Verification
npm test --prefix tools/budget-proxy

### Allowed paths
tools/budget-proxy/bin/budget-proxy.mjs
tools/budget-proxy/test/**
tools/budget-proxy/README.md
ARCHITECTURE.md

### Context
Found in the ARCHITECTURE.md review (PR #41).
