# PR check: block task PRs without "Closes #n" in every metadata mode

### Spec
In `metadata.mode: warn`, a missing `Closes #n` is only a warning (it is one of `parseMetadata`'s errors). A task PR merged without it leaves the issue open: `closedPR` records `done`, then the next `reconcileIssue` sees the issue still open and shows the task as open again. Maintainers must close it by hand.

- In `checkPullRequest` (`tools/contrib/lib/core.mjs`), a PR that names a task and lacks a closing keyword for that task is blocking in every mode (move this error from metadata errors to task errors). Other metadata errors keep their current behaviour.
- The feedback comment says how to fix it (add `Closes #<n>` to the PR body).

### Acceptance criteria
- [ ] Test: in `warn` mode, a task PR without `Closes #n` is blocking; with it, not blocking; a PR without `Task:` is unaffected.
- [ ] Existing tests still pass; `node tools/coverage/check.mjs` passes.
- [ ] ARCHITECTURE.md: remove the "Gap (warn mode)" bullet, the matching state diagram edge and the known-limits mention.

### Verification
npm test --prefix tools/contrib

### Allowed paths
tools/contrib/lib/core.mjs
tools/contrib/test/**
ARCHITECTURE.md
AGENT.md

### Context
Found in the ARCHITECTURE.md review (PR #41).
