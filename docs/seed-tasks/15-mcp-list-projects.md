# MCP: `list_projects` to discover projects

### Spec
A contributor's agent cannot find projects without knowing their names. Add MCP tool `list_projects`:
- Reads the catalogue list (`catalogue/repos.json` of the platform repository, through the API; override with env `CONTRIB_CATALOGUE=owner/name`) and `CONTRIB_REPOS`.
- For each repo: description, category from `.contrib-ai.yml`, number of open unreserved tasks, number of tasks needing review. Repos that fail to load are listed with an error, not dropped.
- Optional filters: `category`, `min_open_tasks`.
- `list_tasks` without `repo` and without `CONTRIB_REPOS` points to `list_projects` in its error.

### Acceptance criteria
- [ ] MCP tests with the fake GitHub: catalogue + defaults merged and de-duplicated, filters, a failing repo reported.
- [ ] AGENT.md "Using the MCP server" lists the tool.
- [ ] `node tools/coverage/check.mjs` passes.

### Verification
npm ci --prefix tools/contrib && npm test --prefix tools/contrib && node tools/coverage/check.mjs

### Allowed paths
tools/contrib/mcp/**
tools/contrib/lib/**
tools/contrib/test/**
AGENT.md

### Context
Contributor flow from the MCP alone, step "discover". Reuse the config loading of `getConfig`.
