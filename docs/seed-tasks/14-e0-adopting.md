# E0: adoption guide and catalogue registration

### Spec
- `docs/ADOPTING.md`: how a maintainer adopts the platform, end to end: prerequisites (Actions enabled, workflow permissions, approval of fork PR workflows for first-time contributors), `contrib init`, `contrib labels`, `contrib doctor`, writing and validating tasks (`task` label), upgrading (`contrib init --check`, then `--ref`), uninstalling, and registering in the catalogue.
- Registration = a PR adding `owner/name` to `catalogue/repos.json` (a maintainer PR, not a task). Add `validateRepoList(json)` in `lib/` (array of unique `owner/name` strings, sorted, no other value types) and call it from `contrib registry` before any API call, so a bad list fails with a clear message.
- A test validates the real `catalogue/repos.json`, so a bad registration PR fails `verify.yml` before merge, not the registry build after it.
- Link the guide from README and CONTRIBUTING.

### Acceptance criteria
- [ ] Unit tests for `validateRepoList`: valid, empty, duplicate, bad format, not an array, unsorted.
- [ ] `contrib registry` exits 1 with the validation message on an invalid list, without network (test).
- [ ] Test that `catalogue/repos.json` of this repository is valid.
- [ ] Every `contrib` command used in ADOPTING.md is listed by `contrib help`.
- [ ] `node tools/coverage/check.mjs` passes.

### Verification
npm ci --prefix tools/contrib && npm test --prefix tools/contrib && node tools/coverage/check.mjs

### Allowed paths
docs/ADOPTING.md
README.md
CONTRIBUTING.md
tools/contrib/lib/**
tools/contrib/bin/**
tools/contrib/test/**

### Context
Milestone E0. Claim after #42 is merged (the guide documents `contrib init` and `contrib help`). Maintainer issue #50 adds the reusable-workflow section later.
