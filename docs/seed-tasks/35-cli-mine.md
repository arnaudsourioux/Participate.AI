# contrib mine: list my reservations and time left

### Spec
Only the MCP server (`my_tasks`) lists the tasks you hold. Humans without MCP have to open every issue.

- New subcommand `contrib mine [--repo owner/name ...]`: for the token's user, across `CONTRIB_REPOS` (or the given repos), print one line per held task: repo, issue number, title, status (reserved / in review), expiry and time left (e.g. `1h 12m`), hard limit, linked PR. Sorted by expiry, soonest first. Tasks expiring within 30 min are marked.
- Reuse the logic behind MCP `my_tasks` (move it to `lib/` if needed, so both share it); token from `GITHUB_TOKEN`.
- Fail closed: no token or unreadable repo gives a clear error line for that repo and a non-zero exit code; other repos are still listed.
- `--json` prints the same data as JSON.
- Add it to `contrib help` and document it in AGENT.md (next to `my_tasks`).

### Acceptance criteria
- [ ] Tests with the fake GitHub: nothing held; one reserved task; one in review (no expiry); several repos with one failing; `--json`.
- [ ] MCP `my_tasks` and `contrib mine` share the same code and give the same data.
- [ ] `node tools/docs-check/bin/docs-check.mjs` and `node tools/coverage/check.mjs` pass.

### Verification
npm test --prefix tools/contrib

### Allowed paths
tools/contrib/**
AGENT.md
ARCHITECTURE.md

### Context
Arnaud (2026-12-14) asked for a command that lists claimed tasks with the time left. Suggested level: level:1.
