# MCP: `reply_review` answers reviewers on the pull request

### Spec
The agent can only push to answer a review. Add MCP tool `reply_review(repo, number, body, thread_id?)`:
- Without `thread_id`: comment on the PR. With it: reply in that inline thread (`POST /pulls/{n}/comments/{id}/replies`); `get_review` returns each thread's root comment id as `thread_id`.
- Refuses unless the user is the PR author. Body 1-2000 characters; refuses a body with any line starting with `/` (`parseCommand` reads every line; commands go through the dedicated tools).
- Today only top-level PR comments by the holder reset the stale-review clock (`holderComments` in `lib/ops.mjs`). Count the holder's inline review replies too, so both kinds of reply behave the same.

### Acceptance criteria
- [ ] MCP tests: PR comment, thread reply, not author refused, command line anywhere in the body refused, `get_review` exposes `thread_id`.
- [ ] Ops test: an inline reply by the holder after a change request postpones the stale release.
- [ ] AGENT.md (stale rule and MCP section) and the MCP row of ARCHITECTURE.md updated.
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
Contributor flow from the MCP alone, step "address review". Claim after #47 is merged (both change the `get_review` code). Best after #49 (one tool per line in AGENT.md); rebase before opening the PR.
