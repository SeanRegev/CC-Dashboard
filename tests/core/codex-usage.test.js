// @ts-check
'use strict';
// core/codex-usage.js: the records are copied from a real session file of codex-cli 0.179, with limits filled in.
const test = require('node:test');
const assert = require('node:assert/strict');
const { parseTail, readCodexUsage } = require('../../packages/core/src/codex-usage');

const AT = '2026-12-19T00:30:00.000Z';
const count = (/** @type {any} */ limits, input = 64600) => JSON.stringify({ timestamp: AT, type: 'event_msg', payload: { type: 'token_count', info: { total_token_usage: { input_tokens: 90000, output_tokens: 1000, total_tokens: 91000 }, last_token_usage: { input_tokens: input, output_tokens: 500, total_tokens: input + 500 }, model_context_window: 258400 }, rate_limits: limits } });
const turn = JSON.stringify({ timestamp: AT, type: 'turn_context', payload: { model: 'gpt-6.3-astra' } });

test('context, total and model come from the last records; no limits without a plan', () => {
  const r = parseTail([turn, count(null, 10), count({ primary: null, secondary: null }), 'half a li'].join('\n'));
  assert.ok(r);
  assert.deepEqual(r.usage, { total: 91000, context: 64600, contextPct: 25, model: 'gpt-6.3-astra', contextWindow: 258400 });
  assert.equal(r.limits, null);
});

test('limits are told apart by their length, not by their name', () => {
  const five = { used_percent: 41.5, window_minutes: 300, resets_at: 1797650000 };
  const week = { used_percent: 12, window_minutes: 10080, resets_at: 1798000000 };
  const both = /** @type {any} */ (parseTail(count({ primary: five, secondary: week }))).limits;
  assert.deepEqual(both, { updatedAt: Date.parse(AT), fiveHour: { usedPct: 41.5, resetsAt: 1797650000000 }, sevenDay: { usedPct: 12, resetsAt: 1798000000000 } });
  const weekly = /** @type {any} */ (parseTail(count({ primary: week, secondary: null }))).limits;
  assert.equal(weekly.fiveHour, undefined);
  assert.equal(weekly.sevenDay.usedPct, 12);
});

test('an unknown format or a missing file gives null', () => {
  assert.equal(parseTail('{"type":"event_msg","payload":{"type":"token_count"}}\nnot json'), null);
  assert.equal(readCodexUsage('/no/such/file'), null);
});
