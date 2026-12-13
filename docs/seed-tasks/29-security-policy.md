# Security policy: SECURITY.md

### Spec
Security policy, required before the first external contributor (MVP).

- Add `SECURITY.md` at the root: supported versions (`main` only until releases exist); how to report: GitHub private vulnerability reporting (Security tab → "Report a vulnerability"), never a public issue; what to include; response targets as goals, not promises (acknowledge within 7 days); disclosure after a fix or 90 days.
- In scope, named explicitly: the platform workflows (token permissions, `workflow_run`, anything that could run PR code with a write token), task state forgery (state trusted only from the bot), scope check bypass (allowed/denied paths), the MCP server (token handling), the budget proxy (any way to exceed the cap, key exposure), registry and catalogue (injection from PR metadata).
- Out of scope: self-declared metadata being false (documented limit), GitHub's own cron delays.
- State that there is no bug bounty (no budget, plan).
- Link it from README.md and ARCHITECTURE.md (trust boundaries section).

### Acceptance criteria
- [ ] `SECURITY.md` covers the points above, in plain English.
- [ ] Links added in README.md and ARCHITECTURE.md.
- [ ] PR says that the maintainer must enable private vulnerability reporting in the repository settings.
- [ ] Existing tests still pass.

### Verification
npm test --prefix tools/contrib

### Allowed paths
SECURITY.md
README.md
ARCHITECTURE.md

### Context
Requested by the maintainer on 2026-12-13. Suggested level: level:1.
