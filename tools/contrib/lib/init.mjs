// `contrib init`: pure planning of the files that install contrib-ai in another repository.
// Disk I/O (reading templates and the target directory, writing files) lives in bin/contrib.mjs.

/** Repository that hosts the platform (reusable workflows, tools, MCP server). Change it here only. */
export const PLATFORM_REPO = 'arnaudsourioux/participate.ai';

/** The project's own configuration: created when missing, never overwritten, never reported as drift. */
export const CONFIG_PATH = '.contrib-ai.yml';

/** Template file (relative to tools/contrib/templates/) -> path in the adopting repository. */
export const TEMPLATES = [
  { src: 'contrib-ai.yml', dest: CONFIG_PATH },
  { src: 'workflows/contrib-commands.yml', dest: '.github/workflows/contrib-commands.yml' },
  { src: 'workflows/contrib-pr.yml', dest: '.github/workflows/contrib-pr.yml' },
  { src: 'workflows/contrib-pr-check.yml', dest: '.github/workflows/contrib-pr-check.yml' },
  { src: 'workflows/contrib-sweep.yml', dest: '.github/workflows/contrib-sweep.yml' },
  { src: 'ISSUE_TEMPLATE/task.yml', dest: '.github/ISSUE_TEMPLATE/task.yml' },
  { src: 'ISSUE_TEMPLATE/config.yml', dest: '.github/ISSUE_TEMPLATE/config.yml' },
  { src: 'pull_request_template.md', dest: '.github/pull_request_template.md' },
  { src: 'AGENT.md', dest: 'AGENT.md' },
];

export const USAGE = `usage: contrib <command>
  contrib init [dir] [--ref <vX.Y.Z|sha>] [--repo owner/name] [--force] [--check]
                                    install contrib-ai in a repository (default dir: .); --check writes nothing, exit 1 on drift
  contrib issue <number>            process commands on one task issue
  contrib sweep                     all open tasks + open PRs (scheduled safety net)
  contrib pr                        handle the PR event in $GITHUB_EVENT_PATH (workflow_run or pull_request_target)
  contrib registry <out-dir> [repos.json] [--previous <path-or-https-url>]   write registry.json; incremental with --previous
  contrib doctor [--skip-settings]  check .contrib-ai.yml, labels and the Actions settings (admin token; --skip-settings
                                    leaves those out); exit 1 if a check fails
  contrib labels                    create the labels task, task:proposed, contrib:claimed
  contrib seed <dir> [--dry-run]    create one \`task\` issue per <dir>/*.md not already present (by title)
  contrib help                      this message (also --help)
All commands except init and help read the repository from $GITHUB_REPOSITORY (owner/name) and the token from $GITHUB_TOKEN.`;

export const NEXT_STEPS = `Next steps:
  1. Review the files, commit and push them (AGENT.md and .contrib-ai.yml are yours to edit).
  2. GITHUB_REPOSITORY=<owner>/<repo> GITHUB_TOKEN=... contrib labels    create the task labels
  3. GITHUB_REPOSITORY=<owner>/<repo> GITHUB_TOKEN=... contrib doctor    check the configuration, labels and Actions settings
  4. Create task issues (issue form "Task proposal", or contrib seed <dir>) and label them \`task\`.
  5. Register the repository in the catalogue (repos.json in ${PLATFORM_REPO}).`;

const REPO_RE = /^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/;

/** Accept only pinned refs: a release tag vX.Y.Z or a full 40-character commit SHA. Branches are refused. */
export function parseRef(ref) {
  if (typeof ref !== 'string' || !(/^v\d+\.\d+\.\d+$/.test(ref) || /^[0-9a-f]{40}$/.test(ref))) {
    throw new Error(`--ref must be a release tag vX.Y.Z or a 40-character commit SHA (got "${ref}"); branch names are refused so callers stay pinned`);
  }
  return ref;
}

export const defaultRef = (version) => parseRef(`v${version}`);

export function parseRepo(repo) {
  if (!REPO_RE.test(repo || '')) throw new Error(`repository must be owner/name (got "${repo}")`);
  return repo;
}

/** Parse `init` arguments (after the command name). Unknown flags are refused. */
export function parseInitArgs(args) {
  const out = { dir: '.', ref: null, repo: null, force: false, check: false };
  const value = (i, flag) => {
    if (args[i + 1] === undefined || args[i + 1].startsWith('--')) throw new Error(`${flag} needs a value`);
    return args[i + 1];
  };
  let dirSet = false;
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--force') out.force = true;
    else if (a === '--check') out.check = true;
    else if (a === '--ref') out.ref = parseRef(value(i++, a));
    else if (a === '--repo') out.repo = parseRepo(value(i++, a));
    else if (a.startsWith('--') || dirSet) throw new Error(`unexpected argument "${a}"`);
    else { out.dir = a; dirSet = true; }
  }
  return out;
}

/** owner/name of the `origin` remote in a .git/config text, for github.com URLs only; null otherwise. */
export function repoFromGitConfig(text = '') {
  const section = text.split(/^\[/m).find((s) => /^remote\s+"origin"\]/.test(s));
  const url = section?.match(/^\s*url\s*=\s*(\S+)/m)?.[1];
  const m = url?.match(/^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([^/]+\/[^/]+?)(?:\.git)?\/?$/);
  return m && REPO_RE.test(m[1]) ? m[1] : null;
}

/** Fill {{PLATFORM_REPO}}, {{REF}} and {{REPO}}. Refuses a template with any other placeholder. */
export function render(text, vars) {
  return text.replace(/\{\{(\w+)\}\}/g, (_, k) => {
    if (!(k in vars)) throw new Error(`unknown template placeholder {{${k}}}`);
    return vars[k];
  });
}

/**
 * Decide what to do with each file.
 * files: [{ path, content }] rendered templates; existing: { [path]: content } for files present in the target.
 * Returns [{ path, action, content }] with action one of:
 *   create (missing), unchanged (identical), differs (kept; listed), overwrite (differs and --force),
 *   kept (the project's .contrib-ai.yml, which is never overwritten).
 */
export function planInit(files, existing, { force = false } = {}) {
  return files.map(({ path, content }) => {
    const cur = existing[path];
    let action;
    if (cur === undefined) action = 'create';
    else if (cur === content) action = 'unchanged';
    else if (path === CONFIG_PATH) action = 'kept';
    else action = force ? 'overwrite' : 'differs';
    return { path, action, content };
  });
}

/** Files to write (none under --check) and whether the target has drifted (missing or outdated files). */
export function summarize(plan, { check = false } = {}) {
  const write = check ? [] : plan.filter((p) => p.action === 'create' || p.action === 'overwrite');
  const drift = plan.some((p) => p.action === 'create' || p.action === 'differs' || (check && p.action === 'overwrite'));
  const label = { create: check ? 'missing' : 'create', unchanged: 'ok', differs: check ? 'outdated' : 'differs (kept, use --force)', overwrite: check ? 'outdated' : 'overwrite', kept: 'kept (project configuration)' };
  const lines = plan.map((p) => `${label[p.action]}: ${p.path}`);
  return { write, drift, lines };
}
