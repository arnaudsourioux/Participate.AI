# Install: one command with npx participate-ai init

### Spec
Today a maintainer clones the platform, runs `npm ci`, sets an alias, then runs `init`, `labels` and `doctor` one by one (docs/ADOPTING.md sections 1-3). Make it one command, with no clone: `npx participate-ai@<version> init`.

- Make `tools/contrib` publishable as the npm package `participate-ai` (name free on npm on 2026-12-13): `name`, `version`, `bin` (`participate-ai` and `contrib` → `bin/contrib.mjs`, `participate-ai-mcp` and `contrib-mcp` → `mcp/server.mjs`), `files` (only `bin/`, `lib/`, `mcp/`, templates and their data; no tests), `repository`, `license`, `engines`. Remove `"private": true`. Publishing itself is a separate maintainer issue.
- Every file the tools read at run time (templates, schemas) is resolved from the package directory (`import.meta.url`), never from the platform repository layout. Test it with `npm pack` + install in a temp dir.
- `init` runs, after writing the files: `labels` (creates the labels, idempotent) and the configuration checks of `doctor` on the local `.contrib-ai.yml` (new `doctor --local`, reads the file from disk instead of the default branch). It needs `GITHUB_TOKEN`, or falls back to `gh auth token`; without a token it writes the files, skips the GitHub steps and says which command to run later. `--no-github` skips them on purpose.
- `init` ends with a short numbered list of what is left: commit and push, require `contrib-ai/task` in the ruleset, register in the catalogue.
- Default `--ref` stays the package version (`v<version>`), so `npx participate-ai@0.2.0 init` pins callers to `v0.2.0`.

### Acceptance criteria
- [ ] `npm pack` in `tools/contrib` produces a tarball with no test files; installed in an empty temp dir, `npx participate-ai help` and `npx participate-ai init <dir> --no-github` work (test in `tools/contrib/test/package.test.mjs`, no network: install from the local tarball with `--offline` or run the packed `bin` directly).
- [ ] `init` without token: files written, GitHub steps skipped with a clear message, exit 0. With the fake GitHub: labels created, local doctor run, summary printed; a doctor failure gives exit 1 after the files are written.
- [ ] `doctor --local` tested (valid file, malformed file, missing file).
- [ ] The packed `participate-ai-mcp` and `contrib-mcp` bins start the MCP server when run through the npm bin symlink (today `mcp/server.mjs` only starts when `argv[1]` ends with `contrib-mcp`); tested from the tarball.
- [ ] docs/ADOPTING.md sections 1-3 rewritten around `npx participate-ai@<version> init`; the clone route stays as an alternative for unreleased versions. README quick start updated.
- [ ] `node tools/docs-check/bin/docs-check.mjs` and `node tools/coverage/check.mjs` pass.

### Verification
npm test --prefix tools/contrib

### Allowed paths
tools/contrib/**
docs/ADOPTING.md
README.md
ARCHITECTURE.md

### Context
Thread "Simplify project integration" (Arnaud, 2026-12-13). Before: maintainer issue "Publish participate-ai on npm" needs this merged. After: task "contrib register" (catalogue PR) plugs into `init --register`. Builds on the task "doctor checks GitHub repository settings" (done): `init` runs `doctor --local` including the Actions settings checks, and `init --skip-settings` passes through for non-admin tokens. Suggested level: level:2.
