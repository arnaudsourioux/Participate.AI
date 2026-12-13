// Documentation checks as pure functions. The caller supplies file contents and
// an `exists` function, so tests need no disk; external links take an injected fetch.
import path from 'node:path/posix';
import { anchors, links } from './markdown.mjs';

const SCHEME = /^[a-z][a-z0-9+.-]*:/i;

/** Split "a/b.md#x" into { file, anchor }; decodes %20 and friends. Null when malformed. */
export function splitTarget(target) {
  const i = target.indexOf('#');
  const raw = i < 0 ? target : target.slice(0, i);
  try {
    return { file: decodeURIComponent(raw.split('?')[0]), anchor: i < 0 ? null : decodeURIComponent(target.slice(i + 1)) };
  } catch {
    return null;
  }
}

/**
 * Check relative links and anchors.
 * docs: { [repoPath]: markdownText } for every Markdown file to check (and anchor source).
 * exists(repoPath) -> 'file' | 'dir' | null for any repository path.
 * Returns { errors: [{ file, line, message }], external: [{ file, line, url }] }.
 */
export function checkLinks(docs, exists) {
  const errors = [];
  const external = [];
  const anchorCache = new Map();
  const anchorsOf = (p) => {
    if (!anchorCache.has(p)) anchorCache.set(p, anchors(docs[p]));
    return anchorCache.get(p);
  };
  for (const [file, md] of Object.entries(docs)) {
    for (const { line, target } of links(md)) {
      const err = (message) => errors.push({ file, line, message });
      if (/^https?:\/\//i.test(target)) { external.push({ file, line, url: target }); continue; }
      if (SCHEME.test(target) || target.startsWith('//')) continue; // mailto:, claude://, protocol-relative
      const t = splitTarget(target);
      if (!t) { err(`malformed link "${target}"`); continue; }
      const dest = t.file === '' ? file : path.normalize(t.file.startsWith('/') ? t.file.slice(1) : path.join(path.dirname(file), t.file)).replace(/(.)\/$/, '$1');
      if (dest === '..' || dest.startsWith('../')) { err(`link "${target}" leaves the repository`); continue; }
      const kind = t.file === '' ? 'file' : exists(dest);
      if (!kind) { err(`broken link "${target}": ${dest} does not exist`); continue; }
      if (t.anchor === null || t.anchor === '') continue;
      if (kind !== 'file' || !(dest in docs)) {
        if (/\.md$/i.test(dest)) err(`cannot check anchor "#${t.anchor}": ${dest} is not in the checked files`);
        else if (!/^L\d+(-L\d+)?$/.test(t.anchor)) err(`anchor "#${t.anchor}" on a non-Markdown target ${dest}`);
        continue;
      }
      if (!anchorsOf(dest).has(t.anchor.toLowerCase())) err(`missing anchor "#${t.anchor}" in ${dest}`);
    }
  }
  return { errors, external };
}

// ---- code/docs consistency ------------------------------------------------

/** MCP tool names registered with server.registerTool('name', ...). */
export const mcpTools = (src) => [...src.matchAll(/\bregisterTool\(\s*['"]([a-z0-9_]+)['"]/g)].map((m) => m[1]);

/** CLI subcommands dispatched as cmd === 'name'. */
export const cliCommands = (src) => [...new Set([...src.matchAll(/\bcmd\s*===\s*['"]([a-z0-9-]+)['"]/g)].map((m) => m[1]))];

/** Environment variables read as env.NAME or process.env.NAME with the given prefix. */
export const envVars = (src, prefix) =>
  [...new Set([...src.matchAll(/\b(?:process\.)?env(?:\.|\[['"])([A-Z][A-Z0-9_]*)/g)].map((m) => m[1]).filter((v) => v.startsWith(prefix)))].sort();

/** Dotted config keys from a defaults object: top-level scalars and one level of sections. */
export function configKeys(defaults) {
  return Object.entries(defaults).flatMap(([k, v]) =>
    v && typeof v === 'object' && !Array.isArray(v) ? Object.keys(v).map((s) => `${k}.${s}`) : [k]);
}

const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** True if `name` appears in `text` as a whole word (identifiers, dotted keys). */
export const mentions = (text, name) => new RegExp(`(^|[^A-Za-z0-9_.])${escape(name)}(?![A-Za-z0-9_])`).test(text);

/** True if `name` starts an inline code span: `name`, `name <args>` or `contrib name ...`. For short, common words. */
export const mentionsCode = (text, name) => new RegExp(`\`(?:contrib )?${escape(name)}[\` ]`).test(text);

/**
 * rules: [{ what, names, doc, text, match }] where match is mentions or mentionsCode.
 * Returns errors for names the doc does not mention.
 */
export function checkMentions(rules) {
  return rules.flatMap(({ what, names, doc, text, match = mentions }) =>
    names.filter((n) => !match(text, n)).map((n) => ({ file: doc, line: 0, message: `${what} "${n}" is not documented in ${doc}` })));
}

// ---- external links (report only) -------------------------------------------

/**
 * Check unique external URLs with HEAD then GET, a timeout and retries.
 * skip: array of RegExp; URLs matching any are not fetched.
 * Returns [{ url, where: ['file:line'], status | error }] for the failures.
 */
export async function checkExternal(items, { fetch, skip = [], retries = 2, timeoutMs = 15000, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) }) {
  const byUrl = new Map();
  for (const { file, line, url } of items) {
    if (skip.some((r) => r.test(url))) continue;
    const u = url.split('#')[0];
    if (!byUrl.has(u)) byUrl.set(u, []);
    byUrl.get(u).push(`${file}:${line}`);
  }
  const failures = [];
  for (const [url, where] of byUrl) {
    let last;
    for (let attempt = 0; attempt <= retries; attempt++) {
      if (attempt) await sleep(1000 * 2 ** attempt);
      last = await probe(fetch, url, timeoutMs);
      if (last.ok) break;
      if (last.status && last.status < 500 && last.status !== 429) break; // 4xx other than 429 will not heal on retry
    }
    if (!last.ok) failures.push({ url, where, ...(last.status ? { status: last.status } : { error: last.error }) });
  }
  return failures;
}

async function probe(fetch, url, timeoutMs) {
  try {
    let r = await fetch(url, { method: 'HEAD', redirect: 'follow', signal: AbortSignal.timeout(timeoutMs) });
    // Many servers refuse HEAD; ask again with GET before calling the link broken.
    if (!r.ok) r = await fetch(url, { method: 'GET', redirect: 'follow', signal: AbortSignal.timeout(timeoutMs) });
    return r.ok ? { ok: true } : { ok: false, status: r.status };
  } catch (e) {
    return { ok: false, error: e.name === 'TimeoutError' ? 'timeout' : e.cause?.code || e.message };
  }
}

/** One line per error, "file:line: message" (line omitted when 0). */
export const formatErrors = (errors) => errors.map((e) => `${e.file}${e.line ? `:${e.line}` : ''}: ${e.message}`).join('\n');
