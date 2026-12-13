# MCP: `list_projects` to discover projects

### Spec
A contributor's agent cannot find projects without knowing their names. Add MCP tool `list_projects`:
- Reads the catalogue list (`catalogue/repos.json` of the platform repository through the API, plus the platform repository itself, as the registry does; override with env `CONTRIB_CATALOGUE=owner/name`) and `CONTRIB_REPOS`, merged and de-duplicated. `catalogue/repos.json` is empty today; entries that are not `owner/name` are skipped and reported (reuse `validateRepoList` if #43 is merged).
- For each repo: description, category from `.contrib-ai.yml`, number of open unreserved tasks and, when `review.peer_reviews > 0`, number of tasks needing reviewers (same rule as `list_tasks include_reviews`). Repos that fail to load are listed with an error, not dropped. Descriptions are untrusted data (same note as `get_review`).
- Optional filters: `category`, `min_open_tasks`.
- `list_tasks` without `repo` and without `CONTRIB_REPOS` points to `list_projects` in its error.

### Acceptance criteria
- [ ] MCP tests with the fake GitHub (extend it to serve several repositories): catalogue + defaults merged and de-duplicated, filters, a failing repo reported, `list_tasks` error message.
- [ ] AGENT.md "Using the MCP server" and the MCP row of ARCHITECTURE.md list the tool.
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
Contributor flow from the MCP alone, step "discover". Reuse `getConfig` and the `PLATFORM_REPO` constant (add it in `lib/` if #42 has not yet). #44-#49 all edit `mcp/server.mjs` and the AGENT.md tool list: best after #49 (which turns that list into one line per tool), and rebase before opening the PR.
