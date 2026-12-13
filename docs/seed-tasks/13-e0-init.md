# E0: `contrib init` installs the platform in another repository

### Spec
Milestone E0 (first external project). Today an adopting project copies files by hand. Add `contrib init [dir] [--ref <ref>] [--force] [--check]`:

- Writes into the target repository: `.contrib-ai.yml` (from `DEFAULT_CONFIG`, commented), thin caller workflows for commands, PR, PR check and sweep, the task issue form (`.github/ISSUE_TEMPLATE/task.yml`, `config.yml`), the PR template and `AGENT.md`. Templates live in `tools/contrib/templates/`.
- Caller workflows call `<PLATFORM_REPO>/.github/workflows/reusable-{commands,pr,pr-check,sweep}.yml@<ref>` (names fixed in maintainer issue #50). `PLATFORM_REPO` is one exported constant in `lib/` (today `arnaudsourioux/participate.ai`; the project may move to a dedicated account).
- `--ref` defaults to `v<version of tools/contrib/package.json>`; accepted: `vX.Y.Z` or a 40-character commit SHA. Branch names are refused (callers must be pinned).
- Idempotent: an existing file that already matches is left alone; a file that differs is not overwritten without `--force` and is listed. `.contrib-ai.yml` is never overwritten, even with `--force` (it is the project's own configuration).
- The generated `AGENT.md` points the MCP setup to the platform repository (`git clone https://github.com/<PLATFORM_REPO>`, `CONTRIB_REPOS=<adopting repo>`), not to the adopting repository, which has no `tools/`.
- `--check`: writes nothing, lists missing and outdated files, exit code 1 if any (usable in CI to detect drift after an upgrade).
- `init` and `contrib help` (also `--help`) work without `GITHUB_REPOSITORY` and `GITHUB_TOKEN`; `help` prints the usage of every command, `init` included.
- Ends by printing the next steps: `contrib labels`, `contrib doctor`, create tasks, register in the catalogue.
- Pure planning function in `lib/` (input: template set + existing files, output: actions); disk I/O in `bin/` only.

### Acceptance criteria
- [ ] Unit tests: fresh repo, re-run (no change), modified file without and with `--force`, `.contrib-ai.yml` kept under `--force`, generated AGENT.md points to `PLATFORM_REPO`, `--check` exit codes, `--ref` default, branch name and malformed ref refused.
- [ ] The generated `.contrib-ai.yml` passes `validateConfig` (test).
- [ ] Generated workflows are valid YAML, reference only `${PLATFORM_REPO}/.github/workflows/reusable-*.yml@<ref>`, and declare `permissions:` explicitly (test).
- [ ] `contrib help` exits 0 without environment variables and lists `init` (test).
- [ ] `node tools/coverage/check.mjs` passes.

### Verification
npm ci --prefix tools/contrib && npm test --prefix tools/contrib && node tools/coverage/check.mjs

### Allowed paths
tools/contrib/lib/**
tools/contrib/bin/**
tools/contrib/templates/**
tools/contrib/test/**

### Context
Prerequisite for onboarding an external project (e.g. codedutravail.tech) in E0. The templates can be written before maintainer issue #50 is merged, against the workflow names above. #43 (adoption guide) comes after this task.
