// MCP server against the in-memory GitHub; the "workflow" runs while the server waits.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { fakeGitHub } from './fake-github.mjs';
import { client } from '../lib/github.mjs';
import { reconcileIssue } from '../lib/ops.mjs';
import { createServer } from '../mcp/server.mjs';

const repo = 'org/proj';

async function connect(fake, { runWorkflow = true } = {}) {
  const gh = client({ token: 'x', fetchImpl: fake.fetch });
  const sleep = async () => {
    if (!runWorkflow) return;
    const who = fake.actor; fake.actor = null; // the workflow posts as the bot
    for (const n of fake.db.issues.keys()) await reconcileIssue(gh, repo, n, { log: () => {} });
    fake.actor = who;
  };
  const server = createServer({ gh, defaults: [repo], sleep, pollMax: 2 });
  const [a, b] = InMemoryTransport.createLinkedPair();
  const c = new Client({ name: 'test', version: '0' });
  await Promise.all([server.connect(a), c.connect(b)]);
  const call = async (name, args = {}) => { const r = await c.callTool({ name, arguments: args }); return { ...r, data: (() => { try { return JSON.parse(r.content[0].text); } catch { return r.content[0].text; } })() }; };
  return { c, call };
}

test('tools are listed', async () => {
  const { c } = await connect(fakeGitHub({ repo }));
  const names = (await c.listTools()).tools.map((t) => t.name).sort();
  assert.deepEqual(names, ['claim_task', 'get_task', 'heartbeat_task', 'list_tasks', 'pr_block', 'release_task']);
});

test('claim through MCP, second agent refused, release with reason', async () => {
  const fake = fakeGitHub({ repo });
  fake.addIssue(1, { body: '### Spec\nDo X\n\n### Allowed paths\nsrc/**\n' });
  const alice = await connect(fake);
  fake.actor = { login: 'alice', type: 'User' };
  assert.equal((await alice.call('list_tasks')).data.length, 1);
  const r = await alice.call('claim_task', { number: 1 });
  assert.equal(r.data.ok, true); assert.equal(r.data.task.holder, 'alice');
  assert.deepEqual((await alice.call('get_task', { number: 1 })).data.allowed_paths, ['src/**']);
  assert.equal((await alice.call('list_tasks')).data.length, 0);

  fake.actor = { login: 'bob', type: 'User' };
  const r2 = await alice.call('claim_task', { number: 1 });
  assert.equal(r2.data.ok, false); assert.match(r2.data.refusal, /reserved by @alice/);

  fake.actor = { login: 'alice', type: 'User' };
  const block = (await alice.call('pr_block', { number: 1, agent: 'Claude Code', model: 'claude-opus-5-5' })).data;
  assert.match(block, /Task: #1\nContributor: @alice/);
  const rel = await alice.call('release_task', { number: 1, reason: 'blocked', note: 'needs #2' });
  assert.equal(rel.data.ok, true);
});

test('workflow not run yet: honest pending answer, no false success', async () => {
  const fake = fakeGitHub({ repo });
  fake.addIssue(1);
  fake.actor = { login: 'alice', type: 'User' };
  const { call } = await connect(fake, { runWorkflow: false });
  const r = await call('claim_task', { number: 1 });
  assert.equal(r.data.processed, false);
});

test('bad input is reported as a tool error', async () => {
  const { call } = await connect(fakeGitHub({ repo }));
  const r = await call('get_task', { number: 99 });
  assert.equal(r.isError, true);
});
