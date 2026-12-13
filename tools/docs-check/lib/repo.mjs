// Runs the checks on a repository checkout. Disk and git access are injected
// (see bin/docs-check.mjs) so tests can run on a fixture directory.
import { pathToFileURL } from 'node:url';
import path from 'node:path';
import { checkLinks, checkMentions, mcpTools, cliCommands, envVars, configKeys, mentions, mentionsCode } from './check.mjs';
import { mermaidBlocks } from './markdown.mjs';

// Where each part of the public surface is defined, and which document must name it.
export const SOURCES = {
  mcp: 'tools/contrib/mcp/server.mjs',
  cli: 'tools/contrib/bin/contrib.mjs',
  config: 'tools/contrib/lib/core.mjs',
  proxy: 'tools/budget-proxy/bin/budget-proxy.mjs',
};

/** Consistency rules for the repository at `root`. read(repoPath) -> text. */
export async function surfaceRules(root, read) {
  const { DEFAULT_CONFIG } = await import(pathToFileURL(path.join(root, SOURCES.config)).href);
  const agent = read('AGENT.md'), arch = read('ARCHITECTURE.md'), proxyDoc = read('tools/budget-proxy/README.md');
  const tools = mcpTools(read(SOURCES.mcp));
  return [
    { what: 'MCP tool', names: tools, doc: 'AGENT.md', text: agent },
    { what: 'MCP tool', names: tools, doc: 'ARCHITECTURE.md', text: arch },
    { what: 'CLI command', names: cliCommands(read(SOURCES.cli)), doc: 'ARCHITECTURE.md', text: arch, match: mentionsCode },
    { what: '.contrib-ai.yml key', names: configKeys(DEFAULT_CONFIG), doc: 'ARCHITECTURE.md', text: arch, match: mentions },
    { what: 'budget proxy variable', names: envVars(read(SOURCES.proxy), 'BUDGET_'), doc: 'tools/budget-proxy/README.md', text: proxyDoc },
  ];
}

/**
 * io: { listMarkdown() -> [repoPath], read(repoPath) -> text, exists(repoPath) -> 'file'|'dir'|null }
 * Returns { errors, external, mermaid: [{ file, line, code }] }.
 */
export async function runChecks(root, io) {
  const docs = Object.fromEntries(io.listMarkdown().map((p) => [p, io.read(p)]));
  const { errors, external } = checkLinks(docs, io.exists);
  errors.push(...checkMentions(await surfaceRules(root, io.read)));
  const mermaid = Object.entries(docs).flatMap(([file, md]) => mermaidBlocks(md).map((b) => ({ file, ...b })));
  return { errors, external, mermaid };
}

/** Skip-list file: one regular expression per line, `#` comments. */
export const parseSkipList = (text) => text.split('\n').map((l) => l.replace(/\s+#.*$|^#.*$/, '').trim()).filter(Boolean).map((l) => new RegExp(l));
