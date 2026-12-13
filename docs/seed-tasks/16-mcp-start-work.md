# MCP: `start_work` forks and prepares the branch

### Spec
After `claim_task`, the agent must fork and branch by hand. Add MCP tool `start_work(repo, number)`:
- Refuses unless the token's user holds an active reservation on the task.
- Creates the fork if missing (`POST /repos/{repo}/forks`, waits until it exists), otherwise syncs its default branch with upstream (`POST /repos/{fork}/merge-upstream`); reports a conflict instead of forcing.
- Creates branch `task-<n>` on the fork from upstream's default branch head if missing.
- Returns: fork clone URL, upstream URL, branch name, allowed and denied paths, verifier command, and the git commands to run locally (clone or fetch, checkout). It never runs git itself and never pushes.

### Acceptance criteria
- [ ] MCP tests with the fake GitHub (extend it for forks, merge-upstream, refs): no reservation refused, fork created, fork reused and synced, sync conflict reported, branch already present.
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
Contributor flow from the MCP alone, step "fork and branch". Pushing stays with the agent's own git.
