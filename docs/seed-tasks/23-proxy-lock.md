# Budget proxy: one process per journal

### Spec
Two proxies started on the same `BUDGET_DIR` each keep their own totals in memory, so together they can spend up to twice the cap.

- `openLedger` takes an exclusive lock: it creates `journal.lock` with flag `wx` (fails if it exists) holding the pid and start time, and removes it on `close()` and on normal process exit.
- If the lock exists, opening fails closed with a reason naming the lock file and its pid. No automatic stale-lock removal: the operator deletes the file after checking no proxy runs.
- `bin/budget-proxy.mjs` exits with that reason.

### Acceptance criteria
- [ ] Tests: second open on the same dir fails closed; open succeeds after `close()`; a leftover lock file blocks with a clear reason; the budget property tests still hold.
- [ ] README: one proxy per journal directory, and how to clear a stale lock.
- [ ] `npm test --prefix tools/budget-proxy` and `node tools/coverage/check.mjs` pass.

### Verification
npm test --prefix tools/budget-proxy

### Allowed paths
tools/budget-proxy/lib/ledger.mjs
tools/budget-proxy/bin/budget-proxy.mjs
tools/budget-proxy/test/**
tools/budget-proxy/README.md
ARCHITECTURE.md

### Context
Found in the ARCHITECTURE.md review (PR #41). Related to #33 (per-machine shares).
