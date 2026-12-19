// @ts-check
'use strict';
/**
 * End-to-end: the M5 top bar against the dev mock core. Layout (no overlap at 1024 px with 10 tabs, with and
 * without the needs-you pill), the View menu and its keyboard, the two usage gauges and their colours, both
 * themes, contrast of the top bar's text. Screenshots go to $CC_SHOT_DIR (default test-results/).
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { startMockCore } = require('../../packages/app/src/renderer/dev/mock-core.js');
const { launchApp, sleep } = require('../../packages/app/src/renderer/dev/cdp.js');

const OUT = process.env.CC_SHOT_DIR || path.join(__dirname, '..', '..', 'test-results');
const q = (/** @type {string} */ s) => JSON.stringify(s);

/** Contrast of every visible text node in the top bar and the open View menu. */
const AUDIT = `(() => {
  const parse = (c) => { const m = /rgba?\\(([^)]+)\\)/.exec(c); if (!m) return null; const p = m[1].split(/[ ,\\/]+/).filter(Boolean).map(Number); return { r: p[0], g: p[1], b: p[2], a: p.length > 3 ? p[3] : 1 }; };
  const lum = ({ r, g, b }) => { const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b); };
  const over = (top, bottom) => ({ r: top.r * top.a + bottom.r * (1 - top.a), g: top.g * top.a + bottom.g * (1 - top.a), b: top.b * top.a + bottom.b * (1 - top.a), a: 1 });
  const bgOf = (el) => { const layers = []; for (let e = el; e; e = e.parentElement) { const c = parse(getComputedStyle(e).backgroundColor); if (c && c.a > 0) { layers.push(c); if (c.a >= 1) break; } } let base = { r: 255, g: 255, b: 255, a: 1 }; for (let i = layers.length - 1; i >= 0; i--) base = over(layers[i], base); return base; };
  const out = [];
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const el = n.parentElement;
    if (!el || !n.textContent.trim() || !el.closest('.usage-meter, .view-btn, .view-menu, .needs-pill, .crumb, .brand')) continue;
    const cs = getComputedStyle(el);
    const r = el.getBoundingClientRect();
    if (cs.display === 'none' || cs.visibility === 'hidden' || r.width < 2 || r.height < 2) continue;
    const fg = parse(cs.color); if (!fg) continue;
    const bg = bgOf(el);
    const a = lum(over(fg, bg)), b = lum(bg);
    out.push({ text: n.textContent.trim().slice(0, 30), cls: String(el.className).slice(0, 30), ratio: Math.round(((Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)) * 100) / 100 });
  }
  return out;
})()`;

/** Rects of the top-bar parts, left to right, for the ones that exist. */
const RECTS = `(() => {
  const parts = [['brand', '.brand'], ['crumb', '#crumb'], ['tabs', '#tabs'], ['sep', '.top-sep'], ['meter', '#usage-meter'], ['view', '#view-btn'], ['pill', '.needs-pill'], ['split', '#btn-split'], ['menu', '#btn-menu']];
  const out = [];
  for (const [name, sel] of parts) {
    const el = document.querySelector(sel);
    if (!el) continue;
    const r = el.getBoundingClientRect();
    out.push({ name, left: r.left, right: r.right, top: r.top, bottom: r.bottom, w: r.width });
  }
  const bar = document.getElementById('topbar');
  const pr = parseFloat(getComputedStyle(bar).paddingRight) || 0;
  return { parts: out, barRight: bar.getBoundingClientRect().right - pr, tabs: document.querySelectorAll('.tab').length, scrolls: document.getElementById('tabs').scrollWidth > document.getElementById('tabs').clientWidth };
})()`;

/** @param {{many?: number, size: string}} o */
async function boot(o, t) {
  fs.mkdirSync(OUT, { recursive: true });
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-e2e-topbar-'));
  const mock = await startMockCore({ home, static: true, many: o.many });
  const app = await launchApp({ env: { CC_HOME: home }, size: o.size });
  t.after(async () => { await app.close(); await mock.close(); try { fs.rmSync(home, { recursive: true, force: true }); } catch { /* locks */ } });
  await app.waitFor(`document.querySelectorAll('.agent-card').length >= 5 && document.getElementById('usage-meter')`, 20000);
  return { app, mock };
}

/** @param {any} app @param {string} theme */
async function setTheme(app, theme) {
  await app.press(',', { ctrl: true, code: 'Comma', keyCode: 188 });
  await app.waitFor(`document.querySelector('[data-modal="settings"]')`);
  await app.click(`[data-name="theme"] [data-value="${theme}"]`);
  await app.waitFor(`document.documentElement.dataset.theme === ${q(theme)}`);
  await app.press('Escape');
  await app.waitFor(`!document.querySelector('[data-modal]')`);
}

/** Open the first n agents as tabs. @param {any} app @param {number} n @param {string} [space] */
async function openTabs(app, n, space) {
  if (space) {
    await app.click(`.space[data-space="${space}"]`);
    await app.waitFor(`document.querySelectorAll('.agent-card[data-agent]').length >= ${n}`, 10000);
  }
  const ids = await app.evaluate(`[...document.querySelectorAll('.agent-card[data-agent]')].slice(0, ${n}).map((c) => c.dataset.agent)`);
  for (const id of ids) {
    await app.click(`.agent-card[data-agent="${id}"]`);
    await app.waitFor(`document.querySelector('.tab[data-agent="${id}"].active')`);
  }
  await app.waitFor(`document.querySelectorAll('.tab').length === ${ids.length}`);
}

/** @param {{parts: Array<{name:string,left:number,right:number,top:number,bottom:number}>, barRight:number}} r @param {string} what */
function assertNoOverlap(r, what) {
  const names = r.parts.map((p) => p.name);
  for (const need of ['brand', 'tabs', 'meter', 'view', 'split', 'menu']) assert.ok(names.includes(need), `${what}: ${need} is in the top bar (${names})`);
  for (let i = 1; i < r.parts.length; i++) {
    const a = r.parts[i - 1], b = r.parts[i];
    assert.ok(a.right <= b.left + 0.5, `${what}: ${a.name} (right ${a.right}) overlaps ${b.name} (left ${b.left})`);
  }
  const last = r.parts[r.parts.length - 1];
  assert.ok(last.right <= r.barRight + 0.5, `${what}: ${last.name} runs into the window controls`);
  const tabs = /** @type {any} */ (r.parts.find((p) => p.name === 'tabs'));
  assert.ok(tabs.right - tabs.left > 60, `${what}: the tabs keep some room (${tabs.right - tabs.left}px)`);
  for (const p of r.parts) assert.ok(p.top >= -0.5 && p.bottom <= 44.5, `${what}: ${p.name} stays inside the 44px bar`);
}

test('top bar: no overlap at 1024 px with 10 tabs, with and without the needs-you pill; tabs scroll sideways', { timeout: 120000 }, async (t) => {
  const { app, mock } = await boot({ many: 10, size: '1024x768' }, t);
  assert.equal(await app.evaluate('innerWidth'), 1024);
  await openTabs(app, 10, 'big-project');

  await app.waitFor(`document.querySelector('.needs-pill')`);
  const withPill = await app.evaluate(RECTS);
  assert.equal(withPill.tabs, 10);
  assert.ok(withPill.scrolls, 'ten tabs do not fit: the row scrolls sideways');
  assertNoOverlap(withPill, 'with the pill');
  assert.ok(withPill.parts.some((/** @type {any} */ p) => p.name === 'crumb'), 'the space name is back on small windows');
  fs.mkdirSync(OUT, { recursive: true });
  await app.screenshot(path.join(OUT, 'topbar-dark-pill-1024.png'));

  // nobody needs you any more: the pill goes, the rest still fits
  const needy = await app.evaluate(`[...document.querySelectorAll('.agent-card.st-needs_you')].map((c) => c.dataset.agent)`);
  for (const id of [...needy, 'refactor-auth', 'etl-retry']) mock.setStatus(id, { state: 'idle' });
  await app.waitFor(`!document.querySelector('.needs-pill')`, 10000);
  const without = await app.evaluate(RECTS);
  assertNoOverlap(without, 'without the pill');

  // the tab row, not the bar, is what scrolls: nothing of the right group moves when a later tab is shown
  await app.evaluate(`document.getElementById('tabs').scrollLeft = 99999`);
  assertNoOverlap(await app.evaluate(RECTS), 'tabs scrolled');
});

test('View menu: label is the current view, list from VIEW_NAMES, keyboard (Enter, arrows, Esc), focus returns', { timeout: 90000 }, async (t) => {
  const { app } = await boot({ size: '1024x768' }, t);
  const label = () => app.evaluate(`document.querySelector('#view-btn .view-btn-label').textContent`);
  const focused = () => app.evaluate(`document.activeElement && (document.activeElement.id || document.activeElement.dataset.view || document.activeElement.className)`);
  assert.equal(await app.evaluate(`document.querySelectorAll('.view-switch').length`), 0, 'the button row is gone');
  await app.view('grid');
  await app.waitFor(`window.__cc.snapshot().view === 'grid'`);
  assert.equal(await label(), 'Grid');

  // keyboard: Enter opens on the checked item
  await app.evaluate(`document.getElementById('view-btn').focus()`);
  await app.press('Enter');
  await app.waitFor(`document.querySelector('.view-menu')`);
  assert.equal(await app.evaluate(`document.getElementById('view-btn').getAttribute('aria-expanded')`), 'true');
  const items = await app.evaluate(`[...document.querySelectorAll('.view-menu .view-item')].map((b) => ({ view: b.dataset.view, text: b.querySelector('.view-name').textContent, key: b.querySelector('.view-key').textContent, checked: b.getAttribute('aria-checked') }))`);
  assert.deepEqual(items.map((/** @type {any} */ i) => i.text), ['Terminals', 'Grid', 'Board', 'Tasks', 'Inbox', 'Library', 'Tools', 'Dashboards']);
  assert.ok(!items.some((/** @type {any} */ i) => i.view === 'usage'), 'Usage is not a view');
  assert.deepEqual(items.filter((/** @type {any} */ i) => i.checked === 'true').map((/** @type {any} */ i) => i.view), ['grid']);
  assert.match(items[1].key, /^(Ctrl|Cmd)\+Shift\+G$/);
  assert.match(await app.evaluate(`document.querySelector('.view-item[data-view="inbox"]').innerText`), /\d/, 'Inbox shows how many need you');
  assert.equal(await focused(), 'grid');

  await app.press('ArrowDown', { code: 'ArrowDown', keyCode: 40 });
  assert.equal(await focused(), 'board');
  await app.press('ArrowUp', { code: 'ArrowUp', keyCode: 38 });
  await app.press('ArrowUp', { code: 'ArrowUp', keyCode: 38 });
  assert.equal(await focused(), 'terminals');
  await app.press('ArrowUp', { code: 'ArrowUp', keyCode: 38 });
  assert.equal(await focused(), 'dashboards', 'wraps around');

  // Esc closes and focus returns to the button
  await app.press('Escape');
  await app.waitFor(`!document.querySelector('.view-menu')`);
  assert.equal(await focused(), 'view-btn');
  assert.equal(await app.evaluate(`window.__cc.snapshot().view`), 'grid', 'Esc changes nothing');

  // Enter on an item picks it
  await app.press('Enter');
  await app.waitFor(`document.querySelector('.view-menu')`);
  await app.press('ArrowDown', { code: 'ArrowDown', keyCode: 40 });
  await app.press('Enter');
  await app.waitFor(`window.__cc.snapshot().view === 'board' && !document.querySelector('.view-menu')`);
  assert.equal(await label(), 'Board');

  // Space picks too; ArrowDown on the button opens it
  await app.evaluate(`document.getElementById('view-btn').focus()`);
  await app.press('ArrowDown', { code: 'ArrowDown', keyCode: 40 });
  await app.waitFor(`document.querySelector('.view-menu')`);
  await app.press('End', { code: 'End', keyCode: 35 });
  await app.press(' ', { code: 'Space', keyCode: 32 });
  await app.waitFor(`window.__cc.snapshot().view === 'dashboards'`);
  assert.equal(await label(), 'Dashboards');

  // a click outside closes it
  await app.click('#view-btn');
  await app.waitFor(`document.querySelector('.view-menu')`);
  await app.evaluate(`document.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))`);
  await app.waitFor(`!document.querySelector('.view-menu')`);
});

test('Usage lives in Dashboards: Ctrl+Shift+U and a click on the meter open it scrolled to the section', { timeout: 90000 }, async (t) => {
  const { app } = await boot({ size: '1024x768' }, t);
  await app.press('u', { ctrl: true, shift: true, code: 'KeyU' });
  await app.waitFor(`window.__cc.snapshot().view === 'dashboards' && document.querySelector('#usage-section .usage-table')`, 10000);
  assert.equal(await app.evaluate(`document.querySelector('#usage-section h2').textContent`), 'Usage — API-equivalent estimate');
  const inView = `(() => { const s = document.getElementById('usage-section').getBoundingClientRect(), v = document.getElementById('view-host').getBoundingClientRect(); return s.top >= v.top - 2 && s.top < v.top + 60; })()`;
  await app.waitFor(inView, 5000);
  await app.view('grid');
  await app.waitFor(`window.__cc.snapshot().view === 'grid'`);
  await app.click('#usage-meter');
  await app.waitFor(`window.__cc.snapshot().view === 'dashboards'`);
  await app.waitFor(inView, 5000);
});

test('usage meter: two gauges, each coloured by its own percentage; contrast and screenshots in both themes', { timeout: 150000 }, async (t) => {
  const { app, mock } = await boot({ many: 4, size: '1024x768' }, t);
  await openTabs(app, 3);
  const limits = (/** @type {number} */ five, /** @type {number} */ week) => ({
    fiveHour: { usedPct: five, resetsAt: Date.now() + 3600e3 }, sevenDay: { usedPct: week, resetsAt: Date.now() + 86400e3 }, updatedAt: Date.now(), fromAgentId: 'refactor-auth',
  });
  const gauge = (/** @type {string} */ win) => app.evaluate(`(() => { const g = document.querySelector('#usage-meter .ug[data-win="${win}"]'); return g ? { level: g.dataset.level, pct: g.querySelector('.ug-pct').textContent, fill: g.querySelector('.ug-fill').style.width, color: getComputedStyle(g.querySelector('.ug-fill')).backgroundColor } : null; })()`);

  for (const theme of ['dark', 'light']) {
    await setTheme(app, theme);
    const seen = new Set();
    for (const [five, week, lf, lw] of [[10, 70, 'green', 'orange'], [40, 95, 'yellow', 'red'], [70, 33, 'orange', 'yellow'], [95, 20, 'red', 'green']]) {
      mock.usage.setLimits(limits(five, week));
      await app.waitFor(`document.querySelector('#usage-meter .ug[data-win="five"]').querySelector('.ug-pct').textContent === '${five}%'`, 10000);
      const f = await gauge('five'), w = await gauge('week');
      assert.equal(f.level, lf, `${theme}: 5h at ${five}%`);
      assert.equal(w.level, lw, `${theme}: week at ${week}%`);
      assert.equal(f.fill, `${five}%`);
      assert.equal(w.pct, `${week}%`);
      seen.add(f.color).add(w.color);
      await sleep(600); // the fill transition
      const bad = (await app.evaluate(AUDIT)).filter((/** @type {any} */ r) => r.ratio < 4.5);
      assert.deepEqual(bad.map((/** @type {any} */ r) => `${r.text} (${r.cls}) ${r.ratio}`), [], `${theme} ${five}/${week}: text under 4.5:1`);
    }
    assert.equal(seen.size, 4, `${theme}: four distinct colours`);

    mock.usage.setLimits(limits(62, 31));
    await app.waitFor(`document.querySelector('#usage-meter .ug[data-win="five"] .ug-pct').textContent === '62%'`, 10000);
    await sleep(700);
    await app.screenshot(path.join(OUT, `topbar-${theme}-1024.png`));
    // with the menu open
    await app.click('#view-btn');
    await app.waitFor(`document.querySelector('.view-menu')`);
    const bad = (await app.evaluate(AUDIT)).filter((/** @type {any} */ r) => r.ratio < 4.5);
    assert.deepEqual(bad.map((/** @type {any} */ r) => `${r.text} (${r.cls}) ${r.ratio}`), [], `${theme}: View menu text under 4.5:1`);
    await app.screenshot(path.join(OUT, `topbar-${theme}-menu-1024.png`));
    await app.press('Escape');
    await app.waitFor(`!document.querySelector('.view-menu')`);
  }
});
