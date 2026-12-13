# Budget proxy: ledger with on-disk reservation journal

### Spec
Create an isolated, dependency-free module `tools/budget-proxy/lib/ledger.mjs` that enforces the golden rule "spend never exceeds the cap".

- `openLedger({ dir, capUsd })` loads (or creates) an append-only journal `journal.jsonl` in `dir`.
- `reserve(id, maxCostUsd)` refuses (returns `{ ok: false, reason }`) if `spent + reserved + maxCostUsd > capUsd`; otherwise appends a `reserve` line and **fsyncs it before returning**.
- `settle(id, actualCostUsd)` replaces the reservation by the actual cost (appends a `settle` line, fsync). An actual cost above the reservation is recorded as is and makes the ledger refuse every new reservation until restart review (`state: "breached"`).
- On open, any reservation without a `settle` line counts as fully spent (crash during a request).
- Fail closed: an unreadable or corrupt journal, a cap change, or a write error makes every `reserve` fail.
- Amounts are stored as integer micro-dollars to avoid float drift.
- Calls are serialized inside the process (no two reservations can interleave).

### Acceptance criteria
- [ ] Unit tests for reserve, settle, refusal at the cap, restart with an unsettled reservation, corrupt journal.
- [ ] Property test: 1,000 random concurrent reserve/settle sequences with random restarts never end with `spent > cap`.
- [ ] No dependency outside Node's standard library.
- [ ] `npm test --prefix tools/budget-proxy` passes.

### Verification
npm test --prefix tools/budget-proxy

### Allowed paths
tools/budget-proxy/package.json
tools/budget-proxy/lib/ledger.mjs
tools/budget-proxy/test/ledger.test.mjs
tools/budget-proxy/README.md

### Context
Plan section 8, points 2, 3, 4 and 8. Agents' own budget flags check after the fact (Claude Code spent about $0.084 with a $0.01 cap), so the cap is enforced by reserving before every request.
