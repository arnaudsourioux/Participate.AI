# MCP: `open_pr` opens or updates the pull request with the metadata block

### Spec
Add MCP tool `open_pr(repo, number, agent, model, effort, compute?, organization?, checked, result, evidence, limitations, next_check?, draft?)`:
- Refuses unless the user holds the task and branch `task-<n>` exists on their fork with commits ahead of upstream.
- Builds the body with the same function as `pr_block` (move it to `lib/` and share it) and validates it with the same parser as the PR check, so a PR the tool opens never fails the metadata check.
- Opens the PR from `<user>:task-<n>` to the upstream default branch; if one is already open for that head, updates its body instead (no second PR).
- Returns the PR URL and number.

### Acceptance criteria
- [ ] MCP tests with the fake GitHub: no reservation, no branch, new PR, existing PR updated, body accepted by the PR check parser.
- [ ] `pr_block` output unchanged (existing tests pass).
- [ ] AGENT.md updated.
- [ ] `node tools/coverage/check.mjs` passes.

### Verification
npm ci --prefix tools/contrib && npm test --prefix tools/contrib && node tools/coverage/check.mjs

### Allowed paths
tools/contrib/mcp/**
tools/contrib/lib/**
tools/contrib/test/**
AGENT.md

### Context
Contributor flow from the MCP alone, step "open PR". Depends on #45 (`start_work`) for the branch convention only; can be built in parallel.
