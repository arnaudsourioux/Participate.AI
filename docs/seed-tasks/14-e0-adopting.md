# E0: adoption guide and catalogue registration

### Spec
- `docs/ADOPTING.md`: how a maintainer adopts the platform, end to end: prerequisites (Actions enabled, permissions), `contrib init`, `contrib labels`, `contrib doctor`, writing and validating tasks (`task` label), upgrading (`contrib init --check` then `--ref`), uninstalling, and registering in the catalogue.
- Registration = a PR adding `owner/name` to `catalogue/repos.json`. Add `validateRepoList(json)` in `lib/` (array of unique `owner/name` strings, sorted, no extra fields) and call it from `contrib registry` so a bad list fails the registry build with a clear message.
- Link the guide from README and CONTRIBUTING.

### Acceptance criteria
- [ ] Unit tests for `validateRepoList`: valid, duplicate, bad format, not an array, unsorted.
- [ ] `contrib registry` refuses an invalid list (test with the fake GitHub).
- [ ] Every command in ADOPTING.md exists in `contrib --help` usage.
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
Milestone E0. Can be written in parallel with #42; the guide's init section is finalised once #42 is merged.
