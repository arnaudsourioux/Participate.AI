# Reservation length by task level (D19 labels)

### Spec
All tasks get the same lease (`lease.minutes`, default 120). A `level:3` task needs more time than a `level:1` one (D19).

- New optional config key `lease.by_level`, a map from level (1, 2, 3) to the initial lease in minutes, e.g. `{1: 60, 2: 120, 3: 240}`. Default: absent (current behaviour, `lease.minutes` for every task).
- On `/claim`, the initial lease is `by_level[n]` when the issue has exactly one `level:<n>` label and the map has `n`; otherwise `lease.minutes`. `extend_minutes` and `max_hours` are unchanged; the lease never goes past the hard limit.
- Validate the config: values are positive integers no greater than `max_hours * 60`; unknown keys or bad values fail like other config errors (fail closed). Two `level:*` labels on one issue use `lease.minutes` and the status says so.
- Pure logic in `lib/core.mjs` (labels passed in); `lib/ops.mjs` passes the issue labels. The status line keeps showing the real expiry.
- Document the key in the config template, `docs/ADOPTING.md` and ARCHITECTURE.md; AGENT.md says the length can depend on the level.

### Acceptance criteria
- [ ] Tests: no map; map with the issue's level; level missing from the map; no level label; two level labels; invalid map values rejected; hard limit respected.
- [ ] `tools/contrib/templates/contrib-ai.yml` shows the key commented out with the example above.
- [ ] `node tools/docs-check/bin/docs-check.mjs` and `node tools/coverage/check.mjs` pass.

### Verification
npm test --prefix tools/contrib

### Allowed paths
tools/contrib/**
docs/ADOPTING.md
ARCHITECTURE.md
AGENT.md

### Context
Arnaud (2026-12-14), follow-up of D19 (task levels, #38). This repository's own `.contrib-ai.yml` is a maintainer change, made after the merge. Suggested level: level:2.
