// Pure Markdown helpers: no disk, no network. Just enough Markdown for link and
// anchor checks; not a full CommonMark parser.

const FENCE = /^ {0,3}(`{3,}|~{3,})(.*)$/;

/**
 * Split a document into lines tagged with the fenced block they belong to.
 * Returns [{ n, text, fence }] where fence is null outside code, else the info
 * string of the block (e.g. "mermaid"). Fence delimiter lines have fence = ''.
 */
export function scan(md) {
  const out = [];
  let open = null; // { marker, info }
  md.split(/\r?\n/).forEach((text, i) => {
    const m = FENCE.exec(text);
    if (!open && m) { open = { marker: m[1], info: m[2].trim().split(/\s+/)[0] || '' }; out.push({ n: i + 1, text, fence: '' }); return; }
    if (open && m && m[1][0] === open.marker[0] && m[1].length >= open.marker.length && !m[2].trim()) { open = null; out.push({ n: i + 1, text, fence: '' }); return; }
    out.push({ n: i + 1, text, fence: open ? open.info : null });
  });
  return out;
}

/** Replace inline code spans with spaces so their content is not read as links. */
export function stripInlineCode(line) {
  return line.replace(/(`+)(.+?)\1/g, (s) => ' '.repeat(s.length));
}

/** GitHub heading anchor: lowercase, drop punctuation (keep letters, digits, `_`, `-`), spaces to `-`. */
export function slug(heading) {
  // Drop inline HTML tags until none is left (one pass can leave a tag formed from the pieces).
  // The result is only compared with link anchors, never rendered.
  // GitHub keeps the text of code spans, so `<dir>` there is text, not a tag.
  let text = heading.replace(/(`+)(.+?)\1/g, (_, _t, code) => code.replace(/[<>]/g, '')), prev;
  do { prev = text; text = text.replace(/<[^<>]*>/g, ''); } while (text !== prev);
  return text
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\p{M}_\- ]/gu, '')
    .replace(/ /g, '-');
}

/** Every anchor a document defines: headings (with GitHub's -1, -2 suffixes) and explicit id/name attributes. */
export function anchors(md) {
  const seen = new Map();
  const out = new Set();
  for (const { text, fence } of scan(md)) {
    if (fence !== null) continue;
    const h = /^ {0,3}#{1,6}\s+(.*?)\s*#*\s*$/.exec(text);
    if (h) {
      const base = slug(h[1]);
      const k = seen.get(base) || 0;
      out.add(k ? `${base}-${k}` : base);
      seen.set(base, k + 1);
    }
    for (const a of text.matchAll(/<a\s[^<>]*\b(?:id|name)="([^"]+)"/gi)) out.add(a[1].toLowerCase());
  }
  return out;
}

/** Links outside code: inline [text](target), images, reference definitions, href="..." and bare URLs. */
export function links(md) {
  const out = [];
  for (const { n, text, fence } of scan(md)) {
    if (fence !== null) continue;
    const line = stripInlineCode(text);
    for (const m of line.matchAll(/\]\(\s*(?:<([^<>]+)>|([^)\]\s]+))(?:\s+"[^"]*")?\s*\)/g)) out.push({ line: n, target: m[1] ?? m[2] });
    const def = /^ {0,3}\[[^\]]+\]:\s*<?(\S+?)>?(?:\s+.*)?$/.exec(line);
    if (def) out.push({ line: n, target: def[1] });
    for (const m of line.matchAll(/\bhref="([^"]+)"/g)) out.push({ line: n, target: m[1] });
    // Bare and <angle> URLs, which GitHub turns into links. Skip those already found above.
    const known = new Set(out.filter((l) => l.line === n).map((l) => l.target));
    for (const m of line.matchAll(/https?:\/\/[^\s<>()`"'\]]+/g)) {
      const url = m[0].replace(/[.,;:!?*_]+$/, '');
      if (!known.has(url)) { known.add(url); out.push({ line: n, target: url }); }
    }
  }
  return out;
}

/** Fenced ```mermaid blocks: [{ line, code }] where line is the opening fence's line. */
export function mermaidBlocks(md) {
  const out = [];
  let cur = null;
  for (const { n, text, fence } of scan(md)) {
    if (fence === 'mermaid') { cur ||= { line: n - 1, lines: [] }; cur.lines.push(text); }
    else if (cur) { out.push({ line: cur.line, code: cur.lines.join('\n') + '\n' }); cur = null; }
  }
  if (cur) out.push({ line: cur.line, code: cur.lines.join('\n') + '\n' });
  return out;
}
