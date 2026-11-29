// @ts-check
'use strict';
// Pure helpers of the subagent view (M6 track B): tab ids, line rendering, follow-bottom, footer numbers, switcher.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { pathToFileURL } = require('url');

const load = () => import(pathToFileURL(path.join(__dirname, '..', '..', 'packages', 'app', 'src', 'renderer', 'components', 'subagent-view-logic.js')).href);

test('tab ids format and parse, including outside sessions; junk gives null', async () => {
  const L = await load();
  assert.equal(L.subTabId('a1', 's9'), 'sub:a1/s9');
  assert.deepEqual(L.parseSubTabId('sub:a1/s9'), { agentId: 'a1', subagentId: 's9' });
  assert.deepEqual(L.parseSubTabId(L.subTabId('ext:abc-123', 'x')), { agentId: 'ext:abc-123', subagentId: 'x' });
  for (const bad of ['a1', 'sub:', 'sub:a1', 'sub:a1/', 'sub:/s', null, 5]) assert.equal(L.parseSubTabId(bad), null, String(bad));
  assert.equal(L.isSubTab('sub:a/b'), true);
  assert.equal(L.isSubTab('agent-1'), false);
});

test('subTabValid: parent gone or subagent missing from a loaded list drops it; an unloaded list keeps it', async () => {
  const L = await load();
  const lists = { a: [{ id: 's1' }] };
  const ok = (/** @type {string} */ id) => L.subTabValid(id, (/** @type {string} */ a) => a === 'a' || a === 'b', (/** @type {string} */ a) => /** @type {any} */ (lists)[a]);
  assert.equal(ok('sub:a/s1'), true);
  assert.equal(ok('sub:a/s2'), false);
  assert.equal(ok('sub:b/s1'), true, 'b has no list yet');
  assert.equal(ok('sub:c/s1'), false, 'no parent');
  assert.equal(ok('nonsense'), false);
});

test('describeLine: prompt, tool, result (short), error, text', async () => {
  const L = await load();
  assert.equal(L.describeLine({ kind: 'prompt', text: 'Do it' }).mark, '❯');
  const t = L.describeLine({ kind: 'tool', tool: 'Bash', detail: 'npm   test\n' });
  assert.deepEqual([t.label, t.body], ['Bash', 'npm test']);
  const r = L.describeLine({ kind: 'tool_result', text: '1\n2\n3\n4\n5\n6\n' });
  assert.equal(r.body, '1\n2\n3\n4');
  assert.equal(r.more, 2);
  assert.equal(r.error, false);
  const e = L.describeLine({ kind: 'tool_error', text: '' });
  assert.equal(e.error, true);
  assert.equal(e.body, 'failed');
  assert.equal(L.describeLine({ kind: 'text', text: 'hi' }).body, 'hi');
  assert.equal(L.lineText({ kind: 'tool', tool: 'Read', detail: 'a.js' }), 'Read a.js');
});

test('finalSeq: the last reply text once the subagent is over, none while it runs', async () => {
  const L = await load();
  const lines = [{ seq: 1, kind: 'text' }, { seq: 2, kind: 'tool' }, { seq: 3, kind: 'text' }, { seq: 4, kind: 'tool_result' }];
  assert.equal(L.finalSeq(lines, 'done'), 3);
  assert.equal(L.finalSeq(lines, 'failed'), 3);
  assert.equal(L.finalSeq(lines, 'running'), null);
  assert.equal(L.finalSeq([], 'done'), null);
});

test('follow the bottom: near the bottom follows; scrolled up does not; trimming only while following', async () => {
  const L = await load();
  assert.equal(L.nearBottom(976, 400, 1400), true);
  assert.equal(L.nearBottom(900, 400, 1400), false);
  assert.equal(L.nearBottom(0, 400, 380), true, 'content shorter than the box');
  const lines = Array.from({ length: 10 }, (_, i) => i);
  assert.deepEqual(L.trimLines(lines, 4, true), [6, 7, 8, 9]);
  assert.equal(L.trimLines(lines, 4, false).length, 10);
  assert.ok(L.MAX_RENDER_LINES >= 1500);
});

test('contextNumbers: against the parent window when known, else tokens only', async () => {
  const L = await load();
  const sub = { usage: { total: 5000, context: 50000, model: 'm' } };
  assert.deepEqual(L.contextNumbers(sub, { contextWindow: 200000 }), { total: 5000, context: 50000, window: 200000, pct: 25 });
  assert.equal(L.contextNumbers(sub, null).window, 0);
  assert.equal(L.contextNumbers(sub, {}).pct, 0);
  assert.equal(L.contextNumbers({ usage: { total: 1, context: 900000, model: '' } }, { contextWindow: 1000 }).pct, 100);
  assert.deepEqual(L.contextNumbers({}, null), { total: 0, context: 0, window: 0, pct: 0 });
});

test('dotState and stateWord follow the subagent state', async () => {
  const L = await load();
  assert.equal(L.dotState({ state: 'running' }), 'working');
  assert.equal(L.dotState({ state: 'running', needsYou: true }), 'needs_you');
  assert.equal(L.dotState({ state: 'done' }), 'idle');
  assert.equal(L.dotState({ state: 'failed' }), 'needs_you');
  assert.equal(L.dotState({ state: 'stopped' }), 'stopped');
  assert.equal(L.stateWord({ state: 'failed' }), 'Failed');
});

test('filterSubagents: running first, query matches title, type, parent and state', async () => {
  const L = await load();
  const mk = (/** @type {string} */ id, /** @type {any} */ over) => ({ agentId: 'p', parentName: 'refactor-auth', sub: { id, title: `T ${id}`, type: 'Explore', state: 'running', updatedAt: 1, ...over } });
  const items = [mk('d', { state: 'done', updatedAt: 9 }), mk('r', {}), mk('f', { state: 'failed' }), mk('n', { needsYou: true })];
  assert.deepEqual(L.filterSubagents('', items).map((i) => i.sub.id), ['n', 'r', 'f', 'd']);
  assert.deepEqual(L.filterSubagents('failed', items).map((i) => i.sub.id), ['f']);
  assert.equal(L.filterSubagents('refactor explore', items).length, 4);
  assert.equal(L.filterSubagents('nothing like this', items).length, 0);
});
