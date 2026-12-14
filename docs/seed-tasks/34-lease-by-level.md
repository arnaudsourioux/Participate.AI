# Reservation length by task level (D19 labels)

### Spec
All tasks get the same lease (`lease.minutes`, default 120). A `level:3` task needs more time than a `level:1` one (D19).

- New optional config key `lease.by_level`, a map from level (1, 2, 3) to the initial lease in minutes, e.g. `{1: 60, 2: 120, 3: 240}`. Default: absent (current behaviour, `lease.minutes` for every task).
- On `/claim`, the initial lease is `by_level[n]` when the issue has exactly one `level:<n>` label and the map has `n`; otherwise `lease.minutes`. `extend_minutes` and `max_hours` are unchanged; the lease never goes past the hard limit.
- Validation: `.contrib-ai.yml` is only validated by `contrib doctor` (`validateConfig` and `LEASE_KEYS` in `lib/doctor.mjs`; today it would reject `lease.by_level` as "must be a positive number"). Add `by_level` there: a mapping whose keys are 1, 2 or 3 (YAML gives them as strings "1"...) and whose values are positive integers no greater than `max_hours * 60`; anything else is a doctor error.
- At run time the workflows do not validate the config (`mergeConfig`, `lib/ops.mjs`). So the core logic must be safe on its own: an invalid map or entry is ignored (`lease.minutes` is used) and the initial expiry is always capped at the hard limit.
- Two `level:*` labels on one issue use `lease.minutes`, and the `/claim` reply says why (the status line has no room for a reason).
- Pure logic in `lib/core.mjs` (labels passed in); `lib/ops.mjs` passes the issue labels. The status line keeps showing the real expiry. Add `by_level: null` to `DEFAULT_CONFIG.lease` so the docs check requires the key to be documented.
- Document the key in the config template, `docs/ADOPTING.md` and ARCHITECTURE.md; AGENT.md says the length can depend on the level.

### Acceptance criteria
- [ ] Tests: no map; map with the issue's level (string keys from YAML); level missing from the map; no level label; two level labels; invalid map ignored at run time; invalid map reported by `contrib doctor`; hard limit respected.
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
