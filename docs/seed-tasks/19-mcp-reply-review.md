# MCP: `reply_review` answers reviewers on the pull request

### Spec
A reply resets the stale clock, but the agent can only push. Add MCP tool `reply_review(repo, number, body, thread_id?)`:
- Without `thread_id`: comment on the PR. With it: reply in that inline thread (`get_review` returns thread ids, add them).
- Refuses unless the user is the PR author. Body 1-2000 characters; refuses bodies starting with `/` (commands go through the dedicated tools).

### Acceptance criteria
- [ ] MCP tests: PR comment, thread reply, not author refused, command-like body refused, `get_review` exposes thread ids.
- [ ] AGENT.md updated.
- [ ] `node tools/coverage/check.mjs` passes.

### Verification
npm ci --prefix tools/contrib && npm test --prefix tools/contrib && node tools/coverage/check.mjs

### Allowed paths
tools/contrib/mcp/**
tools/contrib/test/**
AGENT.md

### Context
Contributor flow from the MCP alone, step "address review".
