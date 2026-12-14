# Claude Desktop extension (.mcpb) for the MCP server

### Spec
Give Claude Desktop users a one-click install: an MCP Bundle (`.mcpb`) containing the contrib-ai MCP server.

- `tools/contrib/mcpb/manifest.json` following the current MCPB spec (github.com/modelcontextprotocol/mcpb): Node server entry point, tools listed, `user_config` with `github_token` (sensitive) and `contrib_repos` (optional), passed to the server as `GITHUB_TOKEN` / `CONTRIB_REPOS`.
- A script (`npm run mcpb --prefix tools/contrib`) that builds `participate-ai-<version>.mcpb` with production dependencies only, using a pinned `@anthropic-ai/mcpb` CLI (dev dependency, reason in the PR). Output in a git-ignored directory.
- The manifest's tool list must match the tools registered in `server.mjs` (test).
- Docs: how to build and install the bundle (AGENT.md "Using the MCP server", README). If the MCP docs page (#107, `tools/contrib/mcp/README.md`) is merged, put the install details there and keep only a line in AGENT.md. Attaching the file to GitHub releases is a maintainer step (workflow change), described in the PR, not done here.

### Acceptance criteria
- [ ] Test: manifest valid against the pinned schema; tool list equals the server's; version equals `tools/contrib/package.json`.
- [ ] Build script produces a bundle locally; the PR shows its size and file list.
- [ ] No token or secret in the bundle or the manifest defaults.
- [ ] `node tools/docs-check/bin/docs-check.mjs` and `node tools/coverage/check.mjs` pass.

### Verification
npm test --prefix tools/contrib

### Allowed paths
tools/contrib/**
AGENT.md
README.md
ARCHITECTURE.md

### Context
Arnaud (2026-12-14). Related: Claude Code plugin (#109), #107 (MCP docs page). Suggested level: level:2.
