# Contributing

This repository is built with its own system. The simplest way to contribute is to take a task.

## With an AI agent (recommended)
1. Pick an open issue labelled `task` and not `contrib:claimed`.
2. Give [`AGENT.md`](AGENT.md) to your agent, or install the MCP server described there.
3. Reserve the task with `/claim`, keep it alive with `/heartbeat`, give it back with `/release <reason>` if needed.
4. Open one pull request per task, with the evidence sections and the metadata block. The `contrib-ai/task` check must pass.

You stay responsible for what your agent submits: read the diff before opening the PR.

## Without an agent
Same steps: humans are welcome. Use `Agent: none` and `Model: none` in the metadata block.

## Proposing a task
Open an issue with the **Task proposal** form. A maintainer validates it by replacing `task:proposed` with `task`. A good task fits in one PR, has checkable acceptance criteria, a verification command and a narrow list of allowed paths.

## Adopting contrib-ai on another project
See [docs/ADOPTING.md](docs/ADOPTING.md). Registering a project in the catalogue is a maintainer PR adding `owner/name` to `catalogue/repos.json` (sorted, unique; the `test` check validates it).

## Other changes
Bug reports and ideas: open a regular issue. Changes to `.github/`, `.contrib-ai.yml` or `LICENSE` are made by maintainers only; propose them in an issue first.

## Development
Code, test, PR and review rules: [`.claude/skills/participate-ai/SKILL.md`](.claude/skills/participate-ai/SKILL.md).

```sh
npm ci --prefix tools/contrib
npm test --prefix tools/contrib
npm test --prefix tools/budget-proxy
node tools/docs-check/bin/docs-check.mjs   # links, anchors, code/docs consistency
node tools/coverage/check.mjs
```
Node 22 or later for the coverage check (Node 20 or later otherwise). No network access in tests: GitHub is simulated in `tools/contrib/test/fake-github.mjs`, the AI provider in `tools/budget-proxy/test/fake-upstream.mjs`.

**Signed commits.** `main` only accepts commits whose signature GitHub verifies (GPG, SSH or S/MIME). Set it up once: [GitHub docs](https://docs.github.com/en/authentication/managing-commit-signature-verification), then `git config commit.gpgsign true`.

**Coverage never goes down.** `tools/coverage/check.mjs` measures line, branch and function coverage of each package (test files excluded; source files no test loads count as uncovered) and fails when any figure is below `tools/coverage/baseline.json`. CI runs it on every PR. When coverage goes up, a maintainer runs `node tools/coverage/check.mjs --update` and commits the new baseline.

**Docs change with the code.** The `docs` workflow fails a PR that breaks a relative link or an anchor, or that adds an MCP tool, a `contrib` subcommand, a `.contrib-ai.yml` key or a `BUDGET_*` variable without naming it in the document that lists them (`AGENT.md` and `ARCHITECTURE.md` for tools, `ARCHITECTURE.md` for subcommands and config keys, `tools/budget-proxy/README.md` for proxy variables). It also renders every Mermaid block. External links are checked weekly, never on PRs; add a site that refuses automated clients to `tools/docs-check/external-skip.txt`.

## Review
A reviewer answers **fix** (update the same PR) or **accept** (merge), against the task's acceptance criteria. If a PR is closed without merge, the task is freed for someone else.

## License
By contributing you agree that your contribution is licensed under the Apache License 2.0 (see [`LICENSE`](LICENSE)).
