// In-memory GitHub used by tests: implements only the endpoints the tools call.
import http from 'node:http';

/** Actions settings of a correctly set up repository; `settings` overrides one entry with another body or an HTTP status number. */
export const GOOD_SETTINGS = {
  permissions: { enabled: true, allowed_actions: 'all' },
  workflow: { default_workflow_permissions: 'read', can_approve_pull_request_reviews: false },
  'fork-pr-contributor-approval': { approval_policy: 'first_time_contributors' },
};

export function fakeGitHub({ repo = 'org/proj', config = null, description = 'demo', contents = {}, settings = {} } = {}) {
  let nextId = 1000;
  const db = { repos: new Map(), reviews: new Map(), reviewComments: new Map(), issues: new Map(), comments: [], statuses: [], checkRuns: [], workflowRuns: [], reactions: [], files: new Map(), pulls: new Map(), config,
    settings: { ...GOOD_SETTINGS, ...settings } };
  const bot = { login: 'github-actions[bot]', type: 'Bot' };

  const api = {
    db,
    addIssue(number, { labels = ['task'], body = '', state = 'open', title = `Task ${number}` } = {}) {
      db.issues.set(number, { number, title, labels: labels.map((name) => ({ name })), body, state });
    },
    comment(number, login, body, association = 'NONE') {
      const c = { id: nextId++, issue: number, user: { login, type: 'User' }, body, author_association: association, created_at: api.now || new Date().toISOString() };
      db.comments.push(c);
      return c;
    },
    addPull(number, { login, body, files = [], merged_at = null, state = 'open', updated_at = merged_at || '2026-12-01T00:00:00Z', sha = `sha${number}`, headRepo = null, headRef = null }) {
      const pr = { number, user: { login }, body, head: { sha, ...(headRepo ? { repo: { full_name: headRepo } } : {}), ...(headRef ? { label: headRef } : {}) }, merged_at, state, updated_at, html_url: `https://github.com/${repo}/pull/${number}` };
      db.pulls.set(number, pr); db.files.set(number, files);
      return pr;
    },
    /** Another repository (e.g. a fork): `parent` is the upstream full name. Refs map branch -> sha. */
    addRepo(fullName, { parent = null, refs = { main: 'base-sha' }, hidden = 0 } = {}) {
      const [owner] = fullName.split('/');
      db.repos.set(fullName, { full_name: fullName, owner: { login: owner }, default_branch: 'main', clone_url: `https://github.com/${fullName}.git`, html_url: `https://github.com/${fullName}`,
        ...(parent ? { fork: true, parent: { full_name: parent } } : {}), refs: new Map(Object.entries(refs)), hidden });
      return db.repos.get(fullName);
    },
    stateOf(number) { return db.comments.find((c) => c.issue === number && c.user.login === 'github-actions[bot]' && c.body.includes('contrib-ai:state')); },
  };

  api.actor = null;
  const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
  /** Fault injection: requests whose "METHOD path" matches one of these regexps get a 500. */
  api.failOn = [];
  api.fetch = async (url, { method = 'GET', body } = {}) => {
    const u = new URL(url); const p = u.pathname.replace(`/repos/${repo}`, ''); const b = body ? JSON.parse(body) : null;
    if (api.failOn.some((re) => re.test(`${method} ${p}`))) return json({ message: 'fake: injected failure' }, 500);
    let m;
    if ((m = u.pathname.match(/^\/repos\/([^/]+\/[^/]+)(\/forks|\/git\/refs|\/git\/ref\/heads\/.+)?$/)) && db.repos.has(m[1])) {
      const r = db.repos.get(m[1]), [, , sub = ''] = m;
      const pub = () => { const { refs, hidden, ...rest } = r; return rest; };
      if (method === 'GET' && !sub) { if (r.hidden > 0) { r.hidden--; return json({ message: 'Not Found' }, 404); } return json(pub()); }
      if (method === 'POST' && sub === '/forks') {
        if (api.forkError) return json({ message: 'Resource not accessible by personal access token' }, api.forkError);
        const login = api.actor?.login || 'anonymous';
        const existing = [...db.repos.values()].find((x) => x.parent?.full_name === m[1] && x.owner.login === login);
        const f = api.forkResult || existing || api.addRepo(`${login}/${m[1].split('/')[1]}`, { parent: m[1], refs: { main: 'old-sha' }, hidden: api.forkDelay || 0 });
        const { refs, hidden, ...rest } = f;
        return json(rest, 202);
      }
      if (method === 'GET' && sub.startsWith('/git/ref/heads/')) { const sha = r.refs.get(sub.slice(15)); return sha ? json({ ref: `refs/heads/${sub.slice(15)}`, object: { sha } }) : json({ message: 'Not Found' }, 404); }
      if (method === 'POST' && sub === '/git/refs') {
        if (api.refError) return json({ message: 'Resource not accessible by personal access token' }, api.refError);
        if (r.refs.has(b.ref.slice(11))) return json({ message: 'Reference already exists' }, 422);
        r.refs.set(b.ref.slice(11), b.sha); return json({ ref: b.ref, object: { sha: b.sha } }, 201);
      }
    }
    if ((m = p.match(/^\/compare\/([^.]+)\.\.\.([^:]+):(.+)$/)) && method === 'GET') {
      // Ahead when the fork branch differs from the upstream base (or as set in api.aheadBy).
      const fork = [...db.repos.values()].find((x) => x.owner.login === m[2] && x.parent?.full_name === repo);
      const head = fork?.refs.get(decodeURIComponent(m[3])), base = db.repos.get(repo)?.refs.get(m[1]);
      if (!head) return json({ message: 'Not Found' }, 404);
      return json({ ahead_by: api.aheadBy ?? (head === base ? 0 : 1) });
    }
    if (p === '/pulls' && method === 'POST') {
      const n = Math.max(0, ...db.issues.keys(), ...db.pulls.keys()) + 1;
      const pr = api.addPull(n, { login: api.actor?.login, body: b.body, headRef: b.head });
      Object.assign(pr, { title: b.title, base: { ref: b.base }, draft: b.draft, html_url: `https://github.com/${repo}/pull/${n}` });
      return json(pr, 201);
    }
    if ((m = p.match(/^\/pulls\/(\d+)$/)) && method === 'PATCH') { const x = db.pulls.get(+m[1]); Object.assign(x, b); return json(x); }
    if (method === 'GET' && p === '/search/issues') {
      const author = (u.searchParams.get('q').match(/author:(\S+)/) || [])[1];
      return json({ total_count: [...db.pulls.values()].filter((x) => x.merged_at && x.user.login === author).length, items: [] });
    }
    if (method === 'GET' && (m = p.match(/^\/actions\/permissions(?:\/(workflow|fork-pr-contributor-approval))?$/))) {
      const v = db.settings[m[1] || 'permissions'];
      return typeof v === 'number' ? json({ message: v === 403 ? 'Resource not accessible by integration' : 'Not Found' }, v) : json(v);
    }
    if (method === 'GET' && p === '/user') return json({ login: api.actor?.login || 'anonymous' });
    if (method === 'GET' && p === '') return json({ html_url: `https://github.com/${repo}`, full_name: repo, description, license: { spdx_id: 'Apache-2.0' }, language: 'JavaScript', created_at: '2026-12-01T00:00:00Z' });
    if (method === 'GET' && (m = p.match(/^\/contents\/(.+)$/)) && m[1] in contents) return json({ content: Buffer.from(contents[m[1]]).toString('base64') });
    if (method === 'GET' && p === '/contents/.contrib-ai.yml') return db.config ? json({ content: Buffer.from(db.config).toString('base64') }) : json({ message: 'Not Found' }, 404);
    if (method === 'GET' && p.startsWith('/contents/')) return json({ message: 'Not Found' }, 404);
    if (p === '/issues') {
      const labels = (u.searchParams.get('labels') || '').split(',').filter(Boolean);
      const st = u.searchParams.get('state') || 'open';
      if (method === 'POST') { const n = Math.max(0, ...db.issues.keys(), ...db.pulls.keys()) + 1; db.issues.set(n, { number: n, title: b.title, body: b.body, state: 'open', labels: (b.labels || []).map((name) => ({ name })) }); return json(db.issues.get(n), 201); }
      return json([...db.issues.values()].filter((i) => (st === 'all' || i.state === st) && labels.every((l) => i.labels.some((x) => x.name === l))));
    }
    if ((m = p.match(/^\/issues\/(\d+)$/)) && method === 'GET') { const i = db.issues.get(+m[1]) || db.pulls.get(+m[1]); return i ? json(i.head ? { ...i, pull_request: {} } : i) : json({ message: 'Not Found' }, 404); }
    if ((m = p.match(/^\/issues\/(\d+)\/comments$/))) {
      if (method === 'GET') return db.issues.has(+m[1]) || db.pulls.has(+m[1]) || db.comments.some((c) => c.issue === +m[1]) ? json(db.comments.filter((c) => c.issue === +m[1])) : json({ message: 'Not Found' }, 404);
      const c = { id: nextId++, issue: +m[1], user: api.actor || bot, body: b.body, author_association: 'NONE', created_at: api.now || new Date().toISOString() }; db.comments.push(c); return json(c, 201);
    }
    if ((m = p.match(/^\/issues\/comments\/(\d+)$/)) && method === 'PATCH') { const c = db.comments.find((x) => x.id === +m[1]); c.body = b.body; return json(c); }
    if ((m = p.match(/^\/issues\/comments\/(\d+)\/reactions$/))) { db.reactions.push({ id: +m[1], content: b.content }); return json({}, 201); }
    if ((m = p.match(/^\/issues\/(\d+)\/labels$/))) { const i = db.issues.get(+m[1]); for (const name of b.labels) if (!i.labels.some((l) => l.name === name)) i.labels.push({ name }); return json(i.labels); }
    if ((m = p.match(/^\/issues\/(\d+)\/labels\/(.+)$/)) && method === 'DELETE') { const i = db.issues.get(+m[1]); i.labels = i.labels.filter((l) => l.name !== decodeURIComponent(m[2])); return new Response(null, { status: 204 }); }
    if (p === '/labels') { db.labels ||= []; if (method === 'POST') { db.labels.push(b); return json(b, 201); } return json(db.labels); }
    if ((m = p.match(/^\/pulls\/(\d+)$/)) && method === 'GET') { const x = db.pulls.get(+m[1]); return x ? json(x) : json({ message: 'Not Found' }, 404); }
    if ((m = p.match(/^\/pulls\/(\d+)\/reviews$/))) return json(db.reviews.get(+m[1]) || []);
    if ((m = p.match(/^\/pulls\/(\d+)\/comments$/))) return json(db.reviewComments.get(+m[1]) || []);
    if ((m = p.match(/^\/pulls\/(\d+)\/comments\/(\d+)\/replies$/)) && method === 'POST') {
      const list = db.reviewComments.get(+m[1]) || [], root = list.find((x) => x.id === +m[2]);
      if (!root) return json({ message: 'Not Found' }, 404);
      const c = { id: nextId++, in_reply_to_id: root.id, path: root.path, line: root.line, user: api.actor || bot, body: b.body, created_at: api.now || new Date().toISOString() };
      db.reviewComments.set(+m[1], [...list, c]); return json(c, 201);
    }
    if ((m = p.match(/^\/pulls\/(\d+)\/files$/))) return json((db.files.get(+m[1]) || []).map((f) => (typeof f === 'string' ? { filename: f } : f)));
    if (p === '/pulls') {
      const st = u.searchParams.get('state');
      const head = u.searchParams.get('head');
      let list = [...db.pulls.values()].filter((x) => x.state === st && (!head || x.head.label === head));
      if (u.searchParams.get('sort') === 'updated') list.sort((a, b) => (b.updated_at || '').localeCompare(a.updated_at || ''));
      const size = +(u.searchParams.get('per_page') || 30), page = +(u.searchParams.get('page') || 1);
      api.pullPagesRead = (api.pullPagesRead || 0) + 1;
      const next = page * size < list.length ? new URL(url) : null;
      if (next) next.searchParams.set('page', page + 1);
      return new Response(JSON.stringify(list.slice((page - 1) * size, page * size)), { status: 200, headers: { 'content-type': 'application/json', ...(next ? { link: `<${next}>; rel="next"` } : {}) } });
    }
    if ((m = p.match(/^\/commits\/([^/]+)\/status$/))) {
      const latest = new Map(); // combined status: latest state per context
      for (const st of db.statuses.filter((x) => x.sha === m[1])) latest.set(st.context, st);
      return json({ sha: m[1], statuses: [...latest.values()] });
    }
    if ((m = p.match(/^\/commits\/([^/]+)\/check-runs$/))) { const runs = db.checkRuns.filter((x) => x.head_sha === m[1]); return json({ total_count: runs.length, check_runs: runs }); }
    if (method === 'GET' && p === '/actions/runs') { const runs = db.workflowRuns.filter((x) => x.head_sha === u.searchParams.get('head_sha')); return json({ total_count: runs.length, workflow_runs: runs }); }
    if ((m = p.match(/^\/statuses\/(.+)$/))) { db.statuses.push({ sha: m[1], ...b }); return json({}, 201); }
    return json({ message: `fake: unhandled ${method} ${p}` }, 500);
  };
  /** Answer only for this repository's own paths; used by fakeHub. */
  api.owns = (url) => { const p = new URL(url).pathname; return p === `/repos/${repo}` || p.startsWith(`/repos/${repo}/`); };
  /** Serve the fake over HTTP on 127.0.0.1, for processes started by tests (CLI, MCP server). */
  api.serve = async () => {
    api.requests = [];
    const server = http.createServer(async (req, res) => {
      const chunks = [];
      for await (const c of req) chunks.push(c);
      const body = chunks.length ? Buffer.concat(chunks).toString('utf8') : undefined;
      api.requests.push({ method: req.method, url: req.url, authorization: req.headers.authorization || null });
      const r = await api.fetch(`http://${req.headers.host}${req.url}`, { method: req.method, body });
      res.writeHead(r.status, Object.fromEntries(r.headers));
      res.end(Buffer.from(await r.arrayBuffer()));
    });
    await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
    return { url: `http://127.0.0.1:${server.address().port}`, close: () => new Promise((ok) => { server.closeAllConnections(); server.close(ok); }) };
  };
  return api;
}

/** Several fake repositories behind one API: routes /repos/owner/name/... to the matching fake, 404 for unknown repositories. */
export function fakeHub(...fakes) {
  return async (url, opts) => {
    const f = fakes.find((x) => x.owns(url));
    if (f) return f.fetch(url, opts);
    if (new URL(url).pathname.startsWith('/repos/')) return new Response(JSON.stringify({ message: 'Not Found' }), { status: 404, headers: { 'content-type': 'application/json' } });
    return fakes[0].fetch(url, opts);
  };
}
