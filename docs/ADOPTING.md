# Adopting contrib-ai on your project

This guide is for maintainers who want volunteers and their AI agents to pick up tasks on their repository. Everything runs in GitHub Actions on your repository: nothing is hosted, no AI key is needed on your side, and contributors use their own agents and accounts.

The platform repository (`arnaudsourioux/participate.ai`, called *the platform* below) holds the tools and the reusable workflows. Your repository only holds a configuration file, thin caller workflows pinned to a platform release, templates and `AGENT.md`.

## 1. Prerequisites

- A GitHub repository you administer, with **Actions enabled** (Settings > Actions > General).
- **Workflow permissions**: the callers declare their own `permissions:`, so the default can stay *Read repository contents*. Do not grant more by default.
- **Fork pull requests**: under *Approval for running fork pull request workflows from contributors*, choose *Require approval for first-time contributors* or stricter (the option *... who are new to GitHub* lets any older account run workflows without approval). You approve the first run of each new contributor; the `contrib-ai/task` check reports after that run.
- `contrib doctor` (section 3) checks these three settings and prints the link to *Settings > Actions > General* for each one that is wrong. It needs a token with admin rights on the repository; without one it reports `cannot read (admin token needed)` and fails, and `--skip-settings` leaves the three checks out.
- Node.js 20 or later and the [GitHub CLI](https://cli.github.com/) (`gh auth login`) on the machine you run the commands from.
- Get the tools once, pinned to the release you will install (replace `v0.1.0` with the [latest release](https://github.com/arnaudsourioux/participate.ai/releases)):

```sh
git clone --branch v0.1.0 https://github.com/arnaudsourioux/participate.ai ~/contrib-ai
npm ci --prefix ~/contrib-ai/tools/contrib
alias contrib="node ~/contrib-ai/tools/contrib/bin/contrib.mjs"
contrib help
```

Commands that call GitHub read the repository from `GITHUB_REPOSITORY` and the token from `GITHUB_TOKEN`:

```sh
export GITHUB_REPOSITORY=<owner>/<repo> GITHUB_TOKEN=$(gh auth token)
```

## 2. Install: `contrib init`

From a clone of your repository:

```sh
contrib init .
```

It writes:

| File | Purpose |
|---|---|
| `.contrib-ai.yml` | your configuration (category, leases, allowed paths, verifier). Never overwritten, even with `--force`. |
| `.github/workflows/contrib-*.yml` | thin callers of the platform's reusable workflows (commands, PR event, PR check, sweep), pinned to the release with `@<ref>` |
| `.github/ISSUE_TEMPLATE/task.yml`, `config.yml` | the task proposal form |
| `.github/pull_request_template.md` | the PR metadata block |
| `AGENT.md` | instructions for contributors' agents (MCP setup points to the platform) |

`init` is idempotent: files that already match are left alone, and a file that differs is listed and not overwritten unless you pass `--force`. `--ref` pins another release (`vX.Y.Z` or a full commit SHA; branch names are refused; default: the version of the tools you run). The repository name written into `AGENT.md` comes from the clone's `origin` remote; pass `--repo <owner>/<repo>` if it cannot be read.

Then edit `.contrib-ai.yml`:

- `category`: `open-source`, `civic`, `general-interest` or `research` (shown in the catalogue).
- `paths.allow` / `paths.deny`: default scope of task PRs. Keep `.github/**` and `.contrib-ai.yml` denied (the defaults) and add files such as `LICENSE` that must stay maintainer work.
- `verifier`: the command that proves a change works (your test suite).
- `lease`, `review`, `metadata.mode`: defaults are fine to start; see the comments in the file.

Commit and push the files. Each caller is a few lines: triggers, `permissions:`, concurrency and one `uses: arnaudsourioux/participate.ai/.github/workflows/reusable-<name>.yml@<ref>` (optional input `node_version`, default `22`). No secret is passed: the reusable workflows use your repository's `GITHUB_TOKEN` with the caller's permissions. The callers keep their triggers, permissions and the shared concurrency group `contrib-ai-state`; do not rename the PR event workflow (`contrib-ai PR event`), the PR check waits for it by name.

## 3. Labels and checks: `contrib labels`, `contrib doctor`

```sh
contrib labels   # creates task, task:proposed, contrib:claimed
contrib doctor   # validates .contrib-ai.yml, the labels and the Actions settings; exit 1 if a check fails
```

Sample output on a repository where one setting is still at its default:

```text
ok: .contrib-ai.yml: valid
ok: labels: present
ok: actions: enabled
ok: workflow token: read-only by default
error: fork PR approval: any account older than a few days runs workflows without approval: under "Approval for running fork pull request workflows from contributors", choose "Require approval for first-time contributors" or stricter: https://github.com/<owner>/<repo>/settings/actions
```

A `warn:` line (for example *Allow GitHub Actions to create and approve pull requests* ticked) does not fail the run. With a token that cannot read the settings, run `contrib doctor --skip-settings` and check section 1 by hand.

Both commands work on GitHub, not on your clone: `doctor` reads `.contrib-ai.yml` from the default branch, so push it there first. Fix what `doctor` reports and run it again until every line starts with `ok`.

In your branch protection or ruleset for the default branch, require the `contrib-ai/task` status and your own CI. This is what blocks a PR from someone who does not hold the task, or that touches files outside the task's allowed paths.

## 4. Write and validate tasks

A task is an issue with the `task` label. Anyone can propose one with the **Task proposal** form (label `task:proposed`); you validate it by replacing `task:proposed` with `task`. Tasks you write yourself can get `task` directly.

A good task fits in one PR and a few hours of agent work, and has these sections:

- `### Spec`: what to build.
- `### Acceptance criteria`: checkboxes a reviewer can tick.
- `### Verification`: one command that passes when the work is done.
- `### Allowed paths`: one glob per line (`src/**`, not `src/`: a bare directory matches nothing). The PR check refuses files outside them.
- `### Context`: links, dependencies on other tasks.

To create many tasks at once, write one Markdown file per task (first line `# <title>`, then at least `### Spec` and `### Acceptance criteria`; `README.md` is ignored) and run `contrib seed <dir> --dry-run`, then `contrib seed <dir>`. Issues whose title already exists (open or closed) are skipped; created issues get the `task` label, and the labels are created if missing. Examples: [`docs/seed-tasks/`](seed-tasks/).

Contributors then comment `/claim`, work on a fork, and open a PR with the metadata block; you review and merge as usual. The workflow is described for them in `AGENT.md`.

## 5. Upgrade

When the platform publishes a new release:

```sh
git -C ~/contrib-ai fetch --tags && git -C ~/contrib-ai checkout <new-tag> && npm ci --prefix ~/contrib-ai/tools/contrib
contrib init . --check            # lists missing and outdated files; exit 1 if any
contrib init . --ref <new-tag> --force
```

Review the diff before committing: `--force` replaces the callers, templates and `AGENT.md` with the new release's versions (your `.contrib-ai.yml` is kept). Read the release notes for new configuration keys, then run `contrib doctor`. `contrib init . --check` can also run in your CI to detect drift.

## 6. Uninstall

Delete the files listed in section 2 (or keep `.contrib-ai.yml` for later) and, if you want, the labels `task`, `task:proposed` and `contrib:claimed`. Remove `contrib-ai/task` from the required checks first, or open PRs will stay blocked. State comments already posted on issues stay as history; they do nothing once the workflows are gone. Open a PR removing your repository from `catalogue/repos.json` if it was listed.

## 7. Register in the catalogue

The catalogue (GitHub Pages of the platform) lists adopting projects and their contributions. To be listed, open a pull request on the platform adding `"<owner>/<repo>"` to [`catalogue/repos.json`](../catalogue/repos.json). It is a maintainer PR, not a task.

The list must be a JSON array of unique `owner/name` strings, sorted alphabetically (case-insensitive), for example:

```json
["acme/website", "codedutravail/codedutravail.tech"]
```

The platform's tests validate this file, so a malformed entry, a duplicate or an unsorted list fails the PR's `test` check before merge. The registry build (`contrib registry`) runs the same validation before any API call. Once merged, your project appears in the catalogue at the next registry build (daily at 03:17 UTC, and on each push to the platform's `main`).

## Limitations

- Only public repositories can be listed in the catalogue; the registry reads merged PRs with the platform's token.
- The scheduled sweep that frees expired reservations runs on GitHub's cron, which can be up to about an hour late.
- A first-time contributor's PR workflows wait for your approval (section 1), so the `contrib-ai/task` check of their first PR appears only after you approve. `/claim` and other commands are not affected.
