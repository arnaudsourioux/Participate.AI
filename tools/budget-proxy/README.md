# Budget proxy

Local proxy that enforces the golden rule of Participate.AI: **the cap set by the user is an absolute maximum**. Every request reserves its worst-case cost before it is sent; the reservation is written to disk (fsync) first, then replaced by the actual cost.

Status: work in progress (plan section 8). Modules:

- `lib/ledger.mjs`: reservation journal (`journal.jsonl`), integer micro-dollars, fail closed.

Rules enforced by the ledger:

- A reservation that would bring `spent + reserved` above the cap is refused.
- A reservation left open by a crash counts as fully spent on restart.
- A corrupt or partial journal, a changed cap or a write error refuses every new reservation.
- An actual cost above its reservation blocks the ledger until an operator reopens it with `acceptBreach: true`.

Tests: `npm test --prefix tools/budget-proxy` (no dependencies).
