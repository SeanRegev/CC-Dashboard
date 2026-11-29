// @ts-check
'use strict';
/**
 * M6 contrast, both themes, at 1024x768 (the clamped CI window): the sidebar subagent cards (running, needs you,
 * failed, done), the grid sub-tiles (all states, "Show finished"), the board sub-cards, and the subagent view
 * (header, every conversation line kind including errors and the final answer, input bar, footer) of a failed,
 * a running and a done subagent. Normal text must reach 4.5:1 against what is behind it; opacity counts as part of the
 * colour. Mock core (static data). Screenshots go to $CC_SHOT_DIR (default test-results/).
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
const RA = 'refactor-auth';
const RA_SUB1 = 'a1f0c2e9d1b7a0001'; // done
const RA_SUB2 = 'a1f0c2e9d1b7a0002'; // running, needs you
const FF = 'fix-flaky-tests';
const FF_SUB1 = 'b2e1d3f0c2a8b0001'; // running
const FF_SUB3 = 'b2e1d3f0c2a8b0003'; // failed
const KEYS = { grid: ['G', 'KeyG'], board: ['B', 'KeyB'], terminals: ['T', 'KeyT'] };

/** Runs in the page: contrast of every visible text node under `scope`, opacity included. */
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
    out.push({ text: n.textContent.trim().slice(0, 40), cls: String(el.className).slice(0, 40), fg: [fgEff.r, fgEff.g, fgEff.b].map(Math.round).join(','), bg: [bg.r, bg.g, bg.b].map(Math.round).join(','), ratio: Math.round(((Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)) * 100) / 100 });
  }
  return out;
})()`;

/** @param {any} app @param {string} name @param {string} scope @param {string} expect a selector that must be on screen @param {number} min least number of text nodes */
async function check(app, name, scope, expect, min = 5) {
  fs.mkdirSync(OUT, { recursive: true });
  await app.evaluate(`Promise.race([
    Promise.all(document.getAnimations().filter((a) => { const t = a.effect && a.effect.getComputedTiming(); return t && t.iterations !== Infinity; })
      .map((a) => a.finished.catch(() => {}))),
    new Promise((r) => setTimeout(r, 2000)),
  ]).then(() => true)`);
  await app.screenshot(path.join(OUT, `m6-${name}-${SIZE}.png`));
  /** @type {{text: string, cls: string, fg: string, bg: string, ratio: number}[]} */
  const rows = await app.evaluate(audit(scope));
  assert.ok(rows.length >= min, `${name}: the audit saw only ${rows.length} text nodes`);
  assert.ok(await app.evaluate(`!!document.querySelector(${q(expect)})`), `${name}: ${expect} is not on screen`);
  const bad = rows.filter((r) => r.ratio < 4.5);
  assert.deepEqual(bad.map((r) => `${r.text} (${r.cls}) ${r.ratio} fg ${r.fg} on ${r.bg}`), [], `${name}: text under 4.5:1`);
}

test(`M6 contrast: subagent cards, tiles, board cards and the subagent view, both themes, ${SIZE}`, { timeout: 300000 }, async (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-e2e-m6-themes-'));
  const mock = await startMockCore({ home, static: true });
  // every conversation line kind in the failed subagent's transcript, an error result and a final answer included
  const key = `${FF}/${FF_SUB3}`;
  const lines = mock.activity.transcripts.get(key) || [];
  let seq = lines.reduce((m, l) => Math.max(m, l.seq), 0);
  const at = Date.now();
  lines.push(
    { seq: ++seq, at, kind: 'tool', tool: 'Edit', detail: 'src/checkout.js' },
    { seq: ++seq, at, kind: 'tool_error', tool: 'Edit', text: 'String to replace not found in file.\nTry again with more context.' },
    { seq: ++seq, at, kind: 'text', text: 'I could not reproduce the flake; here is what I tried.' },
  );
  mock.activity.transcripts.set(key, lines);
  const app = await launchApp({ env: { CC_HOME: home }, size: SIZE });
  t.after(async () => { await app.close(); await mock.close(); try { fs.rmSync(home, { recursive: true, force: true }); } catch { /* locks */ } });
  await app.waitFor(`document.querySelectorAll('.agent-card').length === 5`, 20000);
  await app.waitFor(`document.querySelector('.sub-group[data-agent="${RA}"] .sub-card')`, 10000);
  const go = async (/** @type {'grid'|'board'|'terminals'} */ view) => {
    await app.press(KEYS[view][0], { ctrl: true, shift: true, code: KEYS[view][1] });
    await app.waitFor(`window.__cc.snapshot().view === ${q(view)}`);
  };
  const view = (/** @type {string} */ a, /** @type {string} */ s) => app.evaluate(`window.__cc.openSubagent(${q(a)}, ${q(s)})`);

  for (const theme of ['dark', 'light']) {
    await app.evaluate(`document.documentElement.dataset.theme = ${q(theme)}`);
    await sleep(600); // colours fade between themes
    const n = (/** @type {string} */ s) => `${theme}-${s}`;
    // sidebar: running, needs you, failed and done cards (the done ones unfolded)
    await go('terminals');
    await app.evaluate(`document.querySelectorAll('.sub-done-toggle[aria-expanded="false"]').forEach((b) => b.click())`);
    await app.waitFor(`document.querySelector('.sub-card.st-failed') && document.querySelector('.sub-card.st-done') && document.querySelector('.sub-card.needs')`);
    await check(app, n('sidebar-cards'), '.sub-group', '.sub-card.needs', 40);

    // grid: running, needs you, failed and (Show finished) done tiles, and the fold strip
    await go('grid');
    await app.waitFor(`document.querySelector('.tile.sub-tile.needs') && document.querySelector('.tile.sub-tile.st-failed')`);
    await app.evaluate(`document.querySelectorAll('.sub-show-finished[aria-pressed="false"]').forEach((b) => b.click())`);
    await app.waitFor(`document.querySelector('.tile.sub-tile.st-done')`);
    await check(app, n('grid-subtiles'), '.tile.sub-tile, .tile-subs', '.tile.sub-tile.st-done', 40);
    await app.evaluate(`document.querySelectorAll('.sub-show-finished[aria-pressed="true"]').forEach((b) => b.click())`);

    // board: sub-cards in their columns, finished ones shown
    await go('board');
    await app.waitFor(`document.querySelector('.sub-board-card')`);
    await app.evaluate(`(() => { const b = document.getElementById('board-show-finished'); if (b && b.getAttribute('aria-pressed') === 'false') b.click(); })()`);
    await app.waitFor(`document.querySelector('.sub-board-card.st-done')`);
    await check(app, n('board-subcards'), '.sub-board-card', '.sub-board-card.st-failed', 30);
    await app.evaluate(`(() => { const b = document.getElementById('board-show-finished'); if (b && b.getAttribute('aria-pressed') === 'true') b.click(); })()`);

    // the subagent view: failed (every line kind incl. the error), running (needs you), done (final answer)
    for (const [a, s, name, kinds] of /** @type {Array<[string, string, string, string[]]>} */ ([
      [FF, FF_SUB3, 'failed', ['sv-prompt', 'sv-tool', 'sv-tool_result', 'sv-tool_error', 'sv-text']],
      [RA, RA_SUB2, 'running', ['sv-prompt']],
      [RA, RA_SUB1, 'done', ['sv-prompt', 'sv-tool', 'sv-tool_result', 'sv-text.final']],
      [FF, FF_SUB1, 'working', ['sv-prompt']],
    ])) {
      await view(a, s);
      await app.waitFor(`document.querySelector('.subagent-view[data-sub="${s}"] .sv-line')`, 10000);
      await sleep(300);
      for (const k of kinds) assert.ok(await app.evaluate(`!!document.querySelector('.subagent-view[data-sub="${s}"] .${k}')`), `${name}: a .${k} line is on screen`);
      await check(app, n(`view-${name}`), '.subagent-view, .pane-head, .pane-foot, .tabs .sub-tab', '.sv-input', 25);
      // the error line itself: stronger than the page text
      if (name === 'failed') {
        /** @type {{ratio: number}[]} */
        const err = (await app.evaluate(audit('.subagent-view .sv-tool_error'))).filter((/** @type {any} */ x) => x.text);
        assert.ok(err.length > 0 && err.every((x) => x.ratio >= 4.5), `${theme}: the error line is readable`);
      }
    }
    await app.evaluate(`document.querySelectorAll('.tab.sub-tab .tab-close').forEach((b) => b.click())`);
  }
});
