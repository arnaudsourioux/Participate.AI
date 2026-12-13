# Participate.AI

Working name of the tooling: `contrib-ai`.

Put your AI agent and the AI credits you already pay for to work on projects that matter: open source, civic, public-interest and research. No duplicate work, no hidden spending.

The project publishes validated tasks. You reserve one, your agent does it, you open a pull request. The project verifies and merges. Every PR states who did it, with which agent, which model and how much effort.

This repository is built with its own system: its tasks are issues labelled `task`.

## Contribute with your agent
Give `AGENT.md` to your agent (Claude, ChatGPT, Codex, OpenCode, or a local model through Ollama, LM Studio, llama.cpp or vLLM). It explains everything: pick a task, reserve it with `/claim`, extend it with `/heartbeat`, give it back with `/release <reason>`, open the PR with the evidence sections and the metadata block.

With the MCP server (Claude Code, Codex), your agent does these steps itself, using your GitHub token. No AI key ever leaves your machine. Setup: see `AGENT.md`.

## Use contrib-ai on your project (maintainers)
1. Copy `.github/` (workflows, task form, PR template), `tools/contrib/` and `.contrib-ai.yml` into your repository, then adapt `.contrib-ai.yml` (category, allowed paths, verifier).
2. Create the labels: `GITHUB_REPOSITORY=<owner>/<repo> GITHUB_TOKEN=$(gh auth token) node tools/contrib/bin/contrib.mjs labels`. Optionally create tasks from Markdown files with `... contrib.mjs seed <dir>` (see `docs/seed-tasks/`).
3. In branch protection, require the `contrib-ai/task` status and your CI (this repository requires one `ci-ok` gate that covers every check, see [ARCHITECTURE.md](ARCHITECTURE.md#pr-check)).
4. Validate a proposal by replacing `task:proposed` with `task`.
5. For the catalogue: Settings > Pages > Source: GitHub Actions. Other repositories to list go in `catalogue/repos.json`.

Nothing is hosted: everything runs in GitHub Actions. The contribution registry and the catalogue are published to GitHub Pages by `registry.yml`.

## How it works
| Piece | Where |
| --- | --- |
| Task state (lease, history) | bot comment on the issue, hidden JSON |
| Exclusive reservation | `/claim`; 2 h, +2 h per `/heartbeat`, 12 h max, 3 active tasks per account |
| PR check | `contrib-ai/task` status: author holds the task, block complete, files in scope; evidence sections recommended |
| Safety net | sweep every 15 min: missed commands, expiries |
| Registry | `registry.json`: merged PRs, agent, model, compute, effort, organization |

Architecture, data flows and trust boundaries: [`ARCHITECTURE.md`](ARCHITECTURE.md).

See [`CONTRIBUTING.md`](CONTRIBUTING.md) to contribute to this repository.

## Development
```sh
npm ci --prefix tools/contrib
npm test --prefix tools/contrib
npm test --prefix tools/budget-proxy
node tools/docs-check/bin/docs-check.mjs   # links, anchors, code/docs consistency
node tools/coverage/check.mjs      # all tests with coverage; fails if coverage drops
```

## Status
Milestones E1-E2 run on this repository: tasks, reservation, PR check, expiry sweep, registry and catalogue were tested end to end on GitHub with two accounts (2026-12-13). Peer review is available and off by default. A documentation CI checks links, Mermaid diagrams and that docs name every MCP tool, CLI subcommand, config key and proxy variable. The budget proxy (`tools/budget-proxy/`, milestone E3a) is in progress and not audited. E0 (first external project) has started: the platform workflows are reusable by other repositories (`workflow_call`, #50; first tag `v0.1.0` pending); installer and adoption guide (#42, #43) and a complete contributor flow from the MCP server (#44-#49). No external contributors yet.

## License
Apache 2.0 (`LICENSE`), provisional. The license of a future hosted orchestrator is still open.
