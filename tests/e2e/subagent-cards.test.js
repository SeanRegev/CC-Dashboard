// @ts-check
'use strict';
/**
 * End-to-end: subagent cards (M4 track C) in the real Electron app against the dev mock core
 * (static data: refactor-auth has 2 subagents, fix-flaky-tests 3 (running, done, failed), landing-copy 1; the
 * mock's models: Explore -> Haiku 4.5, Plan -> Opus 4.1, general -> its session's model).
 * Sidebar child cards, grid row, Terminals pane bar, click -> drawer on that subagent, keyboard, both themes.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { startMockCore } = require('../../packages/app/src/renderer/dev/mock-core.js');
const { launchApp, sleep } = require('../../packages/app/src/renderer/dev/cdp.js');

/** @type {Awaited<ReturnType<typeof startMockCore>>} */
let mock;
/** @type {Awaited<ReturnType<typeof launchApp>>} */
let app;
const q = (/** @type {string} */ sel) => JSON.stringify(sel);
const text = (/** @type {string} */ sel) => app.evaluate(`(document.querySelector(${q(sel)}) || {}).textContent || ''`);
const count = (/** @type {string} */ sel) => app.evaluate(`document.querySelectorAll(${q(sel)}).length`);
// ctx.openSubagent opens a "sub:<agent>/<sub>" tab (drawer only for a subagent not listed yet): accept either.
const drawerFor = () => app.evaluate(`(() => { const a = window.__cc.activityFor(); if (a) return a; const t = window.__cc.snapshot().tabs.filter((x) => String(x).startsWith('sub:')).pop(); if (!t) return null; const [agentId, subagentId] = String(t).slice(4).split('/'); return { agentId, subagentId }; })()`);
const OPENED = `window.__cc.activityFor() || window.__cc.snapshot().tabs.some((x) => String(x).startsWith('sub:'))`;
const VIEW_KEYS = { grid: ['G', 'KeyG'], board: ['B', 'KeyB'], terminals: ['T', 'KeyT'] };
// Closes what a click opened: the drawer and any subagent tab (the tab switches the window to Terminals), then goes back to `view`.
const closeOpened = async (/** @type {string} [view] */ view) => {
  // Close the drawer and every subagent tab, and keep closing until both really are gone: on slow CI runners one
  // click could land on an element that a render had just replaced, and the next test then read a stale drawer.
  await app.waitFor(`(() => {
    const d = document.getElementById('activity-drawer');
    const c = document.querySelector('.act-close');
    if (c && d && !d.hidden) c.click();
    for (const x of document.querySelectorAll('.tab.sub-tab .tab-close')) x.click();
    return !window.__cc.activityFor() && !window.__cc.snapshot().tabs.some((x) => String(x).startsWith('sub:'));
  })()`);
  if (view) { await app.press(VIEW_KEYS[view][0], { ctrl: true, shift: true, code: VIEW_KEYS[view][1] }); await app.waitFor(`window.__cc.snapshot().view === ${q(view)}`); }
};
const RA_SUB2 = 'a1f0c2e9d1b7a0002'; // refactor-auth: "Update middleware tests" (general-purpose, running, needs you)
const FF = 'fix-flaky-tests'; // "Map checkout fixtures" (Explore, running), "Plan the retry fix" (Plan, done), one failed
const FF_SUB1 = 'b2e1d3f0c2a8b0001';

/** Runs in the page: contrast of every text node inside the subagent cards against the background behind it. */
const AUDIT = `(() => {
  const parse = (c) => { const m = /rgba?\\(([^)]+)\\)/.exec(c); if (!m) return null; const p = m[1].split(/[ ,\\/]+/).filter(Boolean).map(Number); return { r: p[0], g: p[1], b: p[2], a: p.length > 3 ? p[3] : 1 }; };
  const lum = ({ r, g, b }) => { const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b); };
  const over = (t, b) => ({ r: t.r * t.a + b.r * (1 - t.a), g: t.g * t.a + b.g * (1 - t.a), b: t.b * t.a + b.b * (1 - t.a), a: 1 });
  const bgOf = (el) => { const layers = []; for (let e = el; e; e = e.parentElement) { const c = parse(getComputedStyle(e).backgroundColor); if (c && c.a > 0) { layers.push(c); if (c.a >= 1) break; } } let base = { r: 255, g: 255, b: 255, a: 1 }; for (let i = layers.length - 1; i >= 0; i--) base = over(layers[i], base); return base; };
  const out = [];
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  const seen = new Set();
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const el = n.parentElement;
    if (!el || seen.has(el) || !n.textContent.trim() || !el.closest('.sub-card, .sub-group, .sub-pill, .sub-done-toggle, .sub-tile, .sub-board-card, .tile-subs')) continue;
    seen.add(el);
    const r = el.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) continue;
    const cs = getComputedStyle(el);
    const fg = parse(cs.color); if (!fg) continue;
    const bg = bgOf(el);
    const a = lum(over(fg, bg)), b = lum(bg);
    out.push({ text: n.textContent.trim().slice(0, 40), cls: String(el.className).slice(0, 40), ratio: Math.round((Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05) * 100) / 100 });
  }
  return out;
})()`;

test.before(async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-e2e-subcards-'));
  mock = await startMockCore({ home, static: true });
  app = await launchApp({ env: { CC_HOME: home }, size: '1024x768' });
  await app.waitFor(`document.querySelectorAll('.agent-card').length === 5`, 20000);
  await app.waitFor(`document.querySelector('.agent-card[data-agent="refactor-auth"]')`, 10000);
  await app.waitFor(`document.querySelector('.sub-group[data-agent="refactor-auth"] .sub-card')`, 10000);
});

test.after(async () => {
  if (app) await app.close();
  if (mock) await mock.close();
});

test('sidebar: child cards under the session with icon, title, model, tool, time and state', async () => {
  const group = '.sub-group[data-agent="refactor-auth"]';
  assert.equal(await count(`${group} .sub-card`), 1, 'the running one; the done one is folded');
  assert.equal(await count(`${group} .sub-card .role-icon svg`), 1, 'the type has an icon');
  assert.match(await text(`${group} .sub-card .sub-card-title`), /Update middleware tests/);
  assert.match(await text(`${group} .sub-card .needs-badge`), /Needs you/, 'the needs-you badge of an agent card');
  assert.match(await text(`${group} .sub-card .card-activity`), /Bash npm install/, 'the activity line: its tool');
  assert.match(await text(`${group} .sub-card .sub-card-time`), /\d/);
  assert.equal(await count(`${group} .sub-card.needs`), 1, 'needs-you stands out');
  assert.equal(await text(`${group} .sub-done-toggle`), '▸ ✓ 1 done');
  assert.equal(await count('.sub-group[data-agent="docs-pass"]'), 0, 'no subagents, no group');
  // it sits under its own agent card
  assert.equal(await app.evaluate(`document.querySelector(${q(group)}).previousElementSibling.dataset.agent`), 'refactor-auth');
  // models: Explore -> Haiku 4.5 (running one of fix-flaky-tests), general -> the session's model
  const ff = `.sub-group[data-agent="${FF}"]`;
  assert.match(await app.evaluate(`document.querySelector(${q(`${ff} .sub-card.st-running`)}).title`), /Model: Haiku 4\.5/, 'the model sits in the tooltip');
  assert.equal(await count(`${ff} .sub-card.st-failed`), 1, 'a failed subagent keeps its card');
});

test('sidebar: "✓ N done" expands and folds; the group collapses; both are remembered after a re-render', async () => {
  const group = '.sub-group[data-agent="refactor-auth"]';
  await app.click(`${group} .sub-done-toggle`);
  await app.waitFor(`document.querySelectorAll(${q(`${group} .sub-card`)}).length === 2`);
  assert.equal(await text(`${group} .sub-done-toggle`), '▾ ✓ 1 done');
  assert.match(await text(`${group} .sub-card.st-done .sub-card-title`), /Find token call sites/);
  assert.equal(await count(`${group} .sub-card.st-done .dot.st-idle`), 1, 'a done subagent has the dot of an idle agent');
  await app.click(`${group} .sub-done-toggle`);
  await app.waitFor(`document.querySelectorAll(${q(`${group} .sub-card`)}).length === 1`);

  assert.equal(await app.evaluate(`document.querySelector(${q(`${group} .sub-group-head`)}).getAttribute('aria-expanded')`), 'true');
  await app.click(`${group} .sub-group-head`);
  await app.waitFor(`document.querySelector(${q(group)}).classList.contains('collapsed')`);
  assert.equal(await count(`${group} .sub-card`), 0);
  assert.match(await text(`${group} .sub-group-sum`), /1 running · 1 needs you · ✓ 1 done/, 'the summary stays on the head, with the needs-you count');
  // a re-render (switch spaces and back) keeps it collapsed; the choice lives in this window's storage
  assert.match(await app.evaluate(`localStorage.getItem('cc.sidebar.subagentsCollapsed')`), /refactor-auth/);
  await app.evaluate(`document.querySelector('#agents-all-spaces').click()`);
  await app.waitFor(`document.querySelector(${q(group)})`);
  assert.equal(await app.evaluate(`document.querySelector(${q(group)}).classList.contains('collapsed')`), true);
  await app.evaluate(`document.querySelector('#agents-this-space').click()`);
  await app.waitFor(`document.querySelector(${q(group)})`);
  await app.click(`${group} .sub-group-head`);
  await app.waitFor(`!document.querySelector(${q(group)}).classList.contains('collapsed')`);
  assert.equal(await count(`${group} .sub-card`), 1);
});

test('clicking a sidebar card opens that subagent (ctx.openSubagent), not the agent', async () => {
  await app.click(`.sub-group[data-agent="refactor-auth"] .sub-card`);
  await app.waitFor(OPENED);
  assert.deepEqual(await drawerFor(), { agentId: 'refactor-auth', subagentId: RA_SUB2 });
  await closeOpened();
});

test('cards act as buttons (like an agent card) with a readable label, reachable by keyboard', async () => {
  const sel = '.sub-group[data-agent="refactor-auth"] .sub-card';
  assert.equal(await app.evaluate(`document.querySelector(${q(sel)}).getAttribute('role')`), 'button');
  assert.equal(await app.evaluate(`document.querySelector(${q(sel)}).tabIndex`), 0);
  const label = await app.evaluate(`document.querySelector(${q(sel)}).getAttribute('aria-label')`);
  assert.match(label, /^General subagent: Update middleware tests, running, model Opus 4.1, needs you, /);
  // The sidebar can redraw (a new card, without focus) between two calls: focus again and retry.
  for (let i = 0; i < 5 && !(await app.evaluate(`!!(${OPENED})`)); i++) {
    assert.equal(await app.evaluate(`(() => { document.querySelector(${q(sel)}).focus(); return document.activeElement.className.includes('sub-card'); })()`), true);
    await app.press('Enter');
    await app.waitFor(OPENED, 1000).catch(() => {});
  }
  await app.waitFor(OPENED);
  assert.deepEqual(await drawerFor(), { agentId: 'refactor-auth', subagentId: RA_SUB2 });
  await closeOpened();
});

test('sidebar card: type badge, tokens and context in the tooltip, last reply line, dot like an agent', async () => {
  const card = `.sub-group[data-agent="${FF}"] .sub-card.st-running`;
  assert.equal(await count(`${card} .role-badge.sub-type`), 1);
  assert.match(await text(`${card} .role-badge.sub-type`), /Explore/);
  assert.match(await app.evaluate(`document.querySelector(${q(card)}).title`), /\d.* tokens used by this subagent.*Context about \d+% full/s, 'the numbers that do not fit the card');
  assert.equal(await count(`${card} .dot.st-working`), 1);
  assert.equal(await count(`${card} .card-row`), 1, 'the agent card lines');
  assert.equal(await count(`${card} .card-meta`), 1);
  assert.ok((await text(`${card} .card-activity`)).length > 3, 'the activity line shows what it does');
});

const FFSEL = `.tile[data-agent="${FF}"]`;
const SUBTILE = `.tile.sub-tile[data-sub="${FF_SUB1}"]`;

test('grid: running and failed subagents are full tiles right after their parent; done are folded', async () => {
  await app.press('G', { ctrl: true, shift: true, code: 'KeyG' });
  await app.waitFor(`document.querySelector(${q(SUBTILE)})`);
  const order = await app.evaluate(`[...document.querySelectorAll('.grid-tiles > .tile')].map((t) => t.dataset.agent || (t.dataset.sub ? 'sub:' + t.dataset.sub : 'ext'))`);
  const i = order.indexOf(FF);
  assert.ok(i >= 0);
  assert.equal(order[i + 1], `sub:${FF_SUB1}`, 'right after the parent');
  assert.equal(await count(`.tile.sub-tile[data-sub-agent="${FF}"]`), 2, 'running + failed; the done one is folded');
  assert.equal(await count(`.tile.sub-tile.st-failed`), 1);
  assert.equal(await count(`.tile.sub-tile.st-done`), 0);
  // looks like an agent tile
  assert.match(await text(`${SUBTILE} .tile-head .role-badge`), /Explore/);
  assert.match(await text(`${SUBTILE} .tile-name`), /Map checkout fixtures/);
  assert.equal(await text(`${SUBTILE} .tile-foot .sub-tile-model`), 'Haiku 4.5', 'the model sits in the foot, where an agent shows its task');
  assert.match(await text(`${SUBTILE} .sub-tile-of`), /subagent of fix-flaky-tests/);
  assert.equal(await count(`${SUBTILE} .tile-foot .sub-usage .gauge-bar`), 1);
  await app.waitFor(`document.querySelectorAll(${q(`${SUBTILE} .sub-line`)}).length >= 4`, 8000);
  assert.ok((await count(`${SUBTILE} .sub-line`)) <= 8, 'at most the last eight lines');
  assert.equal(await app.evaluate(`document.querySelector(${q(SUBTILE)}).getAttribute('role')`), 'button');
  assert.match(await app.evaluate(`document.querySelector(${q(SUBTILE)}).getAttribute('aria-label')`), /subagent of fix-flaky-tests/);
  // the parent shows the fold, the strip sits under the header
  assert.equal(await text(`${FFSEL} .tile-subs .sub-pill.done`), '✓ 1 done');
  assert.equal(await app.evaluate(`document.querySelector(${q(`${FFSEL} .tile-subs`)}).previousElementSibling.className`), 'tile-head');
  assert.equal(await count(`${FFSEL} .sub-card`), 0, 'the M4 small cards are gone');
  assert.equal(await app.evaluate(`document.querySelector('.tile[data-agent="docs-pass"] .tile-subs').hidden`), true, 'no done subagents, no strip');
});

test('grid: 1024x768 stays usable (no page overflow, subagent tiles are tile-sized and the grid scrolls)', async () => {
  const fit = await app.evaluate(`(() => {
    const sc = document.querySelector('.grid-scroll'); const t = document.querySelector(${q(SUBTILE)}); const r = t.getBoundingClientRect(); const p = document.querySelector(${q(FFSEL)}).getBoundingClientRect();
    return { pageOverflow: document.documentElement.scrollWidth > innerWidth, sameSize: Math.abs(r.height - p.height) < 2, h: Math.round(r.height), scrolls: sc.scrollHeight > sc.clientHeight, bodyH: Math.round(t.querySelector('.sub-tile-body').getBoundingClientRect().height) };
  })()`);
  assert.equal(fit.pageOverflow, false);
  assert.equal(fit.sameSize, true, 'a subagent tile is as big as an agent tile');
  assert.equal(fit.scrolls, true, 'more tiles than fit: the grid scrolls');
  assert.ok(fit.bodyH >= 60, `the transcript keeps room (${fit.bodyH}px)`);
});

test('grid: clicking or pressing Enter on a subagent tile opens that subagent; the done pill opens the log', async () => {
  await app.evaluate(`document.querySelector(${q(SUBTILE)}).scrollIntoView()`);
  await app.click(SUBTILE);
  await app.waitFor(OPENED);
  assert.deepEqual(await drawerFor(), { agentId: FF, subagentId: FF_SUB1 });
  assert.equal((await app.evaluate('window.__cc.snapshot()')).view, 'terminals', 'opening a subagent shows its tab');
  await closeOpened('grid');
  await app.evaluate(`document.querySelector(${q(SUBTILE)}).focus()`);
  await app.press('Enter');
  await app.waitFor(OPENED);
  assert.deepEqual(await drawerFor(), { agentId: FF, subagentId: FF_SUB1 });
  await closeOpened('grid');
  await app.click(`${FFSEL} .tile-subs .sub-pill.done`);
  await app.waitFor(`window.__cc.activityFor()`);
  assert.deepEqual(await app.evaluate('window.__cc.activityFor()'), { agentId: FF }, 'the done pill opens the whole log');
  await closeOpened();
});

test('grid: "Show finished" brings the done subagents back as tiles, remembered per window', async () => {
  await app.evaluate(`document.querySelector(${q(`${FFSEL} .sub-show-finished`)}).click()`);
  await app.waitFor(`document.querySelector('.tile.sub-tile.st-done[data-sub-agent="${FF}"]')`);
  assert.equal(await count(`.tile.sub-tile[data-sub-agent="${FF}"]`), 3);
  assert.equal(await text(`${FFSEL} .sub-show-finished`), 'Hide finished');
  assert.match(await app.evaluate(`localStorage.getItem('cc.subagents.showFinished')`), new RegExp(FF));
  await app.evaluate(`document.querySelector(${q(`${FFSEL} .sub-show-finished`)}).click()`);
  await app.waitFor(`!document.querySelector('.tile.sub-tile.st-done[data-sub-agent="${FF}"]')`);
  assert.equal(await text(`${FFSEL} .sub-show-finished`), 'Show finished');
});

test('board: running and failed subagents are cards in their column, marked with the parent; done hidden until "Show finished"', async () => {
  await app.press('B', { ctrl: true, shift: true, code: 'KeyB' });
  await app.waitFor(`window.__cc.snapshot().view === 'board'`);
  await app.waitFor(`document.querySelector('.sub-board-card')`);
  assert.equal(await count(`.board-col[data-col="working"] .sub-board-card[data-sub="${FF_SUB1}"]`), 1);
  assert.equal(await count(`.sub-board-card[data-sub="${RA_SUB2}"]`), 0, 'its request is on the agent\'s card');
  assert.match(await text('.board-card[data-agent="refactor-auth"] .appr-askedby'), /Update middleware tests/);
  assert.equal(await text('.board-col[data-col="needs"] .bch-count'), '2', 'the same number as the top bar');
  assert.match(await text('.needs-pill'), /^2 need you$/);
  assert.equal(await count(`.board-col[data-col="stopped"] .sub-board-card.st-failed`), 1);
  assert.equal(await count(`.sub-board-card.st-done`), 0);
  assert.match(await text(`.sub-board-card[data-sub="${FF_SUB1}"] .sub-of`), /subagent of fix-flaky-tests/);
  assert.match(await text(`.sub-board-card[data-sub="${FF_SUB1}"] .role-badge`), /Explore/);
  assert.equal(await count(`.sub-board-card[data-sub="${FF_SUB1}"] .sub-usage .gauge-bar`), 1);
  await app.click('#board-show-finished');
  await app.waitFor(`document.querySelector('.sub-board-card.st-done')`);
  assert.equal(await count(`.board-col[data-col="done"] .sub-board-card.st-done`), 2, 'the seeds finished: refactor-auth 1, fix-flaky-tests 1');
  await app.click('#board-show-finished');
  await app.waitFor(`!document.querySelector('.sub-board-card.st-done')`);
  await app.click(`.sub-board-card[data-sub="${FF_SUB1}"]`);
  await app.waitFor(OPENED);
  assert.deepEqual(await drawerFor(), { agentId: FF, subagentId: FF_SUB1 });
  await closeOpened('grid');
});

test('grid: a new subagent gets a tile at once, its elapsed time ticks, and finishing folds it away', async () => {
  await app.press('G', { ctrl: true, shift: true, code: 'KeyG' });
  const tile = `.tile[data-agent="${FF}"]`;
  const subs = mock.activity.subagents.get(FF);
  const startedAt = Date.now() - 5000;
  const NEW = 'b2e1d3f0c2a8b0009';
  subs.push({ id: NEW, agentId: FF, title: 'Scan the pricing page', type: 'Plan', model: 'opus', state: 'running', background: false, counts: { tools: 0, errors: 0 }, startedAt, updatedAt: startedAt });
  mock.broadcast('subagent.updated', { agentId: FF, subagent: { ...subs[subs.length - 1] } });
  const card = `.tile.sub-tile[data-sub="${NEW}"]`;
  await app.waitFor(`document.querySelector(${q(card)})`);
  assert.match(await text(`${card} .tile-name`), /Scan the pricing page/);
  assert.equal(await text(`${card} .sub-tile-model`), 'Opus');
  assert.equal(await app.evaluate(`document.querySelector(${q(card)}).previousElementSibling.dataset.sub !== undefined || document.querySelector(${q(card)}).previousElementSibling.dataset.agent === ${q(FF)}`), true, 'placed after its parent group');
  const t1 = await text(`${card} .sub-card-time`);
  await app.waitFor(`document.querySelector(${q(`${card} .sub-card-time`)}).textContent !== ${q(t1)}`, 4000);
  // a line it prints shows in the tile
  mock.broadcast('subagent.output', { agentId: FF, subagentId: NEW, lines: [{ seq: 1, at: Date.now(), kind: 'text', text: 'Found the pricing table' }] });
  await app.waitFor(`document.querySelector(${q(card)}).textContent.includes('Found the pricing table')`, 4000);
  // it finishes: the tile goes, the parent's fold counts it
  subs[subs.length - 1].state = 'done';
  subs[subs.length - 1].endedAt = Date.now();
  mock.broadcast('subagent.updated', { agentId: FF, subagent: { ...subs[subs.length - 1] } });
  await app.waitFor(`!document.querySelector(${q(card)})`);
  await app.waitFor(`document.querySelector(${q(`${tile} .tile-subs .sub-pill.done`)}).textContent === '✓ 2 done'`);
});

test('Terminals pane: a bar under the pane header with the same cards; hidden for a session without subagents', async () => {
  await app.press('T', { ctrl: true, shift: true, code: 'KeyT' });
  await app.evaluate(`document.querySelector('.agent-card[data-agent="refactor-auth"]').click()`);
  await app.waitFor(`document.querySelector('.pane-sub .sub-card')`, 10000);
  assert.equal(await app.evaluate(`document.querySelector('.pane-sub').previousElementSibling.className`), 'pane-head');
  assert.match(await text('.pane-sub .sub-card .sub-card-title'), /Update middleware tests/);
  assert.equal(await text('.pane-sub .sub-pill.done'), '✓ 1 done');
  await app.click('.pane-sub .sub-card');
  await app.waitFor(OPENED);
  assert.deepEqual(await drawerFor(), { agentId: 'refactor-auth', subagentId: RA_SUB2 });
  await closeOpened();
  await app.evaluate(`document.querySelector('.agent-card[data-agent="docs-pass"]').click()`);
  await app.waitFor(`!document.querySelector('.pane-sub .sub-card')`, 10000);
  assert.equal(await app.evaluate(`getComputedStyle(document.querySelector('.pane-sub')).display`), 'none');
});

test('outside sessions show their subagents in the sidebar too', async () => {
  await app.evaluate(`document.querySelector('.space[data-space="cc-dashboard"]').click()`);
  await app.waitFor(`document.querySelector('.ext-block .sub-group .sub-card')`, 10000);
  assert.match(await text('.ext-block .sub-group .sub-card .sub-card-title'), /Collect review threads/);
  assert.match(await app.evaluate(`document.querySelector('.ext-block .sub-group .sub-card').title`), /Model: Haiku 4\.5/);
  await app.click('.ext-block .sub-group .sub-card');
  await app.waitFor(OPENED);
  const f = await drawerFor();
  assert.match(f.agentId, /^ext:/);
  assert.ok(f.subagentId);
  await closeOpened();
});

for (const theme of ['dark', 'light']) {
  test(`cards are readable in the ${theme} theme (sidebar, grid, pane bar)`, async () => {
    await app.press(',', { ctrl: true, code: 'Comma', keyCode: 188 });
    await app.waitFor(`document.querySelector('[data-modal="settings"]')`);
    await app.click(`[data-name="theme"] [data-value="${theme}"]`);
    await app.waitFor(`document.documentElement.dataset.theme === ${q(theme)}`);
    await app.press('Escape');
    await app.waitFor(`!document.querySelector('[data-modal]')`);
    for (const view of ['terminals', 'grid', 'board']) {
      await app.press(view === 'grid' ? 'G' : view === 'board' ? 'B' : 'T', { ctrl: true, shift: true, code: view === 'grid' ? 'KeyG' : view === 'board' ? 'KeyB' : 'KeyT' });
      await app.waitFor(`window.__cc.snapshot().view === ${q(view)}`);
      await app.waitFor(`document.querySelector('.sub-group .sub-card')`);
      await app.evaluate(`document.querySelector('.sub-done-toggle') && document.querySelector('.sub-done-toggle').getAttribute('aria-expanded') === 'false' && document.querySelector('.sub-done-toggle').click()`);
      await app.evaluate(`(() => { const b = document.querySelector('.sub-show-finished[aria-pressed="false"], #board-show-finished[aria-pressed="false"]'); if (b) b.click(); })()`);
      await sleep(400);
      fs.mkdirSync(path.join(__dirname, '..', '..', 'test-results'), { recursive: true });
      await app.screenshot(path.join(__dirname, '..', '..', 'test-results', `m6c-${theme}-${view}.png`));
      /** @type {Array<{text:string, cls:string, ratio:number}>} */
      const rows = await app.evaluate(AUDIT);
      assert.ok(rows.length > 10, 'the audit saw the cards');
      const bad = rows.filter((r) => r.ratio < 4.5);
      assert.deepEqual(bad.map((r) => `${r.text} (${r.cls}) ${r.ratio}`), [], `${theme} ${view}: unreadable text`);
    }
  });
}
