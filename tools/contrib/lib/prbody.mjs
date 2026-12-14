// Pull request body for task PRs: evidence sections then the metadata block (MCP `pr_block` and `open_pr`).
import { META_FIELDS } from './core.mjs';

export const MAX_BODY = 60000;
const SECTIONS = [['checked', 'What I checked'], ['result', 'Result'], ['evidence', 'Evidence', '<links, commands run, test output>'], ['limitations', 'Limitations'], ['next_check', 'Next useful check']];

/**
 * Body of a task PR. Without `sections` it is the skeleton returned by `pr_block`; with them each
 * heading is followed by its text. Values are not checked here: see `untrustedText`.
 */
export function prBody({ number, login, agent, model, effort = 'unknown', organization, compute, sections }) {
  const evidence = SECTIONS.flatMap(([key, heading, placeholder]) => {
    const value = sections ? sections[key] : placeholder;
    return [`## ${heading}`, ...(value ? [value] : []), ''];
  });
  return [...evidence, '---', `Closes #${number}`, '', `Task: #${number}`, `Contributor: @${login}`, ...(organization ? [`Organization: ${organization}`] : []),
    `Agent: ${agent}`, `Model: ${model}`, ...(compute ? [`Compute: ${compute}`] : []), `Effort: ${effort}`, 'Effort-Source: declared'].join('\n');
}

const FIELD_LINE = new RegExp(`^[\\s>*_\`]*(${META_FIELDS.join('|')})[\\s*_\`]*:`, 'im');
// GitHub closing keywords, with `#n`, `owner/repo#n` or an issue URL; an optional colon is accepted by GitHub too.
const CLOSING = /\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)\b:?\s+(?:[\w.-]+\/[\w.-]+)?#(\d+)|\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)\b:?\s+https?:\/\/\S+/gi;

/**
 * Reason to refuse a contributor-supplied text, or null. Refuses a line that starts with a metadata
 * field name (parseMetadata keeps the first occurrence, so it would override the real block) and a
 * closing keyword for anything but `#number` in this repository. `inline` fields must be one line.
 */
export function untrustedText(name, value, number, { inline = false } = {}) {
  if (value === undefined) return null;
  if (inline && /[\r\n]/.test(value)) return `${name} must be a single line`;
  const field = value.match(FIELD_LINE);
  if (field) return `${name} contains a line starting with the metadata field "${field[1]}:"; the tool writes the metadata block itself`;
  for (const m of value.matchAll(CLOSING)) {
    if (Number(m[1]) !== number || /\//.test(m[0])) return `${name} contains a closing keyword for another issue ("${m[0].trim()}"); only #${number} may be closed, and the tool adds that line itself`;
  }
  return null;
}
