# CI gate

One required status, `ci-ok`, that passes only when every other check on a PR commit has passed. The ruleset requires `ci-ok`, so a new workflow or job becomes a merge condition without editing the ruleset.

`.github/workflows/ci-gate.yml` runs `bin/ci-gate.mjs` on `workflow_run` of `contrib-ai PR event`, from the default branch (a PR cannot change the gate that judges it). The script:

1. exits without a status when no open PR has the commit as head (the `closed` event of a merge: nothing to gate, and the PR check posts no new status);
2. reads the checks once and posts `ci-ok` pending on the PR head SHA only if something is still running (a re-run on an `edited` PR whose checks all passed keeps the current status instead of flipping it to pending);
3. every 10 s for the first 3 minutes, then every 30 s (to spare the API quota shared with `/claim` and the sweep), reads the commit's check runs (latest per app and name) and combined status; a network error, 429 or 5xx is retried 3 times (2, 4, 8 s) before the gate posts `error`;
4. posts **failure** as soon as a check run ends in anything other than `success`, `neutral` or `skipped`, or a status is `failure` or `error`, or a check run carries the gate's own name (a job named `ci-ok` could satisfy the required check in its place);
5. posts **success** when nothing is pending and two polls 10 s apart give the same result (a check that registers late gets 10 s to appear), so `ci-ok` passes about 15 s after the last check instead of about 55 s;
6. posts **failure** after the timeout, naming what it still waited for.

| Variable | Default | Meaning |
|---|---|---|
| `GITHUB_TOKEN` | required | Needs `checks: read`, `pull-requests: read` and `statuses: write` |
| `GITHUB_REPOSITORY` | required | `owner/name` |
| `CI_GATE_SHA` | required | Full head SHA of the PR |
| `CI_GATE_CONTEXT` | `ci-ok` | Status context posted (and ignored when reading) |
| `CI_GATE_EXPECT` | `contrib-ai/task` | Comma-separated contexts waited for even before they appear |
| `CI_GATE_EXCLUDE` | `contrib-ai/review` | Comma-separated check or status names ignored |
| `CI_GATE_SINCE` | none | ISO time when the PR event run ended (`workflow_run.updated_at`): an expected status older than this is from an earlier event on the same commit (an edited PR body) and counts as pending until this event's one arrives |
| `CI_GATE_TIMEOUT_MINUTES` | `30` | Then the gate fails |

Exit codes: 0 passed, 1 failed (status posted), 2 invalid settings (nothing posted).

Limits: a check that registers after `ci-ok` passed, or a status replaced by a later event, is not seen by that run, which is why `test` and `contrib-ai/task` stay required too. After re-running a failed job, re-run the latest `ci gate` run. If the PR check of this event is cancelled (shared `contrib-ai-state` concurrency group), `contrib-ai/task` stays older than the event and the gate fails at the timeout: edit the PR body or re-run the PR event. A status from another app that stays pending blocks the gate until the timeout: add it to `CI_GATE_EXCLUDE` if it is advisory.

```
node --test tools/ci-gate/test/*.test.mjs
```
