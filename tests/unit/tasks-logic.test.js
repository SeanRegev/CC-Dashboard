// @ts-check
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { pathToFileURL } = require('url');
const { DEFAULT_DIFFICULTY, TASK_STATES } = require('../../packages/shared/protocol.js');

const load = () => import(pathToFileURL(path.join(__dirname, '..', '..', 'packages', 'app', 'src', 'renderer', 'components', 'task-logic.js')).href);

test('renderer DEFAULT_DIFFICULTY matches protocol.js', async () => {
  const r = await load();
  assert.deepEqual(JSON.parse(JSON.stringify(r.DEFAULT_DIFFICULTY)), JSON.parse(JSON.stringify(DEFAULT_DIFFICULTY)));
});

test('the table with both tools: the same as the core, for new, old and changed tables', async () => {
  const r = await load();
  const { LEVELS, levelRow } = require('../../packages/core/src/orchestrate/choose.js');
  assert.deepEqual(JSON.parse(JSON.stringify(r.LEVELS)), JSON.parse(JSON.stringify(LEVELS)));
  const old = DEFAULT_DIFFICULTY.map((/** @type {any} */ x) => ({ ...x }));
  const own = old.map((x, i) => (i ? x : { ...x, model: 'opus' }));
  for (const space of [null, { settings: { difficulty: old } }, { settings: { difficulty: own } }, { settings: { difficulty: r.defaultLevels() } }]) {
    r.levelTable(space).forEach((/** @type {any} */ x, /** @type {number} */ i) => {
      const c = levelRow(space, i + 1);
      assert.deepEqual([x.pick, x.model, x.effort, x.use, x.pass, x.codex], [c.pick, c.claude.model, c.claude.effort, c.claude.use, c.claude.pass, c.codex]);
    });
  }
  const t = r.levelTable(null);
  assert.deepEqual([r.levelSummary(t[2], true), r.levelSummary(t[2], false), r.levelSummary({ ...t[2], pick: 'codex' }, true), r.levelSummary(t[4], true)],
    ['Sonnet or Sol 6.2', 'Sonnet · medium', 'Sol 6.2 · medium', 'Opus · high']);
  const f = { testCommand: '', maxAgents: '3', created: { on: true, ask: false, max: '3' } };
  assert.deepEqual(r.settingsPatch({ ...f, rows: t }).patch.difficulty[2], { model: 'sonnet', effort: 'medium', worktree: true, reviewer: 'haiku', ...LEVELS[2] });
  assert.match(r.settingsPatch({ ...f, rows: t.map((/** @type {any} */ x) => ({ ...x, pass: 0 })) }).error, /◆1: the chance to pass/);
  assert.match(r.settingsPatch({ ...f, rows: t.map((/** @type {any} */ x) => ({ ...x, codex: { ...x.codex, use: NaN } })) }).error, /◆1: usage per try/);
});

test('every task state lands in a column; failed sits with Review', async () => {
  const r = await load();
  for (const s of TASK_STATES) assert.ok(r.TASK_COLUMNS.some((/** @type {any} */ c) => c.states.includes(s)), s);
  assert.equal(r.columnOf({ state: 'failed' }), 'review');
  assert.equal(r.columnOf({ state: 'cancelled' }), 'done');
});

test('groupTasks orders queues oldest first and Done newest first', async () => {
  const r = await load();
  const g = r.groupTasks([
    { id: 'a', state: 'queued', createdAt: 5, updatedAt: 5 }, { id: 'b', state: 'queued', createdAt: 1, updatedAt: 1 },
    { id: 'c', state: 'merged', createdAt: 1, updatedAt: 1 }, { id: 'd', state: 'cancelled', createdAt: 2, updatedAt: 9 }]);
  assert.deepEqual(g.queued.map((/** @type {any} */ t) => t.id), ['b', 'a']);
  assert.deepEqual(g.done.map((/** @type {any} */ t) => t.id), ['d', 'c']);
});

test('difficultyTable uses the space table when it has 5 rows', async () => {
  const r = await load();
  assert.equal(r.difficultyTable(null), r.DEFAULT_DIFFICULTY);
  const rows = [1, 2, 3, 4, 5].map(() => ({ model: 'opus', effort: 'max', worktree: true, reviewer: '' }));
  assert.equal(r.difficultyTable({ settings: { difficulty: rows } }), rows);
  assert.equal(r.difficultyTable({ settings: { difficulty: rows.slice(1) } }), r.DEFAULT_DIFFICULTY);
  assert.equal(r.rowSummary(DEFAULT_DIFFICULTY[2]), 'Sonnet · medium');
});

test('branchBadge and taskStateText', async () => {
  const r = await load();
  assert.equal(r.branchBadge(undefined), null);
  const b = r.branchBadge({ branch: 'cc/x', base: 'main', ahead: 2, behind: 0, dirty: 1, files: 3 });
  assert.equal(b.text, 'cc/x ↑2 ●1');
  assert.match(b.title, /2 ahead/);
  assert.equal(r.branchBadge({ branch: 'cc/y', base: 'main', ahead: 0, behind: 0, dirty: 0, files: 0 }).text, 'cc/y');
  assert.equal(r.taskStateText({ state: 'queued', waitingFor: 'the usage limit' }), 'waiting for the usage limit');
});

test('parsePatch splits files, counts lines and caps big patches', async () => {
  const r = await load();
  const patch = 'diff --git a/x.js b/x.js\n--- a/x.js\n+++ b/x.js\n@@ -1,2 +1,2 @@\n a\n-b\n+c\n+d\ndiff --git a/y.js b/y.js\n@@ -1 +1 @@\n-q\n+r\n';
  const p = r.parsePatch(patch);
  assert.deepEqual(p.files.map((/** @type {any} */ f) => [f.file, f.added, f.removed]), [['x.js', 2, 1], ['y.js', 1, 1]]);
  assert.deepEqual(p.files[0].lines.map((/** @type {any} */ l) => l.kind), ['hunk', 'ctx', 'del', 'add', 'add']);
  assert.equal(p.files[0].lines[2].text, 'b');
  assert.equal(p.truncated, false);
  const capped = r.parsePatch(patch, 3);
  assert.equal(capped.truncated, true);
  assert.equal(capped.files.reduce((/** @type {number} */ n, /** @type {any} */ f) => n + f.lines.length, 0), 3);
});

test('settingsPatch validates max agents and builds 5 rows', async () => {
  const r = await load();
  const rows = r.DEFAULT_DIFFICULTY.map((/** @type {any} */ x) => ({ ...x }));
  const created = { on: true, ask: false, max: '5' };
  assert.ok(r.settingsPatch({ testCommand: ' npm test ', maxAgents: '0', rows, created }).error);
  assert.match(r.settingsPatch({ testCommand: '', maxAgents: '3', rows, created: { ...created, max: '11' } }).error, /1 to 10/);
  const ok = r.settingsPatch({ testCommand: ' npm test ', maxAgents: '4', rows, created });
  assert.deepEqual(ok.patch.createdAgents, { on: true, ask: false, max: 5 });
  assert.equal(ok.patch.testCommand, 'npm test');
  assert.equal(ok.patch.maxAgents, 4);
  assert.equal(ok.patch.difficulty.length, 5);
  rows[2].model = '';
  assert.match(r.settingsPatch({ testCommand: '', maxAgents: '3', rows, created }).error, /◆3/);
});

test('parsePatch: a removed "-- x" or added "++ x" line inside a hunk is a change, not a file header', async () => {
  const r = await load();
  const patch = ['diff --git a/q.sql b/q.sql', 'index 1..2 100644', '--- a/q.sql', '+++ b/q.sql', '@@ -1,2 +1,2 @@', '--- old comment', '+++ new comment', ' keep', ''].join('\n');
  const f = r.parsePatch(patch).files[0];
  assert.deepEqual([f.added, f.removed], [1, 1]);
  assert.deepEqual(f.lines.filter((/** @type {any} */ l) => l.kind !== 'hunk').map((/** @type {any} */ l) => `${l.kind}:${l.text}`), ['del:-- old comment', 'add:++ new comment', 'ctx: keep']);
});

test('mergeErrorText: the core message as a sentence, plus what to do for a conflict', async () => {
  const r = await load();
  assert.equal(r.mergeErrorText({ code: 'conflict', message: 'Merge conflict in a.txt. Nothing was merged.' }), 'Merge conflict in a.txt. Nothing was merged. Use Retry so the agent can resolve it, or merge by hand.');
  assert.equal(r.mergeErrorText({ code: 'dirty', message: 'The space folder has uncommitted changes (2 files). Commit or stash them first.' }), 'The space folder has uncommitted changes (2 files). Commit or stash them first.');
  assert.equal(r.mergeErrorText({ code: 'not_ready', message: 'task is queued, not ready' }), 'Not ready to merge. Task is queued, not ready.');
  assert.equal(r.mergeErrorText({}), 'The merge failed.');
});

test('reviewPanelStale: state, attempt or review changes make the panel stale; a timestamp or waiting text does not', async () => {
  const r = await load();
  const t = { state: 'ready', attempts: 1, review: { verdict: 'pass', notes: 'ok' }, updatedAt: 1 };
  assert.equal(r.reviewPanelStale(t, { ...t, updatedAt: 2, waitingFor: 'x', error: 'merge conflict' }), false);
  assert.equal(r.reviewPanelStale(t, { ...t, state: 'failed' }), true);
  assert.equal(r.reviewPanelStale(t, { ...t, attempts: 2 }), true);
  assert.equal(r.reviewPanelStale(t, { ...t, review: { verdict: 'fail', notes: 'no' } }), true);
});

test('a task left to the user to review does not read as reviewed', async () => {
  const r = await load();
  const human = { verdict: 'pass', notes: '', human: true };
  assert.equal(r.taskStateText({ state: 'ready', review: human }), 'needs your review');
  assert.equal(r.taskStateText({ state: 'ready', review: { verdict: 'pass' } }), 'ready to merge');
  assert.equal(r.verdictText(human), 'Needs your review');
  assert.equal(r.verdictText({ verdict: 'pass' }), 'Review: pass');
  assert.equal(r.verdictText({ verdict: 'fail' }), 'Review: fail');
});

test('the default table: ◆5 is reviewed by the user', () => {
  assert.deepEqual(DEFAULT_DIFFICULTY.map((/** @type {any} */ d) => [d.model, d.effort, d.reviewer]),
    [['haiku', 'low', ''], ['haiku', 'medium', 'auto'], ['sonnet', 'medium', 'haiku'], ['opus', 'medium', 'sonnet'], ['opus', 'high', 'human']]);
});
