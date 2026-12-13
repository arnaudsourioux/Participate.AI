# MCP: add a `my_tasks` tool listing my reservations

### Spec
Add a tool `my_tasks` to `tools/contrib/mcp/server.mjs`. For each repository in `CONTRIB_REPOS` (or the `repo` argument), it returns the tasks labelled `contrib:claimed` whose state names the current user: number, title, url, status (`reserved` or `in_review`), `expires_at`, `hard_limit`, linked PR. This lets an agent resume work after a restart and send `/heartbeat` in time.

### Acceptance criteria
- [ ] Only tasks held by the token's user are returned.
- [ ] Works with several repositories in `CONTRIB_REPOS`.
- [ ] Test in `tools/contrib/test/mcp.test.mjs` with the in-memory GitHub.
- [ ] `AGENT.md` is not changed (a maintainer will update the tool list).

### Verification
npm ci --prefix tools/contrib && npm test --prefix tools/contrib

### Allowed paths
tools/contrib/mcp/server.mjs
tools/contrib/test/mcp.test.mjs
