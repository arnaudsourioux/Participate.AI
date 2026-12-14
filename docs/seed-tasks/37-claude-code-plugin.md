# Claude Code plugin: install the MCP server and the skill with /plugin install

### Spec
Today a contributor must clone the repository, run `npm ci` and type a long `claude mcp add` command (AGENT.md). Make this repository a Claude Code plugin marketplace so that `/plugin marketplace add arnaudsourioux/participate.ai` then `/plugin install participate-ai` sets everything up.

- `.claude-plugin/marketplace.json` at the root listing one plugin, `participate-ai`, whose source is a plugin directory in this repository (e.g. `plugins/participate-ai/`). Follow the current manifest and marketplace references (code.claude.com/docs/en/plugins-reference, plugin-marketplaces).
- The plugin declares the MCP server (`contrib-ai`, stdio, `node ${CLAUDE_PLUGIN_ROOT}/...`) and a contributor skill (how to find, claim, keep and deliver a task: points to AGENT.md, not a copy of it). The maintainer skill `.claude/skills/participate-ai` is not shipped.
- Dependencies: Claude Code copies only the plugin directory, so the server cannot reference `../tools/contrib`, and the copy has no `node_modules`. Either ship a bundled server (one dependency-free file built by a script, checked in CI to be up to date) or start it with `npx -y participate-ai@<version>` once the npm release (#94) exists. Choose one, say why in the PR; fail with a clear message if Node 20+ is missing.
- Token: read `GITHUB_TOKEN` from the environment, never stored in the plugin; `CONTRIB_REPOS` optional. Document both.
- AGENT.md, its template and README: the plugin is the first install option for Claude Code; the manual `claude mcp add` stays as fallback. If the MCP docs page (#107, `tools/contrib/mcp/README.md`) is merged, put the install details there and keep only a line in AGENT.md.

### Acceptance criteria
- [ ] Manifests validate (`claude plugin validate .` or the documented schema) in a test or CI step.
- [ ] A test starts the server the way the plugin does and lists its tools (no network).
- [ ] If the server is bundled, a check fails when the bundle is out of date with `tools/contrib/`.
- [ ] Docs updated; `node tools/docs-check/bin/docs-check.mjs` and `node tools/coverage/check.mjs` pass.

### Verification
npm test --prefix tools/contrib

### Allowed paths
.claude-plugin/**
plugins/**
tools/contrib/**
AGENT.md
README.md
ARCHITECTURE.md

### Context
Arnaud (2026-12-14) wants an easier MCP install. Related: #107 (MCP docs page), #94 (npm release), .mcpb extension (#110), remote server (#111, E3b). Suggested level: level:2.
