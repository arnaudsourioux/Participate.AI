# Registry: stop scanning all closed PRs on every run

### Spec
`buildRegistry` in `tools/contrib/lib/ops.mjs` lists every closed PR of every repository each night. Make it incremental: accept the previous `registry.json` (optional), keep its `contributions`, and only fetch PRs closed after its `generated_at` (minus a 1-day overlap), using `sort=updated&direction=desc` and stopping pagination once PRs are older than that point. Deduplicate by `repo` + `pr`. The CLI `registry` command takes an optional `--previous <path-or-https-url>`; the workflow will pass the published Pages URL of `registry.json` (the Actions workspace does not keep files between runs). Download failures fall back to a full scan.

### Acceptance criteria
- [ ] Same output as a full scan on the test data (test compares both).
- [ ] A PR merged during the overlap is not counted twice.
- [ ] Without a previous file, or if it cannot be read, behaviour is unchanged.
- [ ] `npm test --prefix tools/contrib` passes.

### Verification
npm ci --prefix tools/contrib && npm test --prefix tools/contrib

### Allowed paths
tools/contrib/lib/ops.mjs
tools/contrib/lib/github.mjs
tools/contrib/bin/contrib.mjs
tools/contrib/test/flow.test.mjs
tools/contrib/test/fake-github.mjs
