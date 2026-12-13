# MCP: `open_pr` opens or updates the pull request with the metadata block

### Spec
Add MCP tool `open_pr(repo, number, agent, model, effort, compute?, organization?, checked, result, evidence, limitations, next_check?, draft?)`:
- Refuses unless the user holds the task and branch `task-<n>` exists on their fork (lookup from #45) with commits ahead of upstream.
- Builds the body with the same function as `pr_block` (move it to `lib/` and share it) and validates it with `parseMetadata` and `missingEvidence`, so a PR the tool opens never fails the metadata check.
- The free-text fields are untrusted: refuse a field containing a line that starts with a metadata field name (`Task:`, `Model:`, ... `parseMetadata` keeps the first occurrence) or a closing keyword (`Closes #k`, `Fixes #k`...) for another issue. Total body at most 60 000 characters.
- Opens the PR from `<fork owner>:task-<n>` to the upstream default branch; if one is already open for that head, updates its body instead (no second PR).
- Returns the PR URL and number, and reminds that the checks may wait for a maintainer to approve workflows on a first PR.

### Acceptance criteria
- [ ] MCP tests with the fake GitHub: no reservation, no branch, no commits ahead, new PR, existing PR updated, injected metadata line refused, foreign closing keyword refused, body accepted by `checkPullRequest`.
- [ ] `pr_block` output unchanged (existing tests pass).
- [ ] AGENT.md (step 5 and the MCP section) and the MCP row of ARCHITECTURE.md updated.
- [ ] `node tools/coverage/check.mjs` passes.

### Verification
npm ci --prefix tools/contrib && npm test --prefix tools/contrib && node tools/coverage/check.mjs

### Allowed paths
tools/contrib/mcp/**
tools/contrib/lib/**
tools/contrib/test/**
AGENT.md
ARCHITECTURE.md

### Context
Contributor flow from the MCP alone, step "open PR". Claim after #45 is merged (fork lookup in `lib/`). Best after #49 (one tool per line in AGENT.md); rebase before opening the PR.
