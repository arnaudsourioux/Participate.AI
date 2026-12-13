# Task levels: advisory difficulty and risk labels, gated by reputation

### Spec
Decision D19 in the plan. Levels are advisory: the model is self-declared, so gating uses reputation on the project, never the model.

- Labels (add to `LABELS` in `seed.mjs`): `level:1` (small or local model), `level:2` (mid-size model), `level:3` (advanced model, high effort), `risk:high` (sensitive code such as budget or security). A task has at most one `level:*` label; none means level 2.
- Config `levels` (defaults in `DEFAULT_CONFIG`, validated by `contrib doctor`):
  ```yaml
  levels:
    min_merged_prs: { 1: 0, 2: 0, 3: 1 }   # merged PRs in this repo needed to /claim
    risk_high_extra_reviews: 1              # added to review.peer_reviews on risk:high tasks
  ```
- `/claim` on a task whose level requires more merged PRs than the claimer has is refused with a clear message (same merged-PR count as the reviewer check, via search).
- `risk:high`: required peer reviews = `review.peer_reviews + levels.risk_high_extra_reviews` for that task's PR.
- MCP `list_tasks`: each task shows `level` and `risk`; new optional filter `max_level`.
- Registry: each contribution entry gets `level` and `risk` of its task, so success can be compared per level and declared model later.
- AGENT.md: one paragraph explaining levels and that they are advice for choosing a task.

### Acceptance criteria
- [ ] Unit tests: level parsing (none, one, two labels → highest), claim refused/allowed per level, risk:high review count, doctor validation of `levels`.
- [ ] Flow test with the fake GitHub: level 3 claim refused for a newcomer, allowed after one merged PR.
- [ ] MCP test for `max_level` filter.
- [ ] `node tools/coverage/check.mjs` passes (coverage does not drop).

### Verification
npm ci --prefix tools/contrib && npm test --prefix tools/contrib && node tools/coverage/check.mjs

### Allowed paths
tools/contrib/lib/**
tools/contrib/mcp/server.mjs
tools/contrib/test/**
AGENT.md

### Context
Lets small local models take simple tasks and keeps hard or sensitive tasks for contributors with a track record. Peer review (D18) and `min_merged_prs` already exist for reviewers.
