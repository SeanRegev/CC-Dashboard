'use strict';
// Track B (M5): the pure routing functions (orchestrate/router.js).
const test = require('node:test');
const assert = require('node:assert/strict');
const router = require('../../packages/core/src/orchestrate/router');
const { DEFAULT_DIFFICULTY } = require('../../packages/shared/protocol');

test('modelRank: aliases, "" and unknown count as sonnet, full ids by family', () => {
  assert.equal(router.modelRank('haiku'), 1);
  assert.equal(router.modelRank('sonnet'), 2);
  assert.equal(router.modelRank('opus'), 3);
  assert.equal(router.modelRank(''), 2);
  assert.equal(router.modelRank(undefined), 2);
  assert.equal(router.modelRank('default'), 2);
  assert.equal(router.modelRank('claude-haiku-4-5-20251001'), 1);
  assert.equal(router.modelRank('claude-opus-4-1'), 3);
  assert.equal(router.modelRank('Claude-Sonnet-4-5[1m]'), 2);
  assert.equal(router.modelRank('opusplan'), 3);
  assert.equal(router.modelRank('something-else'), 2);
});

test('difficultyRow and maxAgents: the space overrides, bad values fall back', () => {
  assert.deepEqual(router.difficultyRow(undefined, 3), { ...DEFAULT_DIFFICULTY[2] });
  assert.deepEqual(router.difficultyRow({}, 1), { ...DEFAULT_DIFFICULTY[0] });
  assert.equal(router.difficultyRow({}, 9).model, DEFAULT_DIFFICULTY[4].model);
  const rows = [1, 2, 3, 4, 5].map((i) => ({ model: `m${i}`, effort: 'low', worktree: false, reviewer: '' }));
  assert.equal(router.difficultyRow({ settings: { difficulty: rows } }, 4).model, 'm4');
  assert.equal(router.difficultyRow({ settings: { difficulty: rows.slice(0, 3) } }, 3).model, DEFAULT_DIFFICULTY[2].model);
  assert.equal(router.maxAgents({}), 3);
  assert.equal(router.maxAgents({ settings: { maxAgents: 5 } }), 5);
  assert.equal(router.maxAgents({ settings: { maxAgents: 0 } }), 3);
  assert.equal(router.maxAgents({ settings: { maxAgents: 1.5 } }), 3);
});

/** @param {Partial<import('../../packages/core/src/orchestrate/router').AgentView>} a */
const view = (a) => ({ id: 'x', spaceId: 's', model: '', role: 'worker', idle: true, busy: false, ...a });
const sonnetRow = { model: 'sonnet', effort: 'medium', worktree: true };
const haikuRow = { model: 'haiku', effort: 'low', worktree: false };

test('pick: an idle agent of the exact rank is reused; weaker, busy, not idle, other space are not', () => {
  const task = { spaceId: 's' };
  const agents = [
    view({ id: 'weak', model: 'haiku' }),
    view({ id: 'busy', model: 'sonnet', busy: true }),
    view({ id: 'working', model: 'sonnet', idle: false }),
    view({ id: 'other', model: 'sonnet', spaceId: 'o' }),
    view({ id: 'ok', model: '' }), // default counts as sonnet
  ];
  assert.deepEqual(router.pick({ agents, task, row: sonnetRow, canCreate: true }), { kind: 'reuse', agentId: 'ok' });
  assert.deepEqual(router.pick({ agents: agents.slice(0, 4), task, row: sonnetRow, canCreate: true }),
    { kind: 'create', model: 'sonnet', effort: 'medium', worktree: true, role: 'worker' });
  assert.deepEqual(router.pick({ agents: agents.slice(0, 4), task, row: sonnetRow, canCreate: false }), { kind: 'wait' });
});

test('pick: a stronger idle agent takes an easier task only when no new agent can start', () => {
  const task = { spaceId: 's' };
  const agents = [view({ id: 'opus', model: 'opus' }), view({ id: 'sonnet', model: 'claude-sonnet-4-5' })];
  assert.equal(router.pick({ agents, task, row: haikuRow, canCreate: true }).kind, 'create');
  // The weakest that is strong enough.
  assert.deepEqual(router.pick({ agents, task, row: haikuRow, canCreate: false }), { kind: 'reuse', agentId: 'sonnet' });
});

test('pick: roles: a task role needs that role; no role excludes reviewers; a new agent is never Main', () => {
  const agents = [view({ id: 'rev', role: 'reviewer' }), view({ id: 'doc', role: 'docs' }), view({ id: 'main', role: 'main' })];
  assert.deepEqual(router.pick({ agents, task: { spaceId: 's', role: 'docs' }, row: sonnetRow, canCreate: true }), { kind: 'reuse', agentId: 'doc' });
  assert.deepEqual(router.pick({ agents: [agents[0]], task: { spaceId: 's' }, row: sonnetRow, canCreate: false }), { kind: 'wait' });
  assert.deepEqual(router.pick({ agents: [agents[2]], task: { spaceId: 's' }, row: sonnetRow, canCreate: true }), { kind: 'reuse', agentId: 'main' });
  const made = router.pick({ agents: [], task: { spaceId: 's', role: 'tests' }, row: sonnetRow, canCreate: true });
  assert.equal(made.kind === 'create' && made.role, 'tests');
  const made2 = router.pick({ agents: [], task: { spaceId: 's', role: 'main' }, row: sonnetRow, canCreate: true });
  assert.equal(made2.kind === 'create' && made2.role, 'worker');
});

test('usagePause: 90% or more of the 5-hour limit pauses, until it resets', () => {
  const now = 1_000_000;
  assert.equal(router.usagePause(null, now), '');
  assert.equal(router.usagePause({ limits: { updatedAt: 0 } }, now), '');
  assert.equal(router.usagePause({ limits: { fiveHour: { usedPct: 89.4, resetsAt: now + 1 } } }, now), '');
  assert.equal(router.usagePause({ limits: { fiveHour: { usedPct: 92.2, resetsAt: now + 1 } } }, now), 'the usage limit (5h 92%)');
  assert.equal(router.usagePause({ limits: { fiveHour: { usedPct: 90, resetsAt: 0 } } }, now), 'the usage limit (5h 90%)');
  assert.equal(router.usagePause({ limits: { fiveHour: { usedPct: 99, resetsAt: now - 1 } } }, now), '');
});

test('doneLine: the last DONE: line, markdown allowed; null without one', () => {
  assert.equal(router.doneLine('Fixed it.\nDONE: renamed the helper'), 'renamed the helper');
  assert.equal(router.doneLine('**DONE:** fixed the typo **'), 'fixed the typo');
  assert.equal(router.doneLine('- DONE: one\nmore\n> DONE: two'), 'two');
  assert.equal(router.doneLine('  DONE:'), '');
  assert.equal(router.doneLine('Done: lower case is not it'), null);
  assert.equal(router.doneLine('I am not DONE: yet, see'), null);
  assert.equal(router.doneLine('no line'), null);
  assert.equal(router.doneLine(undefined), null);
  assert.equal(router.doneLine('DONE: ' + 'x'.repeat(400)).length, 300);
});

test('taskPrompt / retryPrompt: title, body, notes and the DONE instruction', () => {
  const p = router.taskPrompt({ title: 'Fix login', body: ' Use the new API. ' }, 'tests failed');
  assert.match(p, /^Task: Fix login\n\nUse the new API\.\n\nNotes from the last attempt:\ntests failed\n\n/);
  assert.match(p, /When you are done, reply with a line starting DONE: and a one-line summary\.$/);
  assert.doesNotMatch(router.taskPrompt({ title: 'T', body: '' }), /Notes/);
  const r = router.retryPrompt({ title: 'Fix login' }, 'add a test');
  assert.match(r, /"Fix login" needs another pass\.\n\nadd a test\n\nWhen you are done, reply with a line starting DONE:/);
});

test('taskPrompt: a 20000-character body and notes stay under the Windows command-line cap', () => {
  const p = router.taskPrompt({ title: 'x'.repeat(120), body: 'b'.repeat(20000) }, 'n'.repeat(20000));
  assert.ok(p.length < 24000, String(p.length));
  assert.match(p, /\[…cut: the text was too long for a prompt\]/);
  assert.match(p, /When you are done, reply with a line starting DONE:/);
  assert.doesNotMatch(router.taskPrompt({ title: 'T', body: 'short' }, 'short'), /cut/);
});
