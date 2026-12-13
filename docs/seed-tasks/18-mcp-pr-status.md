# MCP: `pr_status` reads check results and platform messages

### Spec
The agent cannot see why its PR fails. Add MCP tool `pr_status(repo, number)` (PR number):
- Check runs and statuses on the head SHA: name, status, conclusion, summary and, for `contrib-ai/task`, the refusal reasons (out-of-scope files, missing block fields, not holder).
- Platform comments on the PR and on the linked task (bot login only), latest first.
- Mergeable state, review verdict (reuse `get_review` logic), task reservation and its stale deadline when changes are requested.
- All text from GitHub is returned as data with the same untrusted-data note as `get_review`.

### Acceptance criteria
- [ ] MCP tests with the fake GitHub (extend it for check runs): green, scope failure, missing field, pending checks, stale deadline shown.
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
Contributor flow from the MCP alone, step "read check results".
