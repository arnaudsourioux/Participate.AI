# CI gate

One required status, `ci-ok`, that passes only when every other check on a PR commit has passed. The ruleset requires `ci-ok`, so a new workflow or job becomes a merge condition without editing the ruleset.

`.github/workflows/ci-gate.yml` runs `bin/ci-gate.mjs` on `workflow_run` of `contrib-ai PR event`, from the default branch (a PR cannot change the gate that judges it). The script:

1. posts `ci-ok` pending on the PR head SHA;
2. every 30 s, reads the commit's check runs (latest per app and name) and combined status; a network error, 429 or 5xx is retried 3 times (2, 4, 8 s) before the gate posts `error`;
3. posts **failure** as soon as a check run ends in anything other than `success`, `neutral` or `skipped`, or a status is `failure` or `error`, or a check run carries the gate's own name (a job named `ci-ok` could satisfy the required check in its place);
4. posts **success** when nothing is pending and two polls in a row give the same result (a check that registers late gets one interval to appear);
5. posts **failure** after the timeout, naming what it still waited for.

| Variable | Default | Meaning |
|---|---|---|
| `GITHUB_TOKEN` | required | Needs `checks: read` and `statuses: write` |
| `GITHUB_REPOSITORY` | required | `owner/name` |
| `CI_GATE_SHA` | required | Full head SHA of the PR |
| `CI_GATE_CONTEXT` | `ci-ok` | Status context posted (and ignored when reading) |
| `CI_GATE_EXPECT` | `contrib-ai/task` | Comma-separated contexts waited for even before they appear |
| `CI_GATE_EXCLUDE` | `contrib-ai/review` | Comma-separated check or status names ignored |
| `CI_GATE_TIMEOUT_MINUTES` | `30` | Then the gate fails |

Exit codes: 0 passed, 1 failed (status posted), 2 invalid settings (nothing posted).

Limits: a check that registers after `ci-ok` passed, or a status replaced later, is not seen by that run, which is why `test` and `contrib-ai/task` stay required too. After re-running a failed job, re-run the latest `ci gate` run. A status from another app that stays pending blocks the gate until the timeout: add it to `CI_GATE_EXCLUDE` if it is advisory.

```
node --test tools/ci-gate/test/*.test.mjs
```
