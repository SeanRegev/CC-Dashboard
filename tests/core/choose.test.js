'use strict';
// Claude or Codex for a job: the table, the score and the limits (orchestrate/choose.js, tool-state.js).
const test = require('node:test');
const assert = require('node:assert/strict');
const { LEVELS, levelRow, usedOf, score, choose } = require('../../packages/core/src/orchestrate/choose');
const { ToolStates } = require('../../packages/core/src/orchestrate/tool-state');
const { DEFAULT_DIFFICULTY } = require('../../packages/shared/protocol');

const NOW = 1_000_000;
const OK = { claude: { ok: true, why: '' }, codex: { ok: true, why: '' } };
const lim = (five, week) => ({ fiveHour: { usedPct: five, resetsAt: NOW + 1000 }, sevenDay: { usedPct: week, resetsAt: NOW + 9000 }, updatedAt: 1 });
const pick = (o = {}) => choose({ row: { ...levelRow(null, o.level || 3), ...(o.pick ? { pick: o.pick } : {}) }, tools: o.tools || OK, usage: { limits: o.claude || lim(0, 0), codexLimits: o.codex }, now: NOW });

test('the table: Auto for 1 to 4, Claude for 5, with a model for each tool', () => {
  assert.deepEqual([1, 2, 3, 4, 5].map((d) => levelRow(null, d).pick), ['auto', 'auto', 'auto', 'auto', 'claude']);
  assert.deepEqual([1, 2, 3, 4].map((d) => levelRow(null, d).codex.model), ['gpt-6-luna', 'gpt-6-luna', 'gpt-6.2-sol', 'gpt-6.3-astra']);
  assert.deepEqual([1, 2, 3, 4, 5].map((d) => levelRow(null, d).claude.model), DEFAULT_DIFFICULTY.map((r) => r.model));
});

test('a table saved before Codex: your own rows stay with Claude, an unchanged one gets Auto; bad numbers fall back', () => {
  const same = DEFAULT_DIFFICULTY.map((r) => ({ ...r }));
  assert.equal(levelRow({ settings: { difficulty: same } }, 3).pick, 'auto');
  const own = same.map((r, i) => (i === 0 ? { ...r, model: 'opus' } : r));
  assert.deepEqual([1, 3].map((d) => levelRow({ settings: { difficulty: own } }, d).pick), ['claude', 'claude']);
  const set = same.map((r) => ({ ...r, pick: 'codex', use: 4, pass: 0, codex: { model: 'x', effort: 'max', use: -1, pass: 50 } }));
  const row = levelRow({ settings: { difficulty: set } }, 3);
  assert.deepEqual([row.pick, row.claude.use, row.claude.pass, row.codex], ['codex', 4, LEVELS[2].pass, { model: 'x', effort: 'max', use: LEVELS[2].codex.use, pass: 50 }]);
});

test('the score: usage per try, divided by the chance, times how scarce the plan is', () => {
  assert.equal(score({ use: 2, pass: 80 }, 20).toFixed(2), '3.13');
  assert.equal(score({ use: 3, pass: 85 }, 30).toFixed(2), '5.04');
  assert.equal(score({ use: 2, pass: 80 }, 80).toFixed(1), '12.5');
  assert.deepEqual(usedOf(lim(10, 60), NOW), { pct: 60, label: 'week' });
  assert.equal(usedOf({ fiveHour: { usedPct: 99, resetsAt: NOW - 1 } }, NOW).pct, 0, 'reset since');
  assert.equal(usedOf(undefined, NOW).pct, 0, 'unknown counts as unused');
});

test('Auto: the lower score wins, and the reason says both', () => {
  assert.deepEqual(pick({ claude: lim(30, 10), codex: lim(20, 5) }), { tool: 'codex', model: 'gpt-6.2-sol', effort: 'medium', why: 'Codex: score 3.1, Claude 5.0' });
  assert.deepEqual(pick({ claude: lim(30, 10), codex: lim(80, 5) }), { tool: 'claude', model: 'sonnet', effort: 'medium', why: 'Claude: score 5.0, Codex 12.5' });
  assert.equal(pick({ level: 1 }).tool, 'codex', 'a tie goes to Codex');
  assert.equal(pick({ level: 5, claude: lim(80, 80) }).tool, 'claude');
});

test('limits: 90% leaves a tool out; with both full the job waits; one tool alone waits for its 5-hour limit only', () => {
  assert.deepEqual(pick({ claude: lim(10, 10), codex: lim(5, 92) }).why, 'Claude: the ChatGPT limit is at 92%');
  assert.deepEqual(pick({ claude: lim(93, 10), codex: lim(5, 80) }).why, 'Codex: the Claude limit is at 93%');
  assert.deepEqual(pick({ claude: lim(93, 10), codex: lim(5, 95) }), { wait: 'the usage limits (Claude 5h 93%, ChatGPT week 95%)' });
  assert.deepEqual(pick({ pick: 'claude', claude: lim(93, 10) }), { wait: 'the usage limit (5h 93%)' });
  assert.deepEqual(pick({ pick: 'codex', codex: lim(91, 10) }), { wait: 'the ChatGPT usage limit (5h 91%)' });
  assert.equal(pick({ pick: 'claude', claude: lim(10, 95) }).tool, 'claude');
});

test('a tool that cannot run: the other one gets the job and the reason is said; none: it waits', () => {
  const out = { ...OK, codex: { ok: false, why: 'not signed in' } };
  assert.deepEqual([pick({ tools: out }).tool, pick({ tools: out }).why], ['claude', 'Claude: Codex is not signed in']);
  assert.equal(pick({ tools: { ...OK, codex: { ok: false, why: '' } } }).why, '', 'without Codex there is nothing to explain');
  assert.deepEqual(pick({ tools: out, pick: 'codex' }), { wait: 'Codex (not signed in)' });
});

test('tool state: nothing is checked until Codex is marked; then installed and signed in both count', async () => {
  let n = 0;
  let codex = { installed: true, signedIn: false };
  const core = { env: {}, ui: {}, uiSettings() { return this.ui; } };
  const s = new ToolStates(core, { check: async () => { n++; return { claude: { installed: true, signedIn: true }, codex }; } });
  assert.deepEqual([s.get().codex.ok, n], [false, 0]);
  core.ui = { tools: { claude: true, codex: true, custom: false } };
  assert.equal(s.get(), null, 'the first check runs');
  assert.deepEqual((await s.ready()).codex, { ok: false, why: 'not signed in' });
  codex = { installed: true, signedIn: true };
  s.last.at = 0;
  s.get();
  await s.pending;
  assert.equal(s.get().codex.ok, true);
  core.ui = { tools: { claude: false, codex: true } };
  assert.equal(s.get().claude.ok, false);
  assert.equal(n, 2);
});
