# PR check: no metadata warnings on PRs without a Task line

### Spec
A PR with no `Task:` line (a maintainer PR) is never blocked, but `checkPullRequest` still reports every missing metadata field: the `contrib-ai/task` status description shows "missing field Task" and the bot posts a "warning" feedback comment. This is noise on every maintainer PR.

- In `checkPullRequest` (`tools/contrib/lib/core.mjs`), when the body has no `Task:` field at all, report no metadata errors: `ok: true`, status description "No task linked".
- A `Task:` line that is present but invalid (e.g. `Task: abc`) keeps its current errors.
- In `checkPR` (`tools/contrib/lib/ops.mjs`), no feedback comment is posted for such a PR; if one exists from an earlier version of the body, it is updated to say no task is linked.
- Registry entries are unchanged (`via_platform: false`).

### Acceptance criteria
- [ ] Tests: PR without `Task:` gives `ok: true`, no warnings and no new comment (fake GitHub); invalid `Task:` still reports errors; an existing check comment is updated when the `Task:` line is removed.
- [ ] Existing tests still pass; `node tools/coverage/check.mjs` passes.
- [ ] ARCHITECTURE.md "PR check" section updated.

### Verification
npm test --prefix tools/contrib

### Allowed paths
tools/contrib/lib/core.mjs
tools/contrib/lib/ops.mjs
tools/contrib/test/**
ARCHITECTURE.md

### Context
Seen on maintainer PRs #41 and #56. Found in the ARCHITECTURE.md review.
