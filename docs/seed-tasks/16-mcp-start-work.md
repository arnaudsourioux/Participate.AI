# MCP: `start_work` forks and prepares the branch

### Spec
After `claim_task`, the agent must fork and branch by hand. Add MCP tool `start_work(repo, number)`:
- Refuses unless the token's user holds an active reservation on the task. Refuses with a clear message if the user owns the upstream repository (no fork possible).
- Finds or creates the fork with `POST /repos/{repo}/forks`, which returns an existing fork under any name: use the `full_name` it returns and check that its `parent` is the upstream (never assume `<user>/<name>`: forks can be renamed). Waits until it exists (bounded polls, injected `sleep`).
- Creates branch `task-<n>` on the fork at the SHA of upstream's default branch head if missing (no need to sync the fork's default branch). A 403/404 from GitHub (token without permission to fork or write the fork) is returned with the scope it needs.
- The fork lookup is a function in `lib/` reused by `open_pr` (#46).
- Returns: fork clone URL, upstream URL, branch name, allowed and denied paths, verifier command (same values as `get_task`), and the git commands to run locally (clone or fetch, checkout). It never runs git itself and never pushes.

### Acceptance criteria
- [ ] MCP tests with the fake GitHub (extend it for several repositories, forks and refs): no reservation refused, owner refused, fork created, renamed fork reused, wrong parent refused, permission error reported, branch created at upstream SHA, branch already present.
- [ ] AGENT.md (step 3 and the MCP section) and the MCP row of ARCHITECTURE.md updated.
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
Contributor flow from the MCP alone, step "fork and branch". Pushing stays with the agent's own git, which the contributor still needs. Best after #49 (one tool per line in AGENT.md); rebase before opening the PR.
