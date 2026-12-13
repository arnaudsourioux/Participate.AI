// Local HTTP proxy for the Anthropic Messages API that enforces the budget:
// reserve the worst case before forwarding, settle the actual cost after.
// Anything uncertain (no usage, upstream error, cut stream) settles the full reservation.
import http from 'node:http';
import crypto from 'node:crypto';
import { worstCaseCost, actualCost } from './prices.mjs';

const MAX_BODY = 32 * 1024 * 1024;
const FORWARD_HEADERS = ['content-type', 'anthropic-version', 'anthropic-beta', 'accept'];
const DROP_RESPONSE_HEADERS = new Set(['content-encoding', 'content-length', 'transfer-encoding', 'connection', 'keep-alive']);

function sendError(res, status, type, message) {
  if (res.headersSent) return res.destroy();
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ type: 'error', error: { type, message } }));
}

/** Token sent by the agent, as `x-api-key` or `Authorization: Bearer`; null when neither is present. */
function clientTokenOf(req) {
  if (typeof req.headers['x-api-key'] === 'string') return req.headers['x-api-key'];
  const m = /^Bearer (.+)$/.exec(req.headers.authorization || '');
  return m ? m[1] : null;
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_BODY) { reject(Object.assign(new Error('request body too large'), { status: 413 })); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

/** Collect usage from Anthropic SSE events (message_start, then cumulative message_delta). */
function sseUsageTracker() {
  let buf = '';
  let usage = null;
  let stopped = false;
  let model = null;
  const onEvent = (data) => {
    let e;
    try { e = JSON.parse(data); } catch { return; }
    if (e.type === 'message_start' && e.message) { usage = { ...(e.message.usage || {}) }; model = e.message.model; }
    else if (e.type === 'message_delta' && e.usage && usage) Object.assign(usage, e.usage);
    else if (e.type === 'message_stop') stopped = true;
  };
  return {
    push(text) {
      buf += text;
      let i;
      while ((i = buf.indexOf('\n\n')) >= 0) {
        const block = buf.slice(0, i); buf = buf.slice(i + 2);
        const data = block.split('\n').filter((l) => l.startsWith('data:')).map((l) => l.slice(5).trimStart()).join('\n');
        if (data) onEvent(data);
      }
    },
    result: () => ({ usage, stopped, model }),
  };
}

/**
 * @param {object} o
 * @param {object} o.ledger   from openLedger()
 * @param {object} o.table    from loadPriceTable().table
 * @param {string} o.apiKey   real provider key (never sent back, never logged)
 * @param {string} o.clientToken local secret every request must carry (never forwarded, never logged)
 * @param {string} [o.upstream] base URL, default https://api.anthropic.com
 * @param {(msg: string) => void} [o.log]
 */
export function createProxy({ ledger, table, apiKey, clientToken, upstream = 'https://api.anthropic.com', log = () => {} }) {
  if (!apiKey) throw new Error('no upstream API key');
  if (!clientToken) throw new Error('no client token');
  const expected = Buffer.from(clientToken, 'utf8');
  // Constant-time on content; the length check may leak the length, which is not secret (43 characters by default).
  const authorized = (req) => {
    const t = clientTokenOf(req);
    if (t === null) return false;
    const got = Buffer.from(t, 'utf8');
    return got.length === expected.length && crypto.timingSafeEqual(got, expected);
  };
  const base = upstream.replace(/\/+$/, '');

  async function forward(req, body) {
    const headers = { 'x-api-key': apiKey };
    for (const h of FORWARD_HEADERS) if (req.headers[h]) headers[h] = req.headers[h];
    return fetch(base + req.url.split('?')[0], { method: 'POST', headers, body, signal: req.abort.signal });
  }

  function copyHead(res, up) {
    const headers = {};
    up.headers.forEach((v, k) => { if (!DROP_RESPONSE_HEADERS.has(k)) headers[k] = v; });
    res.writeHead(up.status, headers);
  }

  async function messages(req, res, body) {
    const worst = worstCaseCost(table, body);
    if (!worst.ok) return sendError(res, 400, 'invalid_request_error', `budget proxy: ${worst.reason}`);
    const id = crypto.randomUUID();
    const r = ledger.reserve(id, worst.micros / 1e6);
    if (!r.ok) return sendError(res, 402, 'budget_exceeded', `budget proxy: ${r.reason}`);
    const parsed = JSON.parse(body.toString('utf8'));
    let settled = false;
    const settle = (micros, why) => {
      if (settled) return;
      settled = true;
      const s = ledger.settle(id, micros / 1e6);
      if (!s.ok) log(`settle ${id} failed: ${s.reason}`);
      if (s.breached) log(`settle ${id}: actual cost above reservation, ledger blocked`);
      if (why) log(`request ${id}: full reservation kept (${why})`);
    };
    const keepAll = (why) => settle(worst.micros, why);
    res.on('close', () => { if (!settled) { req.abort.abort(); keepAll('client closed'); } });

    let up;
    try { up = await forward(req, body); } catch (e) { keepAll(`upstream unreachable: ${e.message}`); return sendError(res, 502, 'api_error', 'budget proxy: upstream unreachable'); }
    copyHead(res, up);
    if (!up.ok || !up.body) {
      res.end(Buffer.from(await up.arrayBuffer().catch(() => new ArrayBuffer(0))));
      return keepAll(`upstream status ${up.status}`);
    }
    const streaming = parsed.stream === true || (up.headers.get('content-type') || '').includes('text/event-stream');
    const tracker = streaming ? sseUsageTracker() : null;
    const chunks = [];
    const decoder = new TextDecoder();
    try {
      for await (const chunk of up.body) {
        if (tracker) tracker.push(decoder.decode(chunk, { stream: true })); else chunks.push(chunk);
        if (!res.write(chunk)) await new Promise((ok) => res.once('drain', ok));
      }
    } catch (e) {
      keepAll(`upstream stream cut: ${e.message}`);
      return res.destroy();
    }
    res.end();
    let usage = null;
    let model = parsed.model;
    if (tracker) {
      const t = tracker.result();
      if (!t.stopped) return keepAll('stream ended without message_stop');
      usage = t.usage; model = t.model || model;
    } else {
      try { const j = JSON.parse(Buffer.concat(chunks).toString('utf8')); usage = j.usage; model = j.model || model; } catch { return keepAll('unreadable response'); }
    }
    // Price with the requested model: a provider-side alias must not change the price.
    const a = actualCost(table, parsed.model, usage);
    if (!a.ok) return keepAll(a.reason);
    if (model !== parsed.model) log(`request ${id}: upstream answered with model ${model}`);
    settle(a.micros);
  }

  async function countTokens(req, res, body) {
    let up;
    try { up = await forward(req, body); } catch { return sendError(res, 502, 'api_error', 'budget proxy: upstream unreachable'); }
    copyHead(res, up);
    res.end(Buffer.from(await up.arrayBuffer()));
  }

  return http.createServer(async (req, res) => {
    req.abort = new AbortController();
    const path = req.url.split('?')[0];
    try {
      // Checked before routing and before reading the body: an unauthenticated request reserves nothing.
      if (!authorized(req)) return sendError(res, 401, 'authentication_error', 'budget proxy: missing or invalid client token');
      if (req.method === 'GET' && path === '/budget') {
        res.writeHead(200, { 'content-type': 'application/json' });
        const { reason, ...s } = ledger.status();
        return res.end(JSON.stringify(s));
      }
      if (req.method !== 'POST' || (path !== '/v1/messages' && path !== '/v1/messages/count_tokens')) {
        return sendError(res, 403, 'permission_error', 'budget proxy: route not allowed');
      }
      const body = await readBody(req);
      if (path === '/v1/messages') await messages(req, res, body); else await countTokens(req, res, body);
    } catch (e) {
      sendError(res, e.status || 500, 'api_error', `budget proxy: ${e.status ? e.message : 'internal error'}`);
      if (!e.status) log(`internal error: ${e.message}`);
    }
  });
}
