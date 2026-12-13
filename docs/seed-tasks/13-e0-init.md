# E0: `contrib init` installs the platform in another repository

### Spec
Milestone E0 (first external project). Today an adopting project copies files by hand. Add `contrib init [dir] [--ref <tag>] [--force] [--check]`:

- Writes into the target repository: `.contrib-ai.yml` (from `DEFAULT_CONFIG`, commented), thin caller workflows for commands, PR, PR check, sweep (they call the reusable workflows of maintainer issue #50, pinned to `--ref`), the task issue form, the PR template and `AGENT.md`. Templates live in `tools/contrib/templates/`.
- Idempotent: an existing file that already matches is left alone; a file that differs is not overwritten without `--force` and is listed.
- `--check`: writes nothing, lists missing and outdated files, exit code 1 if any (usable in CI to detect drift after an upgrade).
- Ends by printing the next steps: `contrib labels`, `contrib doctor`, create tasks, register in the catalogue.
- Pure planning function in `lib/` (input: template set + existing files, output: actions); disk I/O in `bin/` only.

### Acceptance criteria
- [ ] Unit tests: fresh repo, re-run (no change), modified file without and with `--force`, `--check` exit codes, unknown `--ref` format refused.
- [ ] A generated `.contrib-ai.yml` passes `contrib doctor` validation (test).
- [ ] Generated workflows are valid YAML and only reference `arnaudsourioux/participate.ai/.github/workflows/*@<ref>` (test).
- [ ] `node tools/coverage/check.mjs` passes.

### Verification
npm ci --prefix tools/contrib && npm test --prefix tools/contrib && node tools/coverage/check.mjs

### Allowed paths
tools/contrib/lib/**
tools/contrib/bin/**
tools/contrib/templates/**
tools/contrib/test/**

### Context
Prerequisite for onboarding an external project (e.g. codedutravail.tech) in E0. Depends on maintainer issue #50 (reusable workflows) for the workflow names; the templates can be written first against those names.
