// Signed price table and cost computation, in integer micro-dollars.
// Prices are USD per million tokens, so tokens × price = micro-dollars.
import crypto from 'node:crypto';

const PRICE_KEYS = ['input', 'output', 'cache_write', 'cache_read'];
const DAY = 86400000;

/** JSON with object keys sorted recursively: the bytes that are signed. */
export function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

const signedPart = (t) => canonicalJson({ issued_at: t.issued_at, models: t.models });

/** Sign a table with an Ed25519 private key (PEM string or KeyObject). */
export function signPriceTable(table, privateKey) {
  const signature = crypto.sign(null, Buffer.from(signedPart(table)), privateKey).toString('base64');
  return { issued_at: table.issued_at, models: table.models, signature };
}

function validPrices(p) {
  return p && typeof p === 'object' && PRICE_KEYS.every((k) => typeof p[k] === 'number' && Number.isFinite(p[k]) && p[k] >= 0);
}

function validModel(m) {
  if (!validPrices(m)) return false;
  if (m.long_context === undefined) return true;
  const lc = m.long_context;
  return validPrices(lc) && Number.isSafeInteger(lc.above_input_tokens) && lc.above_input_tokens > 0;
}

/**
 * Check signature, age and shape. Returns { ok: true, table } or { ok: false, reason }.
 * Never throws.
 */
export function loadPriceTable(json, { publicKey, maxAgeDays = 30, now = Date.now() } = {}) {
  try {
    const t = typeof json === 'string' ? JSON.parse(json) : json;
    if (!t || typeof t !== 'object') return { ok: false, reason: 'price table missing' };
    if (!publicKey) return { ok: false, reason: 'no public key to check the price table' };
    // A non-numeric maximum age would make the age check always pass.
    if (!(maxAgeDays > 0)) return { ok: false, reason: 'maximum price table age must be a positive number of days' };
    if (typeof t.signature !== 'string') return { ok: false, reason: 'price table is not signed' };
    const good = crypto.verify(null, Buffer.from(signedPart(t)), publicKey, Buffer.from(t.signature, 'base64'));
    if (!good) return { ok: false, reason: 'bad price table signature' };
    const issued = Date.parse(t.issued_at);
    if (!Number.isFinite(issued)) return { ok: false, reason: 'invalid issued_at' };
    if (issued > now + DAY) return { ok: false, reason: 'price table issued in the future' };
    if (now - issued > maxAgeDays * DAY) return { ok: false, reason: `price table older than ${maxAgeDays} days` };
    if (!t.models || typeof t.models !== 'object') return { ok: false, reason: 'price table has no models' };
    for (const [id, m] of Object.entries(t.models)) {
      if (!validModel(m)) return { ok: false, reason: `invalid prices for model ${id}` };
    }
    return { ok: true, table: { issued_at: t.issued_at, models: t.models } };
  } catch (e) {
    return { ok: false, reason: `price table unreadable: ${e.message}` };
  }
}

function pricesFor(table, model, inputTokens) {
  const m = table?.models && Object.hasOwn(table.models, model) ? table.models[model] : null;
  if (!m) return null;
  return m.long_context && inputTokens > m.long_context.above_input_tokens ? m.long_context : m;
}

/** Highest price among every model price level (normal and long context). */
function maxLevel(m) {
  return m.long_context ? PRICE_KEYS.reduce((o, k) => ({ ...o, [k]: Math.max(m[k], m.long_context[k]) }), {}) : m;
}

/** Request fields that can add cost not priced per token: refused (fail closed). */
function unsupported(body) {
  if (Array.isArray(body.tools)) {
    const paid = body.tools.find((t) => t && t.type !== undefined && t.type !== 'custom' && t.type !== 'function');
    if (paid) return `unsupported tool type: ${paid.type}`;
  }
  for (const k of ['mcp_servers', 'container', 'web_search_options']) if (body[k] !== undefined) return `unsupported field: ${k}`;
  if (body.n !== undefined && body.n !== 1) return 'n > 1 is not supported';
  if (body.service_tier !== undefined && !['standard_only', 'default'].includes(body.service_tier)) return `unsupported service_tier: ${body.service_tier}`;
  return null;
}

/**
 * Worst-case cost of a request in micro-dollars.
 * Input is counted as one token per UTF-8 byte of the whole body (an upper bound),
 * at the highest input-side price; output as max_tokens at the output price.
 * Returns { ok: true, micros, maxTokens } or { ok: false, reason }.
 */
export function worstCaseCost(table, rawBody) {
  if (!table?.models) return { ok: false, reason: 'no price table' };
  let body;
  try { body = JSON.parse(typeof rawBody === 'string' ? rawBody : Buffer.from(rawBody).toString('utf8')); } catch { return { ok: false, reason: 'request body is not JSON' }; }
  if (!body || typeof body !== 'object') return { ok: false, reason: 'request body is not an object' };
  const m = typeof body.model === 'string' && Object.hasOwn(table.models, body.model) ? table.models[body.model] : null;
  if (!m) return { ok: false, reason: `unknown model: ${body.model}` };
  const maxTokens = body.max_tokens ?? body.max_completion_tokens;
  if (!Number.isSafeInteger(maxTokens) || maxTokens <= 0) return { ok: false, reason: 'max_tokens must be a positive integer' };
  const why = unsupported(body);
  if (why) return { ok: false, reason: why };
  const p = maxLevel(m);
  const inputTokens = Buffer.byteLength(typeof rawBody === 'string' ? rawBody : Buffer.from(rawBody));
  const inputPrice = Math.max(p.input, p.cache_write, p.cache_read);
  return { ok: true, micros: Math.ceil(inputTokens * inputPrice + maxTokens * p.output), maxTokens };
}

// A missing count is zero; a present one that is not a non-negative integer is malformed (NaN, refused below).
const n = (v) => (v === undefined || v === null ? 0 : Number.isSafeInteger(v) && v >= 0 ? v : NaN);

/**
 * Actual cost in micro-dollars from a provider `usage` object (Anthropic or OpenAI names).
 * Returns { ok: true, micros } or { ok: false, reason } (caller keeps the reservation).
 */
export function actualCost(table, model, usage) {
  if (!usage || typeof usage !== 'object') return { ok: false, reason: 'no usage' };
  let input, output, cacheWrite = 0, cacheRead = 0;
  if ('input_tokens' in usage || 'output_tokens' in usage) {
    input = n(usage.input_tokens); output = n(usage.output_tokens);
    cacheWrite = n(usage.cache_creation_input_tokens); cacheRead = n(usage.cache_read_input_tokens);
    const st = usage.server_tool_use;
    if (st && Object.values(st).some((v) => v)) return { ok: false, reason: 'server tool use is not priced' };
  } else if ('prompt_tokens' in usage || 'completion_tokens' in usage) {
    cacheRead = n(usage.prompt_tokens_details?.cached_tokens);
    input = Math.max(0, n(usage.prompt_tokens) - cacheRead); output = n(usage.completion_tokens);
  } else {
    return { ok: false, reason: 'unrecognised usage object' };
  }
  if (![input, output, cacheWrite, cacheRead].every(Number.isFinite)) return { ok: false, reason: 'invalid token count in usage' };
  const p = pricesFor(table, model, input + cacheWrite + cacheRead);
  if (!p) return { ok: false, reason: `unknown model: ${model}` };
  return { ok: true, micros: Math.ceil(input * p.input + output * p.output + cacheWrite * p.cache_write + cacheRead * p.cache_read) };
}
