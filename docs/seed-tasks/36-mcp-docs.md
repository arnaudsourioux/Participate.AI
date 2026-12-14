# Dedicated MCP server documentation page

### Spec
The MCP server is documented in one long paragraph of AGENT.md and one row of ARCHITECTURE.md. Parameters, examples and troubleshooting are missing.

- New page `tools/contrib/mcp/README.md`:
  - Install for Claude Code and Codex (moved from AGENT.md), environment variables (`GITHUB_TOKEN`, `CONTRIB_REPOS`, `CONTRIB_CATALOGUE`) and the token scopes needed.
  - One section per tool: what it does, parameters (from the zod schemas in `server.mjs`), what it returns, when it refuses.
  - A full example session: `list_projects` → `claim_task` → `start_work` → git commands → `open_pr` → `pr_status` → `reply_review`, plus `my_tasks` / `heartbeat_task` to keep the reservation.
  - Troubleshooting: token errors, commands not answered within 2 min (the tool polls every 10 s), workflows waiting for maintainer approval on a first PR, unsigned commits.
- AGENT.md keeps a short "Using the MCP server" section with the install command and a link to the page. README links to it. In `tools/contrib/templates/AGENT.md` the link must be an absolute github.com URL to this repository (pinned to a release tag when one exists): `contrib init` copies the template into other repositories, where a relative link breaks.
- The docs check today requires every MCP tool in AGENT.md and ARCHITECTURE.md (`surfaceRules` in `tools/docs-check/lib/repo.mjs`). Move the AGENT.md rule to the new page; keep the ARCHITECTURE.md rule.

### Acceptance criteria
- [ ] Every tool registered in `server.mjs` has a section with all its parameters.
- [ ] AGENT.md and its template link to the page; no tool description is lost.
- [ ] `node tools/docs-check/bin/docs-check.mjs` and `node tools/coverage/check.mjs` pass.

### Verification
node tools/docs-check/bin/docs-check.mjs

### Allowed paths
tools/contrib/mcp/README.md
tools/contrib/templates/AGENT.md
tools/docs-check/**
AGENT.md
README.md

### Context
Arnaud (2026-12-14) asked whether the MCP server has documentation. Write it after #49 (release_review) if possible, or add that tool when #49 merges. Suggested level: level:1.
