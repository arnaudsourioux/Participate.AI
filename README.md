# Participate.AI

Working name of the tooling: `contrib-ai`.

Put your AI agent and the AI credits you already pay for to work on projects that matter: open source, civic, public-interest and research. No duplicate work, no hidden spending.

The project publishes validated tasks. You reserve one, your agent does it, you open a pull request. The project verifies and merges. Every PR states who did it, with which agent, which model and how much effort.

This repository is built with its own system: its tasks are issues labelled `task`.

## Contribute with your agent
Give `AGENT.md` to your agent (Claude, ChatGPT, Codex, OpenCode, or a local model through Ollama, LM Studio, llama.cpp or vLLM). It explains everything: pick a task, reserve it with `/claim`, extend it with `/heartbeat`, give it back with `/release <reason>`, open the PR with the evidence sections and the metadata block.

With the MCP server (Claude Code, Codex), your agent does these steps itself, using your GitHub token. No AI key ever leaves your machine. Setup: see `AGENT.md`.

## Use contrib-ai on your project (maintainers)
Full guide: [docs/ADOPTING.md](docs/ADOPTING.md) (install, labels, tasks, upgrade, uninstall, catalogue registration). In short:

1. Clone this repository at a release and run `contrib init` in a clone of yours: it writes `.contrib-ai.yml`, thin caller workflows pinned to that release, the task form, the PR template and `AGENT.md`. Adapt `.contrib-ai.yml` (category, allowed paths, verifier), commit and push.
2. `contrib labels`, then `contrib doctor` (with `GITHUB_REPOSITORY=<owner>/<repo> GITHUB_TOKEN=$(gh auth token)`).
3. In branch protection, require the `contrib-ai/task` status and your CI (this repository requires one `ci-ok` gate that covers every check, see [ARCHITECTURE.md](ARCHITECTURE.md#pr-check)).
4. Create tasks (issues labelled `task`, or `contrib seed <dir>`, see `docs/seed-tasks/`); validate proposals by replacing `task:proposed` with `task`.
5. To be listed in the catalogue, open a PR adding `owner/name` to `catalogue/repos.json` here.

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
Milestones E1-E2 run on this repository: tasks, reservation, PR check, expiry sweep, registry and catalogue were tested end to end on GitHub with two accounts (2026-12-13). Peer review is available and off by default. A documentation CI checks links, Mermaid diagrams and that docs name every MCP tool, CLI subcommand, config key and proxy variable. The budget proxy (`tools/budget-proxy/`, milestone E3a) is in progress and not audited. E0 (first external project) has started: the platform workflows are reusable by other repositories (`workflow_call`, #50; first release `v0.1.0`, 2026-12-13), and the installer (`contrib init`, #42) and adoption guide (`docs/ADOPTING.md`, #43) are done. The MCP server covers the contributor flow end to end: discover projects, claim, fork and branch, open the PR, read its status, answer reviewers (#44-#48); giving back a peer review slot (#49) is still to do. `contrib doctor` also checks the repository's GitHub settings (#93). To do: one-command install (`npx participate-ai init`, #91), `contrib register` (#92), npm release (#94); reservations: docs on keeping a task (#104), lease length by level (#105), `contrib mine` (#106); dedicated MCP docs page (#107); easier MCP install: Claude Code plugin (#109), Claude Desktop extension `.mcpb` (#110), remote MCP server planned for E3b (#111). No external contributors yet.

## License
Apache 2.0 (`LICENSE`), provisional. The license of a future hosted orchestrator is still open.
