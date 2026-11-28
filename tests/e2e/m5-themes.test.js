// @ts-check
'use strict';
/**
 * M5 contrast, both themes, at 1024x768 (the clamped CI window): the Tasks view (cards, ◆ badges, columns), the review
 * panel (verdict, notes, diff added / removed lines, test output, disabled Merge / Retry), the space settings modal,
 * branch badges (sidebar, grid, cards), the View menu, the usage gauges at all four colours and the update banner.
 * Normal text must reach 4.5:1 against what is behind it, text of a disabled control 3:1 (WCAG's inactive-component
 * exemption is not relied on: a disabled Merge must still be readable). Opacity is part of the colour. Mock core (static data).
 * Screenshots go to $CC_SHOT_DIR (default test-results/).
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { startMockCore } = require('../../packages/app/src/renderer/dev/mock-core.js');
const { launchApp, sleep } = require('../../packages/app/src/renderer/dev/cdp.js');

const OUT = process.env.CC_SHOT_DIR || path.join(__dirname, '..', '..', 'test-results');
const SIZE = '1024x768';
const q = (/** @type {string} */ s) => JSON.stringify(s);

/** Runs in the page: contrast of every visible text node under `scope` (a CSS selector list), opacity included. */
const audit = (/** @type {string} */ scope) => `(() => {
  const SCOPE = ${q(scope)};
  const parse = (c) => { const m = /rgba?\\(([^)]+)\\)/.exec(c); if (!m) return null; const p = m[1].split(/[ ,\\/]+/).filter(Boolean).map(Number); return { r: p[0], g: p[1], b: p[2], a: p.length > 3 ? p[3] : 1 }; };
  const lum = ({ r, g, b }) => { const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b); };
  const over = (top, bottom) => ({ r: top.r * top.a + bottom.r * (1 - top.a), g: top.g * top.a + bottom.g * (1 - top.a), b: top.b * top.a + bottom.b * (1 - top.a), a: 1 });
  const bgOf = (el) => { const layers = []; for (let e = el; e; e = e.parentElement) { const c = parse(getComputedStyle(e).backgroundColor); if (c && c.a > 0) { layers.push(c); if (c.a >= 1) break; } } let base = { r: 255, g: 255, b: 255, a: 1 }; for (let i = layers.length - 1; i >= 0; i--) base = over(layers[i], base); return base; };
  const out = [];
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const el = n.parentElement;
    if (!el || !n.textContent.trim() || !el.closest(SCOPE)) continue;
    const cs = getComputedStyle(el);
    const r = el.getBoundingClientRect();
    if (cs.visibility === 'hidden' || r.width < 2 || r.height < 2) continue;
    let hidden = false; let opacity = 1;
    for (let e = el; e; e = e.parentElement) { const s = getComputedStyle(e); if (s.display === 'none') { hidden = true; break; } opacity *= Number(s.opacity); }
    if (hidden) continue;
    const fg = parse(cs.color); if (!fg) continue;
    const bg = bgOf(el);
    const fgEff = over({ ...fg, a: fg.a * opacity }, bg);
    const a = lum(fgEff), b = lum(bg);
    const ctl = el.closest('button, input, select, textarea');
    out.push({ text: n.textContent.trim().slice(0, 40), cls: String(el.className).slice(0, 40), fg: [fgEff.r, fgEff.g, fgEff.b].map(Math.round).join(','), bg: [bg.r, bg.g, bg.b].map(Math.round).join(','), disabled: !!(ctl && ctl.disabled), ratio: Math.round(((Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)) * 100) / 100 });
  }
  return out;
})()`;

/**
 * @param {any} app @param {string} name @param {string} scope @param {string} expect a selector that must be on screen
 */
async function check(app, name, scope, expect) {
  fs.mkdirSync(OUT, { recursive: true });
  // A modal fades in (opacity 0 → 1): measured mid-fade on a slow CI runner every colour looks washed out.
  // Wait for the finite ones only: spinners and pulsing dots run forever. Capped at 2 s either way.
  await app.evaluate(`Promise.race([
    Promise.all(document.getAnimations().filter((a) => { const t = a.effect && a.effect.getComputedTiming(); return t && t.iterations !== Infinity; })
      .map((a) => a.finished.catch(() => {}))),
    new Promise((r) => setTimeout(r, 2000)),
  ]).then(() => true)`);
  await app.screenshot(path.join(OUT, `m5-${name}-${SIZE}.png`));
  /** @type {{text: string, cls: string, fg: string, bg: string, disabled: boolean, ratio: number}[]} */
  const rows = await app.evaluate(audit(scope));
  assert.ok(rows.length > 0, `${name}: nothing to audit`);
  assert.ok(await app.evaluate(`!!document.querySelector(${q(expect)})`), `${name}: ${expect} is not on screen`);
  const bad = rows.filter((r) => r.ratio < (r.disabled ? 3 : 4.5));
  assert.deepEqual(bad.map((r) => `${r.text} (${r.cls}${r.disabled ? ', disabled' : ''}) ${r.ratio} fg ${r.fg} on ${r.bg}`), [], `${name}: text under ${'4.5:1 (3:1 when disabled)'}`);
  return rows;
}

/** @param {any} app */
const closeModal = async (app) => { await app.press('Escape'); await app.waitFor(`!document.querySelector('[data-modal]')`); };

/** @param {number} five @param {number} week */
const limits = (five, week) => ({
  fiveHour: { usedPct: five, resetsAt: Date.now() + 3600e3 }, sevenDay: { usedPct: week, resetsAt: Date.now() + 86400e3 }, updatedAt: Date.now(), fromAgentId: 'refactor-auth',
});

/** @param {string} dir */
const rm = (dir) => { try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* Windows locks */ } };

test(`M5 contrast: Tasks, review panel, settings, badges, View menu, gauges, both themes, ${SIZE}`, { timeout: 240000 }, async (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-e2e-m5-themes-'));
  const mock = await startMockCore({ home, static: true });
  const app = await launchApp({ env: { CC_HOME: home }, size: SIZE });
  t.after(async () => { await app.close(); await mock.close(); rm(home); });
  await app.waitFor(`document.querySelectorAll('.agent-card').length >= 5 && document.getElementById('usage-meter')`, 20000);

  for (const theme of ['dark', 'light']) {
    await app.evaluate(`document.documentElement.dataset.theme = ${q(theme)}`);
    await sleep(600); // colours fade between themes
    const n = (/** @type {string} */ s) => `${theme}-${s}`;

    // sidebar and grid: branch badges
    await app.click('.space[data-space="cc-dashboard"]');
    await app.waitFor(`window.__cc.snapshot().view === 'grid' && document.querySelector('.tile .git-badge') && document.querySelector('.agent-card .git-badge')`, 15000);
    await check(app, n('badges'), '.git-badge, .task-tag', '.agent-card .git-badge');

    // View menu
    await app.click('#view-btn');
    await app.waitFor(`document.querySelector('.view-menu .view-item')`);
    await check(app, n('view-menu'), '.view-menu, .view-btn', '.view-menu .view-item.on');
    await app.press('Escape');
    await app.waitFor(`!document.querySelector('.view-menu')`);

    // Tasks view
    await app.press('K', { ctrl: true, shift: true, code: 'KeyK' });
    await app.waitFor(`window.__cc.snapshot().view === 'tasks' && document.querySelectorAll('.task-card').length >= 7`, 15000);
    await sleep(300);
    await check(app, n('tasks'), '.tasks-view', '.task-card .diamond');

    // review panel: failed (verdict, notes, failing tests), ready (diff lines, disabled none), review (Merge and Retry disabled)
    await app.evaluate(`document.querySelector('.task-card[data-state="failed"] [data-act="review"]').click()`);
    await app.waitFor(`document.querySelector('[data-modal="task-review"] [data-part="tests"] .tr-tail')`, 15000);
    await sleep(300);
    const failed = await check(app, n('review-failed'), '.review-modal', '.review-modal .verdict.fail');
    assert.ok(failed.some((r) => r.disabled), 'the failed review has a disabled Merge to measure');
    await closeModal(app);

    await app.evaluate(`document.querySelector('.task-card[data-state="ready"] [data-act="review"]').click()`);
    await app.waitFor(`document.querySelector('[data-modal="task-review"] .diff-file .diff-add') && document.querySelector('.review-modal .diff-del')`, 15000);
    await sleep(300);
    await check(app, n('review-ready'), '.review-modal', '.review-modal .verdict.pass');
    await closeModal(app);

    await app.evaluate(`document.querySelector('.task-card[data-state="review"] [data-act="review"]').click()`);
    await app.waitFor(`document.querySelector('[data-modal="task-review"]') && document.querySelector('#tr-merge').disabled && document.querySelector('#tr-retry').disabled`, 15000);
    await check(app, n('review-pending'), '.review-modal', '#tr-merge');
    await closeModal(app);

    // space settings
    await app.click('#tasks-settings');
    await app.waitFor(`document.querySelector('[data-modal="space-settings"] .ss-table')`);
    await check(app, n('space-settings'), '.space-settings-modal', '.ss-table');
    await closeModal(app);

    // usage gauges at all four colours
    for (const [level, five, week] of [['green', 20, 10], ['yellow', 45, 10], ['orange', 75, 10], ['red', 95, 10]]) {
      mock.usage.setLimits(limits(/** @type {number} */ (five), /** @type {number} */ (week)));
      await app.waitFor(`document.querySelector('#usage-meter .ug-${level}')`, 10000);
      await sleep(600); // the colour fades
      await check(app, n(`gauge-${level}`), '#usage-meter', `#usage-meter .ug-${level}`);
    }
    mock.usage.setLimits(limits(62, 31));
  }
});

for (const [name, version, kind] of [['older', '0.0.1', 'older'], ['newer', '99.0.0', 'newer']]) {
  test(`M5 contrast: update banner (${name} core), both themes, ${SIZE}`, { timeout: 120000 }, async (t) => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-e2e-m5-banner-'));
    const mock = await startMockCore({ home, static: true, version });
    const app = await launchApp({ env: { CC_HOME: home, CC_UPDATE_URL: 'http://127.0.0.1:9/none', CC_UPDATE_STARTUP_MS: '3600000' }, size: SIZE });
    t.after(async () => { await app.close(); await mock.close(); rm(home); });
    await app.waitFor(`document.querySelector('.update-banner')`, 20000);
    for (const theme of ['dark', 'light']) {
      await app.evaluate(`document.documentElement.dataset.theme = ${q(theme)}`);
      await sleep(600);
      await check(app, `${theme}-banner-${kind}`, '.update-banner', `.update-banner.${kind === 'newer' ? 'newer' : 'ub-older, .update-banner'}`);
    }
  });
}
