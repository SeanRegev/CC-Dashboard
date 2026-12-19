// @ts-check
'use strict';
/**
 * End-to-end: a subagent looks like an agent (sidebar card, grid tile, board card). It compares computed styles and
 * sizes of an agent's element and a subagent's in the real app against the dev mock core (static data: running,
 * needs-you, failed and done subagents), in both themes.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { startMockCore } = require('../../packages/app/src/renderer/dev/mock-core.js');
const { launchApp } = require('../../packages/app/src/renderer/dev/cdp.js');

/** @type {Awaited<ReturnType<typeof startMockCore>>} */
let mock;
/** @type {Awaited<ReturnType<typeof launchApp>>} */
let app;
const q = (/** @type {string} */ sel) => JSON.stringify(sel);

const BOX = ['paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft', 'borderTopWidth', 'borderTopStyle', 'borderTopLeftRadius', 'boxSizing', 'display', 'flexDirection', 'gap'];
const TEXT = ['fontSize', 'fontWeight', 'fontFamily', 'lineHeight', 'textOverflow', 'whiteSpace'];

/**
 * Computed styles of two elements, found by a selector each (the first match of `an` / `bn`).
 * @param {string} an @param {string} bn @param {string[]} props
 */
async function styles(an, bn, props) {
  return app.evaluate(`(() => {
    const pick = (sel) => { const e = document.querySelector(sel); if (!e) return null; const cs = getComputedStyle(e); const r = e.getBoundingClientRect(); const o = { _h: Math.round(r.height), _w: Math.round(r.width) }; for (const p of ${JSON.stringify(props)}) o[p] = cs[p]; return o; };
    return { a: pick(${q(an)}), b: pick(${q(bn)}) };
  })()`);
}

/** @param {string} what @param {string} an @param {string} bn @param {string[]} props @param {{height?: number}} [opts] */
async function same(what, an, bn, props, opts = {}) {
  const { a, b } = await styles(an, bn, props);
  assert.ok(a, `${what}: agent element ${an} exists`);
  assert.ok(b, `${what}: subagent element ${bn} exists`);
  for (const p of props) assert.equal(b[p], a[p], `${what}: ${p} (agent ${a[p]}, subagent ${b[p]})`);
  if (opts.height != null) assert.ok(Math.abs(a._h - b._h) <= opts.height, `${what}: height (agent ${a._h}px, subagent ${b._h}px)`);
}

const BADGE = ['height', 'paddingLeft', 'paddingRight', 'borderTopLeftRadius', 'borderTopWidth', 'fontSize', 'fontWeight', 'lineHeight', 'display', 'gap'];
const DOT = ['width', 'height', 'borderTopLeftRadius'];

// Agents with the same lines as a subagent (no task row, no approval buttons) to compare with: api-client, landing-copy.
const A_CARD = '.agent-card[data-agent="api-client"]';
const S_CARD = '.sub-group[data-agent="fix-flaky-tests"] .sub-card.full.st-running';

test.before(async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-e2e-sublook-'));
  mock = await startMockCore({ home, static: true });
  app = await launchApp({ env: { CC_HOME: home }, size: '1280x900' });
  await app.waitFor(`document.querySelectorAll('.agent-card').length === 5`, 20000);
  await app.waitFor(`document.querySelector(${q(S_CARD)})`, 10000);
});

test.after(async () => {
  if (app) await app.close();
  if (mock) await mock.close();
});

for (const theme of ['dark', 'light']) {
  test(`${theme}: setup theme`, async () => {
    await app.evaluate(`document.documentElement.dataset.theme = ${q(theme)}`);
    // The computer's own mouse pointer may rest on a tile, which lights its border: a clear sheet over the page catches it.
    await app.evaluate(`(() => { if (document.getElementById('no-mouse')) return; const d = document.createElement('div'); d.id = 'no-mouse'; d.style.cssText = 'position:fixed;inset:0;z-index:2147483647'; document.body.append(d); const s = document.createElement('style'); s.textContent = '.tile{transition:none!important}'; document.head.append(s); })()`);
  });

  test(`${theme}: sidebar: a subagent card is an agent card (box, text, badge, dot, time)`, async () => {
    await app.evaluate(`document.querySelector('#agents-this-space') && document.querySelector('#agents-this-space').click()`);
    await same('card', A_CARD, S_CARD, BOX, { height: 3 });
    await same('name', `${A_CARD} .agent-name`, `${S_CARD} .agent-name`, TEXT);
    await same('time', `${A_CARD} .card-time`, `${S_CARD} .card-time`, [...TEXT, 'color']);
    await same('activity', `${A_CARD} .card-activity`, `${S_CARD} .card-activity`, TEXT);
    await same('badge', `${A_CARD} .role-badge`, `${S_CARD} .role-badge`, BADGE);
    await same('dot', `${A_CARD} .dot`, `${S_CARD} .dot`, DOT);
    await same('working dot colour', '.agent-card[data-agent="fix-flaky-tests"] .dot.st-working', `${S_CARD} .dot.st-working`, ['backgroundColor', 'boxShadow']);
    // the same line structure
    const rows = await app.evaluate(`[${q(A_CARD)}, ${q(S_CARD)}].map((s) => [...document.querySelector(s).children].map((c) => c.className.split(' ')[0]))`);
    assert.deepEqual(rows[1], rows[0], 'row structure: card-row, card-meta');
  });

  test(`${theme}: sidebar: needs-you and failed state colours match an agent's`, async () => {
    const needsA = '.agent-card.st-needs_you', needsS = '.sub-card.full.st-needs_you';
    await app.waitFor(`document.querySelector(${q(needsA)}) && document.querySelector(${q(needsS)})`, 10000);
    await same('needs card', needsA, needsS, ['backgroundColor', 'borderTopColor', ...BOX], {});
    await same('needs badge', `${needsA} .needs-badge`, `${needsS} .needs-badge`, [...BADGE, 'color', 'backgroundColor']);
    const failed = await app.evaluate(`!!document.querySelector('.sub-card.full.st-failed .dot')`);
    assert.ok(failed, 'a failed subagent has a dot');
  });

  test(`${theme}: sidebar: an indented thin line shows the parent`, async () => {
    const g = await app.evaluate(`(() => { const e = document.querySelector('.sub-group[data-agent="fix-flaky-tests"]'); const cs = getComputedStyle(e); return { ml: parseFloat(cs.marginLeft), bw: parseFloat(cs.borderLeftWidth) }; })()`);
    assert.ok(g.ml > 0 && g.ml <= 20, 'a slight indent');
    assert.ok(g.bw > 0 && g.bw <= 2, 'a thin line');
  });

  test(`${theme}: grid: a subagent tile is an agent tile (size, head, badge, foot)`, async () => {
    await app.press('G', { ctrl: true, shift: true, code: 'KeyG' });
    await app.waitFor(`window.__cc.snapshot().view === 'grid' && document.querySelector('.tile.sub-tile.st-running')`, 10000);
    const A = '.tile[data-agent="api-client"]', S = '.tile.sub-tile.st-running[data-sub-agent="fix-flaky-tests"]';
    await same('tile', A, S, [...BOX, 'overflow'], { height: 2 });
    await same('head', `${A} .tile-head`, `${S} .tile-head`, [...BOX, 'minHeight', 'borderBottomWidth'], { height: 2 });
    await same('name', `${A} .tile-name`, `${S} .tile-name`, TEXT);
    await same('activity', `${A} .tile-activity`, `${S} .tile-activity`, TEXT);
    await same('time', `${A} .tile-time`, `${S} .tile-time`, [...TEXT, 'color']);
    await same('badge', `${A} .role-badge`, `${S} .role-badge`, BADGE);
    await same('dot', `${A} .tile-head .dot`, `${S} .tile-head .dot`, DOT);
    await same('foot', `${A} .tile-foot`, `${S} .tile-foot`, [...BOX, 'fontSize', 'height'], { height: 1 });
    await same('context gauge', `${A} .tile-ctx`, `${S} .tile-ctx`, ['display', 'gap', 'fontSize']);
  });

  test(`${theme}: grid: needs-you tile has an agent's needs-you border`, async () => {
    await app.waitFor(`document.querySelector('.tile.sub-tile.st-needs_you') && document.querySelector('.tile.st-needs_you:not(.sub-tile)')`, 10000);
    await same('needs tile', '.tile.st-needs_you:not(.sub-tile)', '.tile.sub-tile.st-needs_you', ['borderLeftColor', 'borderLeftWidth', 'borderRightColor', 'borderBottomColor']);
  });

  test(`${theme}: board: a subagent card is an agent card (box, text, badge, dot, foot)`, async () => {
    await app.press('B', { ctrl: true, shift: true, code: 'KeyB' });
    await app.waitFor(`window.__cc.snapshot().view === 'board' && document.querySelector('.sub-board-card')`, 10000);
    const A = '.board-card[data-agent="landing-copy"]', S = '.sub-board-card[data-sub="b2e1d3f0c2a8b0001"]';
    await same('card', A, S, [...BOX, 'cursor'], { height: 3 });
    await same('top', `${A} .bc-top`, `${S} .bc-top`, ['display', 'gap']);
    await same('name', `${A} .bc-name`, `${S} .bc-name`, TEXT);
    await same('time', `${A} .bc-time`, `${S} .bc-time`, [...TEXT, 'color']);
    await same('badge', `${A} .role-badge`, `${S} .role-badge`, BADGE);
    await same('dot', `${A} .dot`, `${S} .dot`, DOT);
    await same('activity', `${A} .bc-activity`, `${S} .bc-activity`, TEXT);
    await same('ctx', `${A} .bc-ctx`, `${S} .bc-ctx`, ['display', 'gap', 'fontSize']);
    assert.equal(await app.evaluate(`document.querySelectorAll('.sub-board-card.st-needs_you').length`), 0, 'a subagent that asks is on its agent\'s card, not a second one');
    // a subagent card is marked with its parent
    assert.match(await app.evaluate(`document.querySelector(${q(S)}).textContent`), /subagent of fix-flaky-tests/);
  });
}
