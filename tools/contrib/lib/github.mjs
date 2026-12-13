// Minimal GitHub REST client (Node 20+ fetch). No dependency.
import { STATE_MARKER, decodeState, emptyState, renderState, LABEL_CLAIMED, LABEL_TASK } from './core.mjs';

export function client({ token = process.env.GITHUB_TOKEN, api = process.env.GITHUB_API_URL || 'https://api.github.com', fetchImpl = fetch } = {}) {
  async function req(method, path, body) {
    const res = await fetchImpl(path.startsWith('http') ? path : api + path, {
      method,
      headers: { accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28', 'user-agent': 'contrib-ai', ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body ? { 'content-type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (res.status === 204) return null;
    const data = await res.json().catch(() => null);
    if (!res.ok) throw Object.assign(new Error(`GitHub ${method} ${path} -> ${res.status} ${data?.message || ''}`), { status: res.status });
    return { data, link: res.headers.get('link') };
  }
  async function all(path) {
    const out = [];
    let url = path + (path.includes('?') ? '&' : '?') + 'per_page=100';
    while (url) {
      const { data, link } = await req('GET', url);
      out.push(...(Array.isArray(data) ? data : data.items || []));
      url = (link?.match(/<([^>]+)>;\s*rel="next"/) || [])[1];
    }
    return out;
  }
  /** Pages of a list endpoint, one array per page; stop early by breaking out of the loop. */
  async function* pages(path) {
    let url = path + (path.includes('?') ? '&' : '?') + 'per_page=100';
    while (url) {
      const { data, link } = await req('GET', url);
      yield Array.isArray(data) ? data : data.items || [];
      url = (link?.match(/<([^>]+)>;\s*rel="next"/) || [])[1];
    }
  }
  return { req, all, pages, get: async (p) => (await req('GET', p)).data };
}

export const isBot = (c) => c.user?.type === 'Bot' || /\[bot\]$/.test(c.user?.login || '');
/** Only comments by the workflow's own account can carry state or verdicts (others could forge them). */
export const BOT_LOGIN = process.env.CONTRIB_BOT_LOGIN || 'github-actions[bot]';
export const isPlatform = (c) => c.user?.login === BOT_LOGIN;

/** Load issue state: finds the bot state comment (created lazily). */
export async function loadState(gh, repo, number) {
  const comments = await gh.all(`/repos/${repo}/issues/${number}/comments`);
  const holder = comments.find((c) => isPlatform(c) && c.body?.includes(STATE_MARKER));
  return { comments, stateComment: holder || null, state: (holder && decodeState(holder.body)) || emptyState() };
}

export async function saveState(gh, repo, number, stateComment, state) {
  const body = renderState(state);
  if (stateComment) {
    if (stateComment.body === body) return stateComment;
    return (await gh.req('PATCH', `/repos/${repo}/issues/comments/${stateComment.id}`, { body })).data;
  }
  return (await gh.req('POST', `/repos/${repo}/issues/${number}/comments`, { body })).data;
}

export async function setClaimedLabel(gh, repo, number, claimed, labels) {
  const has = labels.some((l) => (l.name || l) === LABEL_CLAIMED);
  if (claimed && !has) await gh.req('POST', `/repos/${repo}/issues/${number}/labels`, { labels: [LABEL_CLAIMED] });
  if (!claimed && has) await gh.req('DELETE', `/repos/${repo}/issues/${number}/labels/${encodeURIComponent(LABEL_CLAIMED)}`).catch(() => {});
}

export const openTasks = (gh, repo) => gh.all(`/repos/${repo}/issues?state=open&labels=${LABEL_TASK}`).then((xs) => xs.filter((i) => !i.pull_request));

export async function readConfig(gh, repo, ref) {
  try {
    const f = await gh.get(`/repos/${repo}/contents/.contrib-ai.yml${ref ? `?ref=${ref}` : ''}`);
    return Buffer.from(f.content, 'base64').toString('utf8');
  } catch { return null; }
}
