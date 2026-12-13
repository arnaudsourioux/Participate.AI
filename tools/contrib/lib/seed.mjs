// Seed tasks from Markdown files and create the labels the platform needs. Idempotent.
import { LABEL_TASK, LABEL_CLAIMED } from './core.mjs';

export const LABELS = [
  { name: LABEL_TASK, color: '0e8a16', description: 'Validated task, open to contributors (contrib-ai)' },
  { name: 'task:proposed', color: 'fbca04', description: 'Task proposal awaiting maintainer validation (contrib-ai)' },
  { name: LABEL_CLAIMED, color: '5319e7', description: 'Task reserved by a contributor (contrib-ai)' },
];

/** "# Title" on the first non-empty line, the rest is the issue body (same "### Section" layout as the task form). */
export function parseSeedTask(md = '') {
  const lines = md.replace(/\r\n/g, '\n').split('\n');
  const i = lines.findIndex((l) => l.trim());
  const m = i >= 0 && lines[i].match(/^#\s+(.+)$/);
  if (!m) throw new Error('seed task must start with "# <title>"');
  const body = lines.slice(i + 1).join('\n').trim();
  for (const s of ['Spec', 'Acceptance criteria']) if (!new RegExp(`^###\\s*${s}\\s*$`, 'im').test(body)) throw new Error(`seed task "${m[1].trim()}" lacks "### ${s}"`);
  return { title: m[1].trim(), body };
}

export async function ensureLabels(gh, repo, { log = console.log } = {}) {
  const have = new Set((await gh.all(`/repos/${repo}/labels`)).map((l) => l.name));
  for (const l of LABELS) if (!have.has(l.name)) { await gh.req('POST', `/repos/${repo}/labels`, l); log(`label ${l.name} created`); }
}

/** Create one `task` issue per seed file whose title does not exist yet (open or closed). */
export async function seedTasks(gh, repo, tasks, { log = console.log, dryRun = false } = {}) {
  if (!dryRun) await ensureLabels(gh, repo, { log });
  const titles = new Set((await gh.all(`/repos/${repo}/issues?state=all`)).map((i) => i.title.trim().toLowerCase()));
  const created = [];
  for (const t of tasks) {
    if (titles.has(t.title.toLowerCase())) { log(`skip (exists): ${t.title}`); continue; }
    if (dryRun) { log(`would create: ${t.title}`); created.push({ title: t.title }); continue; }
    const issue = (await gh.req('POST', `/repos/${repo}/issues`, { title: t.title, body: t.body, labels: [LABEL_TASK] })).data;
    log(`created #${issue.number}: ${t.title}`);
    created.push({ number: issue.number, title: t.title });
  }
  return created;
}
