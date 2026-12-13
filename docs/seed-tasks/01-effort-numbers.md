# Registry: parse the Effort field into numbers

### Spec
The `Effort` line of a PR is free text (e.g. `120k in / 8k out, $0.42, 25 min`). Add a pure function `parseEffort(text)` in `tools/contrib/lib/core.mjs` that extracts, when present: `tokens_in`, `tokens_out`, `cost_usd`, `minutes`. Use it in `registryEntry` to add an `effort_parsed` object (missing values are `null`; `unknown` gives all `null`). Keep the original `effort` string.

### Acceptance criteria
- [ ] Handles `k`/`M` suffixes, `$` or `USD`, `min`/`h`/`m`.
- [ ] `unknown`, empty or unparseable text gives all `null`, never throws.
- [ ] At least 8 unit test cases in `tools/contrib/test/core.test.mjs`.
- [ ] `npm test --prefix tools/contrib` passes.

### Verification
npm ci --prefix tools/contrib && npm test --prefix tools/contrib

### Allowed paths
tools/contrib/lib/core.mjs
tools/contrib/test/core.test.mjs

### Context
The catalogue will later show total effort per project. Values are declared by contributors, not measured.
