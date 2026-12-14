# Install: contrib register opens the catalogue PR

### Spec
Registering in the catalogue is a manual PR on the platform adding `"<owner>/<repo>"` to `catalogue/repos.json` (docs/ADOPTING.md section 7). Let the tools open it.

- New subcommand `contrib register` (and `init --register`): with the maintainer's token, fork the platform repository (`PLATFORM_REPO` in `lib/init.mjs`, today `arnaudsourioux/participate.ai`) if needed, create a branch `register-<owner>-<repo>` from the platform's `main`, add the entry to `catalogue/repos.json` keeping the file valid (sorted, no duplicate, same validation as `contrib registry`), commit through the contents API and open a PR titled `Register <owner>/<repo>` with a short body.
- Refuse (exit 1, clear reason, no API write) when: the repository is private, is already listed, an open PR for it already exists, or the name does not match `^[\w.-]+/[\w.-]+$`.
- `--dry-run` prints the new `repos.json` diff and the PR it would open, with no write.
- Pure logic (insert + validate) in `lib/`, API calls in a thin wrapper with injected `gh`.

### Acceptance criteria
- [ ] Tests with `tools/contrib/test/fake-github.mjs` (extend it for forks, refs, contents and PR creation): happy path, already listed, open PR exists, private repository, invalid name, dry run (no write call recorded).
- [ ] Insert keeps `catalogue/repos.json` sorted and passes the existing repos.json validation test.
- [ ] docs/ADOPTING.md section 7 shows `contrib register` first and the manual PR as an alternative.
- [ ] `node tools/docs-check/bin/docs-check.mjs` and `node tools/coverage/check.mjs` pass.

### Verification
npm test --prefix tools/contrib

### Allowed paths
tools/contrib/**
docs/ADOPTING.md
README.md
ARCHITECTURE.md

### Context
Thread "Simplify project integration" (Arnaud, 2026-12-13). Depends on the task "Install: one command with npx participate-ai init" for `init --register`; the subcommand alone can be done first. The PR is still reviewed and merged by a platform maintainer. Suggested level: level:2.
