# Architecture

This document describes what the code in this repository does today. The code is the source of truth; the plan (linked in `HANDOFF.md`) records intent and decisions. Keep this file in step with both (see the sync rule in `.claude/skills/participate-ai/SKILL.md`).

## Principles
- **Nothing hosted.** Coordination runs in GitHub Actions of the project repository; state lives in issue comments; the registry and catalogue are static files on GitHub Pages.
- **Contributors keep their keys.** The agent runs on the contributor's machine with their AI subscription or key. The platform only sees GitHub actions done with the contributor's GitHub token.
- **Fail closed.** Unknown, malformed or ambiguous input is refused with a reason (commands, PR metadata, budget requests).
- **One writer.** Only the workflow's bot account writes task state; every state change in a repository is serialised by one concurrency group.

## Components

| Component | Path | Runs where | Role |
| --- | --- | --- | --- |
| Agent instructions | `AGENT.md` | read by the agent | Workflow for any agent: pick, `/claim`, `/heartbeat`, `/release`, PR with evidence sections and metadata block |
| Project config | `.contrib-ai.yml` | read by workflows from the default branch | Lease times, limits, path scope, metadata mode, review settings, verifier |
| Core logic | `tools/contrib/lib/core.mjs` | everywhere | Pure functions: command parsing, state encode/decode, lease rules, review rules, PR check, scope globs, metadata and effort parsing, registry entries. No network, no clock reads |
| GitHub operations | `tools/contrib/lib/ops.mjs`, `github.mjs` | Actions, CLI, MCP | Combine core logic with GitHub REST calls: `reconcileIssue`, `checkPR`, `closedPR`, `sweep`, `buildRegistry`. `github.mjs` is a dependency-free REST client plus state load/save |
| CLI | `tools/contrib/bin/contrib.mjs` | Actions, maintainer machine | Subcommands `issue`, `pr`, `sweep`, `registry`, `doctor`, `labels`, `seed` |
| MCP server | `tools/contrib/mcp/server.mjs` | contributor machine (stdio) | Tools `list_tasks`, `get_task`, `my_tasks`, `claim_task`, `heartbeat_task`, `release_task`, `claim_review`, `submit_review`, `get_review`, `pr_block`. Posts commands as the contributor and polls the state comment for the result |
| Workflows | `.github/workflows/` | GitHub Actions | See below |
| Catalogue | `catalogue/index.html`, `catalogue/repos.json` | GitHub Pages | Static page reading `registry.json`; `repos.json` lists the repositories to index |
| Budget proxy (E3a, in progress) | `tools/budget-proxy/` | contributor machine | Local HTTP proxy enforcing a hard spending cap on the Anthropic Messages API |
| Coverage ratchet | `tools/coverage/` | CI | Fails when coverage falls below `baseline.json` |

Dependencies: `tools/contrib` uses the MCP SDK, `zod` and a YAML parser; the budget proxy uses only Node's standard library. Node 20+ (22 in CI).

### Workflows
| File | Trigger | Token | Does |
| --- | --- | --- | --- |
| `contrib-commands.yml` | `issue_comment` created (not on PRs, not bots) | `issues: write` | `contrib.mjs issue <n>`: replays new commands on the issue |
| `contrib-pr.yml` | `pull_request` | none (`permissions: {}`) | Does nothing; its completion triggers the next workflow. Runs fork code safely because it has no token and no secrets |
| `contrib-pr-check.yml` | `workflow_run` of the above | `issues`, `pull-requests`, `statuses: write` | Checks out the **default branch**, finds the PR by head SHA, reads its files through the API, sets statuses. Never executes PR code |
| `contrib-sweep.yml` | cron every 15 min, manual | same as PR check | Safety net: reconciles every open task, closed tasks still labelled claimed, and open task PRs |
| `registry.yml` | push to main, nightly cron, manual | `pages: write` | Builds `registry.json` (incremental from the published one; full scan nightly) and deploys the catalogue |
| `verify.yml` | `pull_request`, push to main | `contents: read` | Runs the project's tests and the coverage ratchet on PR code |

`pull_request` + `workflow_run` replaces `pull_request_target`, which GitHub blocks by default on public repositories since 2026-12-02. The commands, PR check and sweep share the concurrency group `contrib-ai-state` with `cancel-in-progress: false`; GitHub keeps only one pending run per group, so a dropped run is caught by the next sweep. Observed: the scheduled sweep runs irregularly, up to about an hour late.

```mermaid
flowchart LR
  subgraph Contributor machine
    A[Agent<br/>Claude Code, Codex, ...] -->|stdio| M[MCP server<br/>contributor's GitHub token]
    A -->|ANTHROPIC_BASE_URL| P[Budget proxy<br/>holds AI key, cap]
    P --> U[(AI provider)]
  end
  subgraph GitHub repository
    I[Task issue<br/>label task] --- S[Bot state comment<br/>hidden JSON]
    PR[Pull request<br/>metadata block]
    W1[contrib-commands]
    W2[contrib-pr -> contrib-pr-check]
    W3[contrib-sweep]
    W4[registry]
    V[verify]
  end
  M -->|/claim /heartbeat /release<br/>/claim-review /review| I
  A -->|git push, open PR| PR
  I -->|issue_comment| W1 -->|write| S
  PR -->|pull_request| W2 -->|statuses, feedback comment, link PR| S
  PR -->|pull_request| V
  W3 -->|cron| S
  W4 -->|merged PRs| R[(Pages: registry.json<br/>+ catalogue)]
  M -->|poll| S
```

## Task lifecycle and state

A task is an open issue labelled `task` (proposals use `task:proposed`; a maintainer validates by relabelling). Its state is a JSON object in a single comment written by the bot (`BOT_LOGIN`, default `github-actions[bot]`), marked `contrib-ai:state` and rendered with a human-readable summary:

```
{ v: 1, lease: { user, claimedAt, expiresAt, hardLimit } | null, pr: <number> | null,
  last: <id of last processed comment>, history: [...], closed?, reviewsFor?, reviews?: [...] }
```

- **Replay.** `reconcileIssue` reads all comments, skips bot comments and those with `id <= last`, applies each command in order with `applyCommand` / `applyReviewCommand`, replies to each, then saves the state and sets the `contrib:claimed` label. Running it twice is a no-op, which is what makes the sweep safe.
- **Claim.** Refused if someone else holds an active lease or the actor already holds `lease.max_active` active tasks (3). Grants `lease.minutes` (120), with a hard limit of `max_hours` (12).
- **Heartbeat.** Extends by `extend_minutes`, capped at the hard limit. No-op while a PR is linked.
- **Release.** Holder or maintainer (`OWNER`, `MEMBER`, `COLLABORATOR`), with a reason from a fixed list.
- **Expiry.** A lease without a linked PR expires at `expiresAt`; the sweep applies it.
- **PR linked.** A valid PR from the holder sets `state.pr` and freezes the lease (no expiry) until the PR closes. If changes are requested and the holder neither pushes nor replies for `review.stale_days` (7), the task is warned, then freed.
- **Close.** A merged PR carries `Closes #n`, so GitHub closes the issue; the lease is cleared. A missed close event is repaired by the sweep (linked PR no longer open, or closed issue still labelled claimed).

```mermaid
stateDiagram-v2
  [*] --> Open
  Open --> Reserved: /claim
  Reserved --> Reserved: /heartbeat
  Reserved --> Open: /release or expiry
  Reserved --> InReview: valid PR from holder
  InReview --> Open: PR closed unmerged, or stale review
  InReview --> Done: PR merged (issue closed)
  Done --> [*]
```

### PR check
`checkPullRequest` produces the `contrib-ai/task` commit status (maintainers make it required) and one feedback comment updated in place. For a PR whose metadata names a task, it blocks when the task is not an open task issue, is not reserved by the PR author, `Contributor` differs from the author, or changed files fall outside the task's `Allowed paths` (or `paths.allow`) or inside `paths.deny`. Missing metadata fields block only in `metadata.mode: block`; missing evidence sections are warnings. PRs without a `Task:` line (maintainer PRs) are not scope-checked.

### Peer review (D18, off by default)
With `review.peer_reviews > 0`, other contributors reserve a review slot with `/claim-review` (not the author, not the author's declared organization, at least `min_merged_prs` merged PRs), then post `/review accept|fix <evidence>`. Slots expire after `review_minutes`. Reviews are stored in the same state comment, reset when the linked PR changes, and drive a `contrib-ai/review` status. The maintainer always has the last word: the status is advisory unless made required.

## Registry and catalogue
`buildRegistry` scans merged PRs of each repository in `catalogue/repos.json`, reads their metadata block and produces `registry.json` (contributions with agent, model, compute, effort, organization, plus peer review entries and a 30-day summary). On push it starts from the published `registry.json` and re-reads PRs updated since one day before its `generated_at`; the nightly run is a full scan. `catalogue/index.html` is a static page that fetches `registry.json`.

## Budget proxy (E3a, in progress, not audited)
A local server on `127.0.0.1:8787`. The agent points `ANTHROPIC_BASE_URL` at it with a placeholder key; the proxy holds the real key.
- `prices.mjs`: price table signed with Ed25519, refused when unsigned, wrongly signed or older than 30 days; computes worst-case and actual cost in integer micro-dollars.
- `ledger.mjs`: append-only `journal.jsonl` with fsync. Each request reserves its worst case before it is sent; a reservation that would exceed the cap is refused (402). The actual cost from `usage` replaces it after the response. Crash-orphaned reservations count as spent; a corrupt journal, changed cap or write error blocks all new reservations.
- `server.mjs`: forwards only `POST /v1/messages` and `/v1/messages/count_tokens`; refuses unboundable requests (unknown model, no `max_tokens`, server tools) with 400; `GET /budget` reports the ledger.
- Not covered yet: OpenAI-compatible routes (#32), per-machine shares (#33), provider-side cap (#34).

## Trust and security boundaries
| Boundary | Rule in code |
| --- | --- |
| Who writes state | Only comments by `BOT_LOGIN` are read as state or verdicts; a forged state comment by a user is ignored |
| PR code | Executed only by `verify.yml`, with a read-only token. Workflows with write tokens run default-branch code and read PR files through the API |
| Config | Read from the default branch, so a PR cannot loosen its own scope or limits |
| Protected paths | `.github/**`, `.contrib-ai.yml`, `LICENSE` are denied to task PRs |
| User text | Commands, metadata and evidence are parsed as data and length-limited; nothing from issues or PRs is executed |
| Workflow permissions | Least privilege per workflow (table above) |
| AI keys | Never leave the contributor's machine; the budget proxy never logs or returns its key. The cap holds only if the agent cannot reach the provider directly (network policy, not enforced by the proxy) |
| GitHub token | The MCP server uses the contributor's own token, locally; the platform has no contributor credentials |

Known limits: state consistency relies on one concurrency group and the sweep, not on a lock; GitHub's cron delays the safety net; reputation gates (D19, D21) are only partly implemented (`min_merged_prs` for reviewers).

## Not built yet
Task difficulty labels and reputation control (D19, issue #38), budget proxy follow-ups (#32-#34), E0 (project onboarding), E3b, E4 (frozen), `auto_merge` (config key exists, not implemented).
