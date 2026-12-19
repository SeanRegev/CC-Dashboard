// @ts-check
const { test, before } = require('node:test');
const assert = require('node:assert/strict');

/** @type {any} */ let L;
before(async () => { L = await import('../../packages/app/src/renderer/logic.js'); });
const a = (/** @type {string} */ state) => ({ status: { state } });

test('waitingCount: your agents plus outside sessions that wait, once each', () => {
  assert.equal(L.waitingCount([]), 0);
  assert.equal(L.waitingCount([a('needs_you'), a('working'), {}, a('needs_you')]), 2);
  assert.equal(L.waitingCount(new Map([['x', a('needs_you')]]).values(), [{ state: 'needs_you' }, { state: 'idle' }]), 2);
});

test('answeredInMain: only where the main area really shows that agent', () => {
  const o = (/** @type {any} */ x) => ({ inPane: false, inSpace: false, boardAll: false, ...x });
  assert.equal(L.answeredInMain('terminals', o({ inPane: true })), true);
  assert.equal(L.answeredInMain('terminals', o({ inSpace: true })), false);
  assert.equal(L.answeredInMain('grid', o({ inSpace: true })), true);
  assert.equal(L.answeredInMain('grid', o({ inPane: true })), false, 'another space: its tile is not on screen');
  assert.equal(L.answeredInMain('board', o({})), false);
  assert.equal(L.answeredInMain('board', o({ inSpace: true })), true);
  assert.equal(L.answeredInMain('board', o({ boardAll: true })), true);
  assert.equal(L.answeredInMain('inbox', o({})), true);
  for (const v of ['tasks', 'library', 'tools', 'dashboards']) assert.equal(L.answeredInMain(v, o({ inPane: true, inSpace: true, boardAll: true })), false, v);
});
