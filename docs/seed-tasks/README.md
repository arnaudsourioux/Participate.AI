# Seed tasks

First tasks of this repository (dogfooding). One file per task: `# Title`, then the same `### ...` sections as the task form.
A maintainer creates them as `task` issues with:

```sh
GITHUB_REPOSITORY=<owner>/<repo> GITHUB_TOKEN=$(gh auth token) node tools/contrib/bin/contrib.mjs seed docs/seed-tasks --dry-run
GITHUB_REPOSITORY=<owner>/<repo> GITHUB_TOKEN=$(gh auth token) node tools/contrib/bin/contrib.mjs seed docs/seed-tasks
```
Existing issues with the same title (open or closed) are skipped, so the command can be re-run.
