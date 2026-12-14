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
| Project config | `.contrib-ai.yml` | read by workflows from the default branch | Lease times, limits, path scope, metadata mode, review settings. `verifier` is only shown to agents (`get_task`); CI runs `verify.yml` |
| Core logic | `tools/contrib/lib/core.mjs` | everywhere | Pure functions: command parsing, state encode/decode, lease rules, review rules, PR check, scope globs, metadata and effort parsing, registry entries. No network, no clock reads |
| GitHub operations | `tools/contrib/lib/ops.mjs`, `github.mjs` | Actions, CLI, MCP | Combine core logic with GitHub REST calls: `reconcileIssue`, `checkPR`, `closedPR`, `sweep`, `buildRegistry`. `github.mjs` is a dependency-free REST client plus state load/save |
| CLI | `tools/contrib/bin/contrib.mjs` | Actions, maintainer machine | Subcommands `init` (adopting repository: writes caller workflows and config from `tools/contrib/templates/`), `issue`, `pr`, `sweep`, `registry`, `doctor`, `labels`, `seed`, `help` (also `--help`) |
| MCP server | `tools/contrib/mcp/server.mjs` | contributor machine (stdio) | Tools `list_projects` (reads `catalogue/repos.json` of `CONTRIB_CATALOGUE`, default the platform repository, merged with `CONTRIB_REPOS`; a repository that fails to load is listed with its error), `list_tasks`, `get_task`, `my_tasks`, `claim_task`, `heartbeat_task`, `release_task`, `start_work`, `claim_review`, `submit_review`, `get_review`, `reply_review`, `pr_status`, `open_pr`, `pr_block` (no tool for `/release-review`). Posts commands as the contributor and polls the state comment for the result (every 10 s, up to 2 min). `start_work` uses `lib/fork.mjs` (also for `open_pr`) to find or create the contributor's fork (`POST /forks`, parent checked) and create branch `task-<n>` at the upstream default head through the REST API; it never runs git or pushes. `open_pr` checks the reservation, the branch on the fork and its commits ahead (`compare`), builds the body with `lib/prbody.mjs` (shared with `pr_block`), refuses untrusted texts carrying metadata lines or foreign closing keywords, validates the result with `parseMetadata` and `missingEvidence`, then creates the PR or updates the body of the open one for `<fork owner>:task-<n>` (refused if someone else opened it) (body at most 60 000 characters). `reply_review` (`lib/pr.mjs`) posts as the PR author only: a PR comment, or `POST /pulls/{n}/comments/{id}/replies` with the `thread_id` that `get_review` returns; it refuses a body with any line starting with `/`, since `parseCommand` reads every line. `get_review` and `pr_status` are read-only (`lib/pr.mjs`): `pr_status` reads commit statuses, check runs and workflow runs of the head SHA, and the full reasons from the `contrib-ai:check` comment |
| Workflows | `.github/workflows/` | GitHub Actions | See below |
| Catalogue | `catalogue/index.html`, `catalogue/repos.json` | GitHub Pages | Static page reading `registry.json`; `repos.json` lists extra repositories to index (the hosting repository is always included) |
| Budget proxy (E3a, in progress) | `tools/budget-proxy/` | contributor machine | Local HTTP proxy enforcing a hard spending cap on the Anthropic Messages API |
| Coverage ratchet | `tools/coverage/` | CI | Fails when coverage falls below `baseline.json` |
| CI gate | `tools/ci-gate/` | CI | Posts the `ci-ok` status on a PR head once every other check run and status on that commit has passed (see Merge gate) |
| Docs checker | `tools/docs-check/` | CI, any machine | Internal links and anchors, code/docs consistency (MCP tools, CLI subcommands, config keys, proxy variables), Mermaid block extraction, external links (report only) |

Dependencies: `tools/contrib` uses the MCP SDK, `zod` and a YAML parser; the budget proxy and the docs checker use only Node's standard library (the `docs` workflow fetches a pinned `@mermaid-js/mermaid-cli` in CI only). Node 20+ (22 in CI).

### Configuration (`.contrib-ai.yml`)
Read from the default branch, merged over the built-in defaults (`DEFAULT_CONFIG` in `core.mjs`, one level deep); `contrib doctor` validates it, along with the labels and the repository's Actions settings (Actions enabled, read-only default workflow token, fork PR approval; admin token needed, `--skip-settings` otherwise). Every key below must stay documented here: the `docs` workflow fails otherwise.

| Key | Default | Effect |
| --- | --- | --- |
| `category` | `open-source` | Shown in the registry and catalogue (`open-source`, `civic`, `general-interest`, `research`) |
| `lease.minutes` | 120 | Reservation granted by `/claim` |
| `lease.extend_minutes` | 120 | Extension granted by each `/heartbeat` |
| `lease.max_hours` | 12 | Hard limit of one reservation |
| `lease.max_active` | 3 | Tasks one account can hold at once |
| `review.stale_days` | 7 | Frees a task whose PR got changes requested and no push or reply for this long |
| `review.peer_reviews` | 0 | Peer reviews wanted per PR (0 = off, D18) |
| `review.review_minutes` | 120 | Lifetime of a reserved review slot |
| `review.min_merged_prs` | 1 | Merged PRs a reviewer needs in the repository |
| `metadata.mode` | `warn` | `warn` flags PRs without the metadata block, `block` fails the `contrib-ai/task` status |
| `paths.allow` | `["**"]` | Default scope of a task PR; a task's `Allowed paths` narrows it |
| `paths.deny` | `.github/**`, `.contrib-ai.yml` | Paths a task PR can never touch |
| `verifier` | none | Command shown to agents (`get_task`); CI runs `verify.yml` |
| `auto_merge` | `false` | Not implemented |

### Workflows
| File | Trigger | Token | Does |
| --- | --- | --- | --- |
| `contrib-commands.yml` | `issue_comment` created, containing `/` (not on PRs, not bots) | `contents: read`, `issues: write` | `contrib.mjs issue <n>`: replays new commands on the issue |
| `contrib-pr.yml` | `pull_request` (opened, edited, synchronize, reopened, closed) | none (`permissions: {}`) | Does nothing and checks out nothing; its completion triggers the next workflow |
| `contrib-pr-check.yml` | `workflow_run` of the above (completed) | `contents: read`; `issues`, `pull-requests`, `statuses: write` | Checks out only the platform tools at the **default branch** commit (never the PR), finds the PR by head SHA (and head repository), reads its files through the API, sets statuses, links or unlinks the task. Never executes PR code |
| `contrib-sweep.yml` | cron every 15 min, manual | same as PR check | Safety net: reconciles every open task, closed tasks still labelled claimed, and open task PRs |
| `registry.yml` | push to main, nightly cron, manual | `contents: read`, `pages: write`, `id-token: write` | Builds `registry.json` (incremental from the published one on push and manual runs; full scan nightly or when the published file cannot be read) and deploys the catalogue. Own concurrency group `pages` |
| `verify.yml` | `pull_request`, push to main | `contents: read` | Runs the tests of every package and the coverage ratchet on PR code |
| `docs.yml` | `pull_request`, push to main; weekly cron and manual for external links | `contents: read` | `docs-check`: broken internal links or anchors and undocumented MCP tools, CLI subcommands, config keys or proxy variables fail the job; renders every Mermaid block with mermaid-cli; external links only on the cron or manual run (report, never on PRs). Not required by itself; covered by `ci-gate.yml` |
| `ci-gate.yml` | `workflow_run` of `contrib-ai PR event` (completed) | `contents: read`, `checks: read`, `pull-requests: read`, `statuses: write` | Checks out the **default branch** only, exits without a status when no open PR has the head SHA (merge or close), posts `ci-ok` pending (only if a check is still running), polls the head SHA's check runs and combined status every 10 s, then every 30 s after 3 min (API errors 429/5xx retried 3 times), then posts `ci-ok` success (nothing pending on two polls 10 s apart with the same result) or failure (first failing check, a check run named `ci-ok`, or 30 min timeout). A `contrib-ai/task` status older than the end of the triggering PR event run (an edited PR body on the same commit) counts as pending. Never executes PR code |

The four `contrib-*` workflows are thin callers: each holds the trigger, `permissions:` and concurrency, and its job calls a reusable workflow (`on: workflow_call`) that does the work: `reusable-commands.yml`, `reusable-pr.yml`, `reusable-pr-check.yml`, `reusable-sweep.yml`. The reusable workflows check out only the platform tools, from their own source (`job.workflow_repository` at `job.workflow_sha`, the commit the caller pinned in `uses:`), into `.contrib-ai-tools/` with `persist-credentials: false`, install them with `npm ci --omit=dev --ignore-scripts` and run `contrib` with the caller's `GITHUB_TOKEN` (capped by the caller's `permissions:`). They never check out the caller repository. No caller input chooses which code runs: an earlier design with a `tools_ref` input was dropped because CodeQL flags it as an untrusted checkout in a privileged context (`github.sha` and `github.ref` are the caller's inside a called workflow, hence the `job.*` context). Only input: `node_version` (default `22`); `reusable-pr.yml` takes none. No secrets. The job filters (issue comment with a `/`, not on a PR, not a bot; `workflow_run` from a `pull_request`) live in the reusable workflows so a caller cannot drop them. This repository calls them locally (`uses: ./.github/workflows/…`, which resolves to the default-branch commit for all three triggers); an adopting repository pins a tag or full SHA, e.g. `uses: arnaudsourioux/participate.ai/.github/workflows/reusable-sweep.yml@v0.1.0`. Its PR event caller must be named exactly `contrib-ai PR event`, which its PR check caller's `workflow_run` matches. Fork PRs from first-time contributors wait until a maintainer approves the workflow run (repository setting *Actions > General > Fork pull request workflows*).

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
    W2["contrib-pr then contrib-pr-check"]
    W3[contrib-sweep]
    W4[registry]
    V[verify]
  end
  M -->|/claim /heartbeat /release<br/>/claim-review /review| I
  W2 -->|statuses, feedback comment| PR
  A -->|git push, open PR| PR
  I -->|issue_comment| W1 -->|write| S
  PR -->|pull_request| W2 -->|link PR| S
  PR -->|pull_request| V
  W3 -->|cron| S
  W4 -->|merged PRs| R[(Pages: registry.json<br/>+ catalogue)]
  M -->|poll| S
```

## Task lifecycle and state

A task is an open issue labelled `task` (proposals use `task:proposed`; a maintainer validates by relabelling). Its state is a JSON object in a single comment written by the bot (`BOT_LOGIN`, default `github-actions[bot]`), marked `contrib-ai:state` and rendered with a human-readable summary:

```
{ v: 1, lease: { user, claimedAt, expiresAt, hardLimit } | null, pr: <number> | null,
  last: <id of last processed comment>, history: [...last 20 events],
  closed?, done?: { pr, user }, staleWarn?, reviewsFor?, reviews?: [...] }
```

- **Replay.** `reconcileIssue` reads all comments, skips bot comments and those with `id <= last`, applies the first command of each comment in order with `applyCommand` / `applyReviewCommand`, reacts 👍 or 👎 (and comments only on a refusal), then saves the state and sets the `contrib:claimed` label. Commands on a closed issue are refused. Running it twice is a no-op, which is what makes the sweep safe.
- **Claim.** Refused if someone else holds an active lease or the actor already holds `lease.max_active` active tasks (3; a task in review counts). Grants `lease.minutes` (120), with a hard limit of `max_hours` (12).
- **Heartbeat.** Sets expiry to now + `extend_minutes`, capped at the hard limit. No-op while a PR is linked.
- **Release.** Holder or maintainer (`OWNER`, `MEMBER`, `COLLABORATOR`), also while in review (it unlinks the PR). The reason is one of `task_wrong`, `missing_info`, `blocked`, `out_of_time`, `other`; anything else is recorded as `other`.
- **Expiry.** A lease without a linked PR expires at `expiresAt`; the next run on the issue (command or sweep) applies it. A blocking PR is not linked, so the lease keeps running.
- **PR linked.** A non-blocking PR from the holder sets `state.pr` and freezes the lease (no expiry, hard limit ignored) until the PR closes. If a reviewer requests changes and the holder neither pushes nor comments on the PR (top-level or inline review reply) for `review.stale_days` (7), the PR gets a warning 24 h before, then the task is freed; the PR stays open but its `contrib-ai/task` status turns to failure (author no longer holds the task).
- **Close.** A task PR must carry `Closes #n` (the check blocks without it, in every metadata mode), so GitHub closes the issue; `closedPR` clears the lease and records `done`. A holder's PR merged before any check linked it also counts. A PR closed unmerged frees the task. A missed close event is repaired by the sweep (linked PR no longer open, or closed issue still labelled claimed). A task issue closed by hand clears its lease.

```mermaid
stateDiagram-v2
  [*] --> Open
  Open --> Reserved: /claim
  Reserved --> Reserved: /heartbeat, or blocking PR (not linked)
  Reserved --> Open: /release or expiry
  Reserved --> InReview: non-blocking PR from holder
  Reserved --> Done: holder PR merged before linking
  InReview --> Open: PR closed unmerged, /release, or stale review
  InReview --> Done: PR merged, issue closed
  Open --> Closed: issue closed by hand
  Reserved --> Closed: issue closed by hand
  InReview --> Closed: issue closed by hand
  Done --> [*]
  Closed --> [*]
```

### PR check
`checkPullRequest` produces the `contrib-ai/task` commit status (required on `main`, see below) and one feedback comment updated in place. For a PR whose metadata names a task, it blocks when the task is not an open task issue, is not reserved by the PR author, `Contributor` differs from the author, or changed files fall outside the task's `Allowed paths` (or `paths.allow`) or inside `paths.deny`, or the body lacks `Closes #n` for that task (in every mode, so a merge always closes the issue). Other metadata errors (missing field, invalid `Compute` or `Effort-Source`) block only in `metadata.mode: block`; missing evidence sections are warnings. PRs without a `Task:` line (maintainer PRs) report no metadata errors in either mode: they are never blocked, not scope-checked, get the status description "No task linked" and no feedback comment (an existing one is updated to say no task is linked). A `Task:` line that is present but invalid or malformed (empty, `**Task:** #5`, `Task : #5`) keeps its errors. The sweep re-checks every open PR whose body has a `Task:` line.

**Merge gate.** The `protect-main` ruleset on the default branch requires the `ci-ok` status, the `test` job (`verify`: tests and coverage ratchet) and the `contrib-ai/task` status, both from GitHub Actions, on the PR's latest commit, with the branch up to date with `main`; every commit must carry a signature GitHub verifies; CodeQL code scanning must report no error-level or high-severity security alert (needs CodeQL default setup enabled, otherwise every PR waits); force-push and deletion are blocked; Dependabot (`.github/dependabot.yml`) proposes weekly npm and GitHub Actions updates; its `directories` globs cover every package, so a new package needs no config change, and its PRs go through the same gate; nobody can bypass it, the owner included. Fork PRs get both checks (`contrib-ai/task` is posted by the `workflow_run` job in the base repository; first-time contributors' runs wait for a maintainer's approval). PRs without a `Task:` line get a passing `contrib-ai/task` ("No task linked"). `ci-ok` (`tools/ci-gate`, run by `ci-gate.yml` from the default branch, so a PR cannot change the gate that judges it) passes only when every other check run and commit status on the PR head has passed (`success`, `neutral` or `skipped`; any other conclusion, `failure` or `error` fails it), with `contrib-ai/task` waited for even before it is posted and the advisory `contrib-ai/review` ignored: a new workflow or job becomes a merge condition without editing the ruleset. `test` and `contrib-ai/task` stay required on their own because a check that registers after `ci-ok` passed, or a status replaced by a later event, is not seen by that run (a `contrib-ai/task` older than the event that started the gate is waited for). After re-running a failed job, re-run the latest `ci gate` run too (its result does not update by itself). If the shared `contrib-ai-state` concurrency group cancels a pending check run, the status never arrives: the sweep re-checks task PRs; for other PRs, edit the PR body or re-run the workflow.

### Peer review (D18, off by default)
With `review.peer_reviews > 0` and a linked PR, other contributors reserve a review slot by commenting `/claim-review` **on the task issue** (commands on PRs are ignored), then post `/review accept|fix <evidence>` there; `/release-review` gives a slot back. Refused: the PR author; a reviewer whose self-declared `Organization:` equals the PR's `Organization` (only compared when both are declared); fewer than `min_merged_prs` (1) merged PRs in the repository (any PR, counted with the search API). Slots expire after `review_minutes` (120). Reviews are stored in the same state comment, reset when the linked PR changes, and drive a `contrib-ai/review` status: any `fix` fails it, `peer_reviews` accepts pass it. The maintainer always has the last word: the status is advisory unless made required.

## Registry and catalogue
`buildRegistry` scans merged PRs of the hosting repository and of each repository in `catalogue/repos.json` (empty today), reads their metadata block and produces `registry.json` (contributions with agent, model, compute, effort, organization, plus peer review entries and a 30-day summary). On push and manual runs it starts from the published `registry.json` and re-reads PRs updated since one day before its `generated_at`; the nightly run, or a published file that cannot be read, gives a full scan. Metadata is self-declared and not verified. `repos.json` must be a sorted array of unique `owner/name` strings (`validateRepoList`): a test checks the committed file, so a bad registration PR fails the `test` check, and `contrib registry` validates it again before any API call. Adopting a repository and registering it are described in `docs/ADOPTING.md`. `catalogue/index.html` is a static page that fetches `registry.json`.

## Budget proxy (E3a, in progress, not audited)
A local server on `127.0.0.1:8787` (`BUDGET_PORT`). The agent points `ANTHROPIC_BASE_URL` at it and sends a local client token as its API key; the proxy holds the real key (from `BUDGET_UPSTREAM_KEY_FILE` or `BUDGET_UPSTREAM_KEY`) and refuses to start without a positive cap, a valid signed price table and an `ok` ledger.
- `prices.mjs`: price table signed with Ed25519, refused when unsigned, wrongly signed or older than 30 days (`BUDGET_PRICES_MAX_AGE_DAYS`); computes worst-case cost (one input token per byte of the request body at the highest input-side price, plus `max_tokens` at the output price) and actual cost from `usage`, in integer micro-dollars, always at the requested model's price.
- `ledger.mjs`: append-only `journal.jsonl` with fsync. Each request reserves its worst case before it is sent; a reservation that would exceed the cap is refused (402). The actual cost from `usage` replaces it after the response. Crash-orphaned reservations count as spent; an existing `journal.lock` (another proxy, or a stale lock), a corrupt journal, changed cap or write error blocks all new reservations. An actual cost above its reservation (wrong price table) marks the ledger `breached` and blocks it until an operator reopens it: `bin/budget-proxy.mjs --accept-breach` (library option `acceptBreach: true`) writes one `ack` entry; without the flag the CLI refuses to start and prints spent, reserved and cap.
- Client token: read from `BUDGET_CLIENT_TOKEN_FILE`, or generated at each start (32 random bytes, base64url) into `<BUDGET_DIR>/client-token` with mode 0600. Every request, `GET /budget` included, must carry it as `x-api-key` or `Authorization: Bearer`; it is compared with `timingSafeEqual` (the token length is not secret) before routing or reading the body, so a refused request (401) reserves nothing. It is never logged or forwarded upstream.
- `server.mjs`: forwards only `POST /v1/messages` (streaming or not) and `POST /v1/messages/count_tokens` (not charged); other routes get 403. Refuses unboundable requests (unknown model, no `max_tokens`, server tools) with 400 and requests that do not fit with 402. Upstream errors, missing usage, cut streams and client disconnects keep the full reservation as spent. `GET /budget` reports the ledger.
- Limits: a local process that can read the token file (same user) can still spend up to the cap; one proxy per journal directory, enforced by `journal.lock` (created with `wx`; a second proxy fails closed before it writes the client token, a stale lock is cleared by the operator, never automatically).
- Not covered yet: OpenAI-compatible routes (#32), per-machine shares (#33), provider-side cap (#34).

## Trust and security boundaries
| Boundary | Rule in code |
| --- | --- |
| Who writes state | Only comments by `BOT_LOGIN` are read as state or verdicts; a forged state comment by a user is ignored. Any other workflow of the repository that posts with `GITHUB_TOKEN` also writes as `github-actions[bot]`, so it must never echo user text into a comment |
| PR code | Executed only by `verify.yml`. Workflows with write tokens run default-branch code and read PR files through the API. A PR can change the `pull_request` workflows it triggers (`verify.yml`, `contrib-pr.yml`); for fork PRs GitHub caps the token to read-only and withholds secrets, which is what makes this safe. Same-repository branches are trusted (collaborators only) |
| Config | Read from the default branch, so a PR cannot loosen its own scope or limits. A task's `Allowed paths` come from the issue body, which its author can edit |
| Protected paths | `paths.deny` (here `.github/**`, `.contrib-ai.yml`, `LICENSE`; the built-in default omits `LICENSE`) blocks task PRs only. A PR without a `Task:` line is not scope-checked, so these paths are protected by maintainer review and branch protection, not by the check |
| User text | Commands, metadata and evidence are parsed as data; nothing from issues or PRs is executed. Review evidence (1000 chars), release notes (500) and review organization (100) are length-limited; PR metadata fields are not |
| Workflow permissions | Least privilege per workflow (table above) |
| AI keys | Never leave the contributor's machine; the budget proxy never logs or returns its key. The cap holds only if the agent cannot reach the provider directly (network policy, not enforced by the proxy) |
| GitHub token | The MCP server uses the contributor's own token, locally; the platform has no contributor credentials |

Known limits: state consistency relies on one concurrency group and the sweep, not on a lock; GitHub's cron delays the safety net; anyone can `/claim` (only `max_active` per account, no reputation gate yet: D19, D21; `min_merged_prs` applies to reviewers only); organization and effort metadata are self-declared.

## Not built yet
Task difficulty labels and reputation control (D19, issue #38), budget proxy follow-ups (#32-#34), E0 (project onboarding), E3b, E4 (frozen), `auto_merge` (config key exists, not implemented).
