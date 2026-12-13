# MCP: `release_review` gives back a peer review slot

### Spec
`/release-review` exists in the bot but has no MCP tool. Add `release_review(repo, number)` (task issue): posts `/release-review` as the user and waits like `claim_review`; success when the user no longer holds a review slot. Also list the review tools (`claim_review`, `submit_review`, `release_review`) in AGENT.md, which omits them today, and turn the AGENT.md `Tools:` line into a list with one tool per line so the other MCP tasks (#44-#48) do not conflict.

### Acceptance criteria
- [ ] MCP tests: released, refused (no slot), not processed in time.
- [ ] AGENT.md tool list complete; the MCP row of ARCHITECTURE.md no longer says "no tool for `/release-review`".
- [ ] `node tools/coverage/check.mjs` passes.

### Verification
npm ci --prefix tools/contrib && npm test --prefix tools/contrib && node tools/coverage/check.mjs

### Allowed paths
tools/contrib/mcp/**
tools/contrib/test/**
AGENT.md
ARCHITECTURE.md

### Context
Contributor flow from the MCP alone, step "release review". Small task; do it first among #44-#49.
