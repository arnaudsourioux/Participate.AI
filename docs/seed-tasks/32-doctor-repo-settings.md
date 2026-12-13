# doctor checks GitHub repository settings

### Spec
Three settings of the adopting repository must be set by hand (docs/ADOPTING.md section 1) and nothing checks them. Make `contrib doctor` (and the GitHub step of `init`) read them and print a direct link to the settings page for each one that is wrong.

- Actions enabled: `GET /repos/{owner}/{repo}/actions/permissions` → `enabled: true`.
- Default workflow token read-only: `GET /repos/{owner}/{repo}/actions/permissions/workflow` → `default_workflow_permissions: read`; also warn if `can_approve_pull_request_reviews` is `true`.
- Fork PR approval: `GET /repos/{owner}/{repo}/actions/permissions/fork-pr-contributor-approval` → `first_time_contributors` or `all_external_contributors`; `first_time_contributors_new_to_github` fails (any older account runs workflows without approval).
- Each failing line ends with `https://github.com/<owner>/<repo>/settings/actions` and names the option to change, in the words of the settings page.
- Fail closed: when an endpoint answers 403 or 404 (token without admin rights, setting unknown), the line says `cannot read (admin token needed)` with the link, and counts as a failure. `--skip-settings` skips the three checks for non-admin runs.
- Pure checks in `lib/doctor.mjs` (data in, result lines out); API calls through the injected `gh`.

### Acceptance criteria
- [ ] Tests with the fake GitHub: all ok; each setting wrong; 403 and 404 on each endpoint; unexpected value (fail with the value shown); `--skip-settings`.
- [ ] Every failing line contains the settings link built from a validated `owner/repo`.
- [ ] docs/ADOPTING.md section 1 says `doctor` checks these settings; section 3 shows sample output.
- [ ] `node tools/docs-check/bin/docs-check.mjs` and `node tools/coverage/check.mjs` pass.

### Verification
npm test --prefix tools/contrib

### Allowed paths
tools/contrib/**
docs/ADOPTING.md
ARCHITECTURE.md

### Context
Thread "Simplify project integration" (Arnaud, 2026-12-13). Independent of the npx task, but both touch `lib/doctor.mjs`: merge one, rebase the other. Endpoint names to confirm against the GitHub REST docs when implementing. Suggested level: level:1.
