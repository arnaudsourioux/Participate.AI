# CLI: add `contrib doctor` to check a repository's setup

### Spec
Add a `doctor` command to `tools/contrib/bin/contrib.mjs`, with its logic in a new `tools/contrib/lib/doctor.mjs`. It checks, for `$GITHUB_REPOSITORY`: `.contrib-ai.yml` exists and is valid (known keys, `category` in open-source | civic | general-interest | research, positive lease numbers, `metadata.mode` in warn | block, `paths.allow`/`paths.deny` are string arrays); the labels `task`, `task:proposed`, `contrib:claimed` exist. It prints one line per check (`ok` / `error: ...`) and exits 1 if any check fails. Validation of the config must be a pure, exported function.

### Acceptance criteria
- [ ] Pure `validateConfig(obj)` returns a list of errors; tested with valid and invalid configs.
- [ ] Missing labels reported with the `contrib labels` hint.
- [ ] Tests use the in-memory GitHub (`test/fake-github.mjs`), no network.
- [ ] `npm test --prefix tools/contrib` passes.

### Verification
npm ci --prefix tools/contrib && npm test --prefix tools/contrib

### Allowed paths
tools/contrib/bin/contrib.mjs
tools/contrib/lib/doctor.mjs
tools/contrib/test/doctor.test.mjs
tools/contrib/test/fake-github.mjs
