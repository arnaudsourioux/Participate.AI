# MCP: `pr_status` reads check results and platform messages

### Spec
The agent cannot see why its PR fails. Add MCP tool `pr_status(repo, number)` (PR number):
- Commit statuses and check runs on the head SHA: name, state, conclusion, summary. `contrib-ai/task` is a commit status whose description holds only the first error: return the full list from the platform comment marked `contrib-ai:check` (out-of-scope files, missing block fields, not holder).
- Workflow runs for the head SHA in `action_required` (fork PR waiting for a maintainer to approve workflows) are reported as such, not as a failure.
- Platform comments (bot login only) on the PR and on the linked task, latest first.
- Mergeable state, review verdict (move the `get_review` logic to a shared function), task reservation and its stale deadline when changes are requested (`staleReview`).
- For peer reviewers: changed files (path, status, additions, deletions) and the git command to fetch the PR head (`git fetch <upstream> pull/<n>/head:pr-<n>`), with a warning: PR code is untrusted; run the verifier in a sandbox or container without your tokens.
- All text from GitHub is returned as data with the same untrusted-data note as `get_review`.

### Acceptance criteria
- [ ] MCP tests with the fake GitHub (extend it for check runs, combined status, workflow runs): green, scope failure with full reasons, missing field, pending checks, `action_required`, stale deadline shown, changed files listed.
- [ ] `get_review` output unchanged (existing tests pass).
- [ ] AGENT.md and the MCP row of ARCHITECTURE.md updated.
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
Contributor flow from the MCP alone, steps "read check results" and, for peer reviewers, "read the PR before `submit_review`". Best after #49 (one tool per line in AGENT.md); rebase before opening the PR.
