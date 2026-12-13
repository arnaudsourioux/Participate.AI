# Registry: per-organization summary for the organizations page

### Spec
Plan section 15 and milestone E2 ("organization accounts: registry credit is done; page to build"). Today `registry.json` only lists organization names per project. The organizations page needs one entry per organization.

- In `tools/contrib/lib/core.mjs`, add `summarizeOrganizations(entries, now, days = 30)` and call it where `summarize` is called, so `registry.json` gets a top-level `organizations` array.
- Count only contributions made through the platform (`via_platform: true`) and peer review entries (`kind: 'review'`), as `summarize` does. PRs without a `Task:` line are ignored.
- Group names case-insensitively after trimming and collapsing spaces; keep the most frequent spelling (ties: the earliest). Drop empty names. Limit names to 100 characters, as for review organizations.
- Each entry: `name`, `merged` (platform PRs), `reviews`, `contributors` (distinct authors), `contributors_30d`, `repos` (sorted list of `{ repo, merged, reviews }`), `first_contribution`, `last_contribution`.
- Sort by `merged` descending, then `reviews`, then name.
- The organization field is self-declared and not verified: keep it that way, and say so in the output (`organizations_note` string next to the array).

### Acceptance criteria
- [ ] Tests: grouping by case and spaces, spelling choice, non-platform PRs ignored, reviews counted, 30-day window, sort order, empty and over-long names.
- [ ] Incremental registry runs (`--previous`) produce the same `organizations` as a full scan on the same data (test with the fake GitHub).
- [ ] Existing tests still pass; `node tools/coverage/check.mjs` passes.
- [ ] ARCHITECTURE.md "Registry" section and README registry row updated.

### Verification
npm test --prefix tools/contrib

### Allowed paths
tools/contrib/lib/core.mjs
tools/contrib/lib/ops.mjs
tools/contrib/test/**
ARCHITECTURE.md
README.md

### Context
First of two tasks for the organizations page; the page itself is the next task and depends on this one. Suggested level: level:2.
