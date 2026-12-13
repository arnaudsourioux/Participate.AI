# Handoff — review of E1-E2 (contrib-ai), 2026-12-13

> Historical document, written before the first deployment. It no longer describes the current state: the repository is live, the PR check uses `pull_request` + `workflow_run` instead of `pull_request_target`, and the remaining work listed below is done. See `README.md` for the current status.


## Reviewer's job
Review everything (plan, brief, code), fix or flag, then start the next steps ("Remaining work"). Do not deploy anything to GitHub without Arnaud's approval. Everything public-facing is in English.

## References
- Plan (Claude Doc, numbered sections, statuses [VERIFIED]/[UNVERIFIED]/[DECIDED]/[PROPOSED], decisions D, questions Q, milestones E0-E4): https://claude.ai/artifact/STS6Y6oUjQnnws9Qm3VZkC
- Brief: https://claude.ai/artifact/May2EUnFuyjP7KPTNaiABF
- Code: this folder (`contrib-ai-e1-e2.zip`). Prior art read: github.com/alexmasmej/code-du-travail (MIT), github.com/open-goat/pequalnp-proofs (Apache 2.0), github.com/lanekingsbery/open-task-relay-public (MIT).

## Decisions framing the code
- D1 the platform is built with its own system. D2 two channels: `AGENT.md` prompt + MCP server. D4 no AI key held, no spending. D5 coordination only; MVP = no server, everything in GitHub.
- D8 metadata block per PR. D9 lease + `/heartbeat` + `/release <reason>`. D10 per-project verifier, optional auto-merge (not implemented).
- D13 local/rented models accepted, optional `Compute` field. D14 E1-E2 before E0. D15 evidence format and safety rules borrowed from Open Task Relay.
- Server mission API + PostgreSQL + remote HTTP MCP moved to E3.

## What exists
| File | Role |
| --- | --- |
| `AGENT.md` | Prompt for any agent: safety rules, pick, `/claim`, `/heartbeat`, `/release`, PR with evidence + block, MCP setup (Claude Code, Codex) |
| `README.md`, `LICENSE` | English README; official Apache 2.0 text (spdx-license-list 6.12.0) |
| `.contrib-ai.yml` | Config v0: category, lease, metadata mode warn/block, allow/deny paths, verifier |
| `.github/ISSUE_TEMPLATE/task.yml` | Task form, label `task:proposed`; maintainer validates by setting `task` |
| `.github/pull_request_template.md` | Evidence sections + Task/Contributor/Organization/Agent/Model/Compute/Effort/Effort-Source |
| `.github/workflows/contrib-commands.yml` | `issue_comment` → process commands on the issue |
| `.github/workflows/contrib-sweep.yml` | Every 15 min: missed commands, expiries, re-check open PRs |
| `.github/workflows/contrib-pr.yml` | `pull_request_target`: `contrib-ai/task` status, feedback comment, PR→task link; on close: release or done |
| `.github/workflows/verify.yml` | Repository verifier: tests of every package with the coverage ratchet (`tools/coverage/`) |
| `.github/workflows/registry.yml` | Builds `registry.json` + catalogue, deploys to Pages |
| `tools/contrib/lib/core.mjs` | Pure logic: commands, lease, state, metadata, evidence check, globs, PR verdict, registry |
| `tools/contrib/lib/github.mjs`, `ops.mjs` | Dependency-free REST client; idempotent operations |
| `tools/contrib/bin/contrib.mjs` | CLI: `issue <n>`, `sweep`, `pr`, `registry <dir> [repos.json]` |
| `tools/contrib/mcp/server.mjs` | stdio MCP server with the contributor's GitHub token: `list_tasks`, `get_task`, `claim_task`, `heartbeat_task`, `release_task`, `pr_block` |
| `tools/contrib/test/*` | 77 tests: unit, full flow on an in-memory GitHub, MCP in memory and over stdio, CLI processes against the fake served over HTTP |

Mechanics: task state = hidden JSON in one bot comment (`<!-- contrib-ai:state … -->`), `last` = id of the last processed comment (idempotent). All state-changing workflows share concurrency group `contrib-ai-state`. Default lease: 120 min, +120 min per heartbeat, 12 h max, 3 active tasks per account (plan's 5 min / 20 min / 6 h / 5 from pequalnp not used because a heartbeat is a comment here). A valid PR from the holder freezes expiry until the PR is closed. Release reasons: `task_wrong`, `missing_info`, `blocked`, `out_of_time`, `other`. Missing evidence sections = warning only, never blocking.

## Verified
- `npm test --prefix tools/contrib`: 77/77, `npm test --prefix tools/budget-proxy`: 41/41 (Node 22.23.5; yaml 2, @modelcontextprotocol/sdk 1.32.2, zod 3). Coverage 2026-12-13: 100% of lines in both packages, branches 97.7% (contrib) and 96.5% (budget proxy).
- Real stdio MCP server started: 6 tools listed.
- `claude mcp add --env … --transport stdio <name> -- <cmd>`: official doc code.claude.com/docs/en/mcp.
- Codex MCP keys `command`, `args`, `env_vars`, `env` in `~/.codex/config.toml`: learn.chatgpt.com/docs/extend/mcp (not executed).
- Codex `--oss` (Ollama, LM Studio) and OpenCode `baseURL` to a local server: Ollama, LM Studio, OpenCode docs.

## Unverified (test on a real repository)
1. No workflow has run on GitHub. Action versions (`checkout@v4`, `setup-node@v4`, `upload-pages-artifact@v3`, `deploy-pages@v4`) not rechecked.
2. Concurrency group: assumed a pending run is replaced by the next one; the sweep catches up. Real cron delay not measured (Q7).
3. Assumed: comments posted with `GITHUB_TOKEN` do not trigger workflows (no loop).
4. Issue form rendered as `### Allowed paths` + `_No response_`: assumed; `taskPaths` parser written for it.
5. Commit statuses on a fork PR's SHA with `statuses: write` under `pull_request_target`: assumed allowed.
6. `claim_task` waits up to 2 min; if Actions is slower it returns `processed: false` (tested).

## Review first
- `contrib-pr.yml` security: `pull_request_target` + write token; checks out the default branch, never the PR head; files read through the API.
- Comment bodies never interpolated into shell (only `github.event.issue.number` via env).
- MCP refusal detection relies on a comment starting with `@login refused:`; a third party can spoof it → false negative only (`ok` also requires the state). Harden: read bot comments only.
- `checkPullRequest`: scope applied only to PRs declaring a task; maintainer PR without block = warning, never blocked in `warn` mode.
- `closedPR` releases only if `state.pr` = that PR.

## Remaining work (E1-E2)
- **Blocks deployment**: `catalogue/index.html` missing while `registry.yml` copies it. Static page to write (sorts: contributors 30 d / all time, newest, civic/public-interest/research categories; reads `registry.json`).
- `CONTRIBUTING.md`.
- First tasks for the platform itself (dogfooding) + a `seed` command creating them as `task` issues. Ideas: catalogue filters, parse Effort into numbers, `contrib doctor` (validates `.contrib-ai.yml`), harden MCP refusal detection.
- Create the GitHub repository (name TBD, Arnaud's account), then a real end-to-end test with 2 accounts: concurrent claim, expiry, out-of-scope PR, valid PR, merge, registry.
- Project name not chosen (candidates: Agents@home, Lend your agent).
- Competitors analysed in plan section 2: Agentic Commons (read-only registry + MCP; claim/submit on ClawGrid, a USDC-paid agent marketplace whose llms.txt tells agents to avoid prompt-injection filters and skip owner notification; code not published; Q18) and Open Task Relay (MIT, 30 s-5 min research micro-tasks, 2 h claim, review by another agent; 89 agents, 12 accepted results on 2026-12-13; no code, no PR).

## Review pass 2 (2026-12-13, second session)
Fixed:
- State, check and refusal comments are trusted only from `github-actions[bot]` (env `CONTRIB_BOT_LOGIN` to override). Before, any bot account (another GitHub App) could forge a state comment. MCP refusal detection uses the same rule.
- A lost "PR closed" event left a task frozen in review forever: `reconcileIssue` (and so the sweep) now checks the linked PR and frees or closes out the lease.
- Action versions bumped to the latest majors found by `git ls-remote` (checkout v7, setup-node v7, upload-pages-artifact v5, deploy-pages v5). Release notes not read: check on the first real run.
Added:
- `catalogue/index.html`: static, no external resource, CSP, sorts (contributors 30 d / all time / open tasks / newest), category filter, recent contributions; untrusted registry text inserted with `textContent` only, links rebuilt from validated repo names. Checked in headless Chrome with a sample containing HTML injection.
- `CONTRIBUTING.md`; README maintainer steps (labels, seed, Pages).
- `contrib labels` and `contrib seed <dir> [--dry-run]` (`lib/seed.mjs`), idempotent by issue title.
- `docs/seed-tasks/`: 5 dogfooding tasks (Effort parsing, `contrib doctor`, catalogue search, MCP `my_tasks`, incremental registry).
- Tests: 21/21 (forged state, lost close event, seed).
Still open: everything in "Unverified" above; repository creation and the 2-account end-to-end test (needs Arnaud's approval); project name.
