# Budget proxy: fixed budget shares per machine

### Spec
A user who runs agents on several machines sets one total cap. Each machine gets a fixed share that it can never exceed, without coordination at request time.

- New `tools/budget-proxy/lib/shares.mjs`: `splitBudget(totalUsd, machines)` returns integer micro-dollar shares whose sum is ≤ the total (remainder unassigned), and `shareFile(...)` writes one share file per machine (`{ machine, share_usd, total_usd, issued_at }`).
- The proxy accepts `BUDGET_SHARE_FILE` instead of `BUDGET_CAP_USD`; the ledger cap is the share. Two machines using the same share file must be detectable: the ledger journal records the machine id, and opening a journal with another machine id fails closed.
- No share can be increased after issue without a new journal (a changed cap already fails closed in the ledger).

### Acceptance criteria
- [ ] Tests: shares sum ≤ total for random totals and machine counts; machine id mismatch fails closed; proxy started from a share file enforces the share.
- [ ] README section on multi-machine use.
- [ ] `npm test --prefix tools/budget-proxy` passes.

### Verification
npm test --prefix tools/budget-proxy

### Allowed paths
tools/budget-proxy/lib/shares.mjs
tools/budget-proxy/lib/ledger.mjs
tools/budget-proxy/bin/**
tools/budget-proxy/test/**
tools/budget-proxy/README.md

### Context
Plan section 8, point 6.
