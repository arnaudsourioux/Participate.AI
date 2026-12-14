# E3b: remote MCP server (HTTP + GitHub OAuth, zero install)

### Spec
Design, then build, a hosted MCP server so contributors connect from any MCP client by URL, with no clone, Node or token handling. Maintainer issue: it needs hosting, which the "everything on GitHub" model (E1-E3a) avoids, so it belongs to E3b with the other server-side parts.

- Streamable HTTP transport, same tools as the stdio server (shared code in `tools/contrib/lib/`).
- Authentication by GitHub OAuth (GitHub App user tokens preferred, minimal scopes); the server acts as the contributor, never with a shared bot token. Tokens kept in memory or encrypted, never logged.
- Decide before building: hosting (cost, who pays: no money on the project for now), abuse limits, privacy (Q21), relation to the GitHub App planned in E3b.
- Write the design as a decision in the plan (section 22) before any code; then split into tasks.

### Acceptance criteria
- [ ] Decision written in the plan with hosting, cost, auth and threat model.
- [ ] Task issues created from it.

### Verification
Maintainer review of the plan decision.

### Allowed paths
docs/**

### Context
Arnaud (2026-12-14) asked for it as an E3b item. Not before E3a and the stdio install options (plugin #109, .mcpb #110) are done.
