// Fork and branch preparation for contributors (MCP `start_work`, reused by `open_pr`).
// Never runs git and never pushes: it only uses the REST API with the contributor's token.

const same = (a, b) => a?.toLowerCase() === b.toLowerCase();

/** Scope hint for a 403/404 from GitHub; other errors pass through unchanged. */
export function permissionError(e, what) {
  if (e.status !== 403 && e.status !== 404) return e;
  const err = new Error(`${e.message}. Your token cannot ${what}: it needs the \`public_repo\` scope (classic token; \`repo\` for a private repository) or, for a fine-grained token, Contents read and write on your repositories.`);
  err.status = e.status;
  return err;
}

/**
 * Find the contributor's fork of `upstream`, creating it if needed. POST /forks returns an existing
 * fork under whatever name it has now, so its full_name is used as is (forks can be renamed), and its
 * parent must be the upstream (fail closed otherwise). Waits, with bounded polls, until the fork exists.
 */
export async function findOrCreateFork(gh, upstream, { login, sleep, pollMs, pollMax }) {
  const up = await gh.get(`/repos/${upstream}`);
  if (same(up.owner.login, login)) throw new Error(`You own ${up.full_name}: GitHub cannot fork a repository into its owner's account. Work on a branch of ${up.full_name} directly, or use another account.`);
  let fork;
  try { fork = (await gh.req('POST', `/repos/${upstream}/forks`, {})).data; } catch (e) { throw permissionError(e, `fork ${upstream}`); }
  if (!same(fork.parent?.full_name, up.full_name)) throw new Error(`GitHub returned ${fork.full_name} as your fork, but its parent is ${fork.parent?.full_name || 'missing'}, not ${up.full_name}. Refusing to use it.`);
  if (!safeRepoName(fork.full_name)) throw new Error(`GitHub returned an unexpected fork name ${JSON.stringify(fork.full_name)}. Refusing to use it.`);
  if (!same(fork.owner.login, login)) throw new Error(`GitHub returned ${fork.full_name} as your fork, but it is not owned by ${login}. Refusing to use it.`);
  for (let i = 0; ; i++) {
    try { await gh.get(`/repos/${fork.full_name}`); break; } catch (e) {
      if (e.status !== 404) throw e;
      if (i >= pollMax) throw new Error(`The fork ${fork.full_name} is still being created by GitHub. Call again in a minute.`);
      await sleep(pollMs);
    }
  }
  return { upstream: up, fork };
}

/** Create `branch` on the fork at `sha` unless it already exists (an existing branch is never moved). */
export async function ensureBranch(gh, forkName, branch, sha) {
  try {
    const ref = await gh.get(`/repos/${forkName}/git/ref/heads/${branch}`);
    return { created: false, sha: ref.object.sha };
  } catch (e) { if (e.status !== 404) throw e; }
  try { await gh.req('POST', `/repos/${forkName}/git/refs`, { ref: `refs/heads/${branch}`, sha }); } catch (e) { throw permissionError(e, `create a branch on ${forkName}`); }
  return { created: true, sha };
}

const SAFE_NAME = /^[\w.][\w.-]*\/[\w.][\w.-]*$/;
const SAFE_URL = /^https:\/\/[\w.-]+(:\d+)?\/[\w.][\w.-]*\/[\w.][\w.-]*\.git$/;
const SAFE_BRANCH = /^task-\d+$/;

/**
 * Local git commands for the contributor. URLs and the directory come from GitHub, so they are
 * checked before going into a shell line (fail closed): no leading `-`, no spaces or shell characters.
 */
export function gitCommands({ forkUrl, upstreamUrl, branch, dir }) {
  for (const [what, v, re] of [['fork URL', forkUrl, SAFE_URL], ['upstream URL', upstreamUrl, SAFE_URL], ['branch', branch, SAFE_BRANCH]]) {
    if (typeof v !== 'string' || !re.test(v)) throw new Error(`Refusing to build git commands: unexpected ${what} ${JSON.stringify(v)}.`);
  }
  if (typeof dir !== 'string' || !SAFE_NAME.test(`x/${dir}`) || /^\.+$/.test(dir)) throw new Error(`Refusing to build git commands: unexpected directory ${JSON.stringify(dir)}.`);
  return {
    new_clone: [`git clone --branch ${branch} -- ${forkUrl} ${dir}`, `cd ${dir}`, `git remote add upstream ${upstreamUrl}`],
    existing_clone: [`git fetch ${forkUrl} ${branch}`, `git checkout -B ${branch} FETCH_HEAD`],
    push: `git push ${forkUrl} ${branch}`,
  };
}

/** True when `name` is a plain owner/name (letters, digits, `_`, `.`, `-`, not starting with `-`). */
export const safeRepoName = (name) => typeof name === 'string' && SAFE_NAME.test(name);
