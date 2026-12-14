# AGENT.md: how to keep a reservation (draft PR, heartbeat, my_tasks)

### Spec
AGENT.md says "The reservation lasts 2 h" but not how to keep a task longer, and hard-codes values each project can change. Contributors give up or lose tasks they are still working on.

- In AGENT.md, step 2: say the durations come from the project's `.contrib-ai.yml` (`lease.minutes`, `lease.extend_minutes`, `lease.max_hours`), with the defaults (2 h, +2 h per `/heartbeat`, 12 h in total). `tools/contrib/templates/AGENT.md` already says so: align AGENT.md on it, then add the points below to both.
- Add the recommended way to hold a task: push the first signed commit early and open a **draft PR** (with the metadata block, `Task: #<task>` and `Closes #<task>`). Say exactly when this stops the expiry: the PR is opened (or edited) by the holder while the task is still reserved to them, and the `contrib-ai/task` check passes (not blocking). Only then is the PR recorded on the task (`state.pr`, set in `lib/ops.mjs`; `expire` in `lib/core.mjs` skips tasks with a recorded PR). A PR with files out of scope, without `Closes #<task>`, without the full metadata in `block` mode, or opened after the task was freed does not protect the task: keep sending `/heartbeat` until the check is green.
- Say how to see what you hold and the time left: MCP `my_tasks`, or the status line of the task issue ("Reserved by @x until ... (hard limit ...)").
- No code change.

### Acceptance criteria
- [ ] AGENT.md and its template say the same thing and name the three config keys and their defaults.
- [ ] Draft PR and `my_tasks` are documented, with the exact conditions under which a PR stops the expiry.
- [ ] `node tools/docs-check/bin/docs-check.mjs` passes.

### Verification
node tools/docs-check/bin/docs-check.mjs

### Allowed paths
AGENT.md
tools/contrib/templates/AGENT.md

### Context
Arnaud (2026-12-14) found 2 h short after a claim. The lease is already configurable per project; the gap is documentation. Touches AGENT.md like the per-level lease and MCP doc tasks: merge one, rebase the others. Suggested level: level:1.
