import { test } from 'node:test';
import assert from 'node:assert/strict';
import { summarizeChecks, parseCheckComment, platformComments, staleDeadline } from '../lib/pr.mjs';

test('summarizeChecks: failure wins, then action_required, then pending', () => {
  const ok = { context: 'a', state: 'success' };
  assert.equal(summarizeChecks({}).overall, 'none');
  assert.equal(summarizeChecks({ statuses: [ok] }).overall, 'success');
  assert.equal(summarizeChecks({ statuses: [ok, { context: 'b', state: 'pending' }] }).overall, 'pending');
  const err = summarizeChecks({ statuses: [{ context: 'b', state: 'error' }] });
  assert.deepEqual([err.overall, err.checks[0].state, err.checks[0].summary], ['failure', 'failure', '']);
  for (const conclusion of ['failure', 'timed_out', 'cancelled', 'startup_failure', 'stale']) assert.equal(summarizeChecks({ checkRuns: [{ name: 'x', status: 'completed', conclusion }] }).overall, 'failure', conclusion);
  for (const conclusion of ['success', 'neutral', 'skipped']) assert.equal(summarizeChecks({ checkRuns: [{ name: 'x', status: 'completed', conclusion }] }).overall, 'success', conclusion);
  const waiting = summarizeChecks({ checkRuns: [{ name: 'x', status: 'completed', conclusion: 'action_required' }], workflowRuns: [{ name: 'w', status: 'completed', conclusion: 'action_required' }, { name: 'z', status: 'completed', conclusion: 'success' }] });
  assert.deepEqual([waiting.overall, waiting.checks.length], ['action_required', 2]);
  assert.equal(summarizeChecks({ statuses: [{ context: 'b', state: 'failure' }], workflowRuns: [{ name: 'w', status: 'action_required' }] }).overall, 'failure');
});

test('parseCheckComment: every verdict of the platform comment', () => {
  assert.deepEqual(parseCheckComment('**contrib-ai check: warning**\n\n- a\n- b\n\nSee AGENT.md'), { result: 'warning', reasons: ['a', 'b'] });
  assert.equal(parseCheckComment('**contrib-ai check: no task linked.** x').result, 'no_task');
  assert.equal(parseCheckComment('hello').result, 'unknown');
  assert.equal(parseCheckComment().result, 'unknown');
});

test('platformComments: bot only, latest first, state comment left out', () => {
  const bot = { login: 'github-actions[bot]', type: 'Bot' };
  const list = platformComments([[
    { id: 1, user: bot, body: 'old', created_at: '2026-12-01T00:00:00Z' },
    { id: 2, user: bot, body: 'new', created_at: '2026-12-02T00:00:00Z' },
    { id: 3, user: bot, body: '<!-- contrib-ai:state {} -->' },
    { id: 4, user: { login: 'x', type: 'User' }, body: 'human' },
  ], 'pr'], [[{ id: 5, user: bot, body: 'same time, later id', created_at: '2026-12-02T00:00:00Z' }], 'task #1']);
  assert.deepEqual(list.map((c) => [c.on, c.body]), [['task #1', 'same time, later id'], ['pr', 'new'], ['pr', 'old']]);
});

test('staleDeadline: none without a change request or after a push', () => {
  const base = { holder: 'alice', holderComments: [], now: new Date('2026-12-13T00:00:00Z'), days: 7 };
  assert.equal(staleDeadline({ ...base, reviews: [], headSha: 'h' }), null);
  const req = { id: 1, user: { login: 'm' }, state: 'CHANGES_REQUESTED', submitted_at: '2026-12-10T00:00:00Z', commit_id: 'old' };
  assert.equal(staleDeadline({ ...base, reviews: [req], headSha: 'new' }), null);
  assert.equal(staleDeadline({ ...base, reviews: [req], headSha: 'old', holderComments: ['2026-12-11T00:00:00Z'] }).frees_task_at, '2026-12-18T00:00:00.000Z');
});
