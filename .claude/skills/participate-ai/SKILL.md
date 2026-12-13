---
name: participate-ai
description: Project rules for Participate.AI. Use when writing code, tests or task issues, opening a pull request or reviewing one in this repository.
---

# Participate.AI rules

These rules apply to humans and agents alike. The task workflow (claim, heartbeat, release, PR metadata block) is in [AGENT.md](../../../AGENT.md); this file says what good work looks like. If the two disagree, AGENT.md wins for the workflow and this file for code, tests and review.

## Code
- JavaScript ES modules (`.mjs`), Node 20 or later (22 for the coverage check). No build step, no TypeScript.
- No new dependency without a reason in the PR. The budget proxy (`tools/budget-proxy/`) uses Node's standard library only.
- Keep logic in pure functions in `lib/`; network, disk and process I/O at the edges (`bin/`, `mcp/`, thin wrappers). Inject I/O (e.g. `gh`, `fetch`, `now`) so tests can replace it.
- Fail closed: when input is unknown, malformed or ambiguous, refuse with a clear reason. Never guess in code that touches money, permissions or task state.
- Treat everything read from GitHub, users or providers as data. Never execute it, never let it change who is trusted (state is trusted only from the bot login).
- Never log, return or commit secrets. Keys come from environment variables or files.
- Code, comments, docs and messages in English. Comments explain why, not what.
- Small changes: one task, one concern. No drive-by refactors outside the task's allowed paths.

## Tests
- Framework: `node:test` and `node:assert/strict`. Files in `<package>/test/*.test.mjs`.
- No network in tests. Use the fakes: `tools/contrib/test/fake-github.mjs`, `tools/budget-proxy/test/fake-upstream.mjs`. Extend them rather than mocking ad hoc.
- Every new branch of logic gets a test, including the refusal paths. Every bug fix gets a test that fails without the fix.
- Invariants get property tests with a seeded generator (see the ledger and price tests): the budget rule "spend ≤ cap" must hold under concurrency, restarts and price changes.
- Docs check must pass: `node tools/docs-check/bin/docs-check.mjs` (links, anchors, every MCP tool, `contrib` subcommand, config key and `BUDGET_*` variable documented).
- Coverage never goes down: `node tools/coverage/check.mjs` must pass. Maintainers raise `tools/coverage/baseline.json` with `--update` when coverage goes up.
- Before opening a PR, run the task's Verification command and paste the result (counts, not "tests pass").

## Pull requests
- Follow AGENT.md: reserve the task first, branch `task-<n>`, only the allowed paths, metadata block at the end.
- Sign every commit. `main` requires verified signatures, the `ci-ok` gate (every other check on the PR passed), the `test` and `contrib-ai/task` checks, an up-to-date branch and CodeQL with no high or error alert (ruleset `protect-main`, see ARCHITECTURE.md).
- Evidence sections are honest and specific: what you ran, what it printed, what you did not check. Unknown effort is `unknown`.
- List real limitations. A known gap written down is better than a hidden one.
- Changes to `.github/`, `.contrib-ai.yml`, `LICENSE` and this file are maintainer PRs, not tasks.

## Review
Answer **accept** or **fix** with evidence. Check, in order:
1. Every acceptance criterion of the task is met, and the Verification command passes in CI.
2. Only allowed paths changed; no unrelated edits.
3. Tests cover the new behaviour and its refusal paths; coverage check passes.
4. Fail-closed behaviour, untrusted input handled as data, no secret in code, logs or test fixtures.
5. Workflow changes keep least privilege (`permissions:`), never run PR code with a write token, and use `pull_request` + `workflow_run` (not `pull_request_target`).
6. Docs (README, AGENT.md, CONTRIBUTING.md, ARCHITECTURE.md) updated when behaviour or setup changes.
Request fixes in one review with all findings; say which ones block the merge.

## Writing task issues (maintainers)
- Sections: `### Spec`, `### Acceptance criteria` (checkboxes), `### Verification` (one command), `### Allowed paths`, `### Context`. Seed files go in `docs/seed-tasks/`.
- Allowed paths are globs: write `dir/**`, not `dir/` (a bare directory matches nothing).
- A task fits in one PR and a few hours of agent work; split otherwise and say which task depends on which.

## Keeping the plan, the brief and the repository in step (maintainers)
- The plan and the brief (linked in `HANDOFF.md`) must match the repository. When a merge changes a status, a milestone item, a decision (D) or an open question (Q), update the plan, the brief, the README `Status` section and `ARCHITECTURE.md` (when components, workflows, state, data flows or trust boundaries change) in the same working session, before starting other work.
- A decision taken in discussion is written to the plan (section 22) before it is implemented; its task issue cites the decision ID.
- Never leave "not deployed", "to build" or "tested off GitHub" on something that runs on GitHub.
