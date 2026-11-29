// @ts-check
'use strict';
/**
 * End-to-end: a subagent opened like an agent (M6 track B) in the real Electron app against the static mock core.
 * Open from ctx (the grid/sidebar's path) and from the quick switcher, the conversation, a live line, "Load older",
 * Open <parent>, Ctrl+W, Ctrl+Tab, both themes (contrast), 1024x768, screenshots in test-results/.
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
const snap = () => app.evaluate('window.__cc.snapshot()');
const RA = 'refactor-auth';
const RA_SUB1 = 'a1f0c2e9d1b7a0001'; // "Find token call sites" (Explore, done)
const FF = 'fix-flaky-tests';
const FF_SUB1 = 'b2e1d3f0c2a8b0001'; // "Map checkout fixtures" (Explore, running)
const FF_SUB3 = 'b2e1d3f0c2a8b0003'; // "Reproduce the flake 20x" (general-purpose, failed)
const tabOf = (/** @type {string} */ a, /** @type {string} */ s) => `sub:${a}/${s}`;
const open = (/** @type {string} */ a, /** @type {string} */ s) => app.evaluate(`window.__cc.openSubagent(${q(a)}, ${q(s)})`);
const shot = (/** @type {string} */ name) => app.screenshot(path.join(__dirname, '..', '..', 'test-results', `${name}.png`));

/** Runs in the page: contrast of every text node inside the subagent view and pane chrome. */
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
    if (!el || seen.has(el) || !n.textContent.trim() || !el.closest('.subagent-view, .pane-head, .pane-foot, .tabs .sub-tab')) continue;
    seen.add(el);
    const r = el.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) continue;
    const fg = parse(getComputedStyle(el).color); if (!fg) continue;
    const bg = bgOf(el);
    const a = lum(over(fg, bg)), b = lum(bg);
    out.push({ text: n.textContent.trim().slice(0, 40), cls: String(el.className).slice(0, 40), ratio: Math.round((Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05) * 100) / 100 });
  }
  return out;
})()`;

test.before(async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-e2e-subview-'));
  mock = await startMockCore({ home, static: true });
  // a long conversation for "Load older": 400 older lines before the seeded ones (seq below the first seeded one)
  const tl = mock.activity.transcripts.get(`${FF}/${FF_SUB3}`);
  const base = tl[0].seq;
  const pad = Array.from({ length: 400 }, (_, i) => ({ seq: base - 400 + i, at: tl[0].at - 1000 + i, kind: i % 2 ? 'tool_result' : 'tool', tool: 'Read', detail: `old/file-${i}.js`, text: `(${i} lines)` }));
  // seqs must stay positive for the view; shift everything up instead of going negative
  const shift = 400;
  const all = [...pad, ...tl].map((l) => ({ ...l, seq: l.seq + shift }));
  mock.activity.transcripts.set(`${FF}/${FF_SUB3}`, all);
  app = await launchApp({ env: { CC_HOME: home }, size: '1024x768' });
  await app.waitFor(`document.querySelectorAll('.agent-card').length === 5`, 20000);
  await app.waitFor(`document.querySelector('.sub-group[data-agent="${RA}"] .sub-card')`, 10000);
});

test.after(async () => {
  if (app) await app.close();
  if (mock) await mock.close();
});

test('ctx.openSubagent opens a tab and a pane with header, conversation, input bar and footer', async () => {
  await open(RA, RA_SUB1);
  const tab = tabOf(RA, RA_SUB1);
  await app.waitFor(`document.querySelector('.subagent-view[data-sub="${RA_SUB1}"] .sv-line')`);
  const s = await snap();
  assert.ok(s.tabs.includes(tab));
  assert.equal(s.layout.panes[s.layout.focused], tab);
  assert.equal(s.view, 'terminals');
  assert.equal(await count(`.tab.sub-tab[data-agent=${q(tab)}].active`), 1);
  assert.match(await text('.pane-head .pane-title'), /Find token call sites/);
  assert.match(await text('.pane-head .sv-parent-link'), /subagent of refactor-auth/);
  assert.match(await text('.pane-head .foot-item.model'), /Haiku/);
  const conv = await text('.subagent-view .sv-conv');
  assert.match(conv, /Find token call sites\. Report back/, 'the prompt');
  assert.ok(await count('.subagent-view .sv-tool') >= 4, 'tool calls');
  assert.ok(await count('.subagent-view .sv-tool_result') >= 4, 'results');
  assert.equal(await count('.subagent-view .sv-text.final'), 1, 'a done subagent shows its final answer');
  assert.match(await text('.subagent-view .sv-text.final'), /Found 14 call sites/);
  assert.match(await text('.subagent-view .sv-input'), /Run by refactor-auth — you can.t type here/);
  assert.match(await text('.subagent-view .sv-input .btn'), /Open refactor-auth/);
  assert.match(await text('.pane-foot .state-chip'), /Done/);
  assert.match(await text('.pane-foot'), /tokens/);
  assert.match(await text('.pane-foot .gauge'), /\d+k.*%/, 'a context bar against the parent window');
  assert.equal(await app.evaluate(`getComputedStyle(document.querySelector('.sv-conv')).userSelect`), 'text');
});

test('a failed subagent shows its error result in red', async () => {
  await open(FF, FF_SUB3);
  await app.waitFor(`document.querySelector('.subagent-view[data-sub="${FF_SUB3}"] .sv-line')`);
  await app.waitFor(`document.querySelector('.subagent-view[data-sub="${FF_SUB3}"] .sv-tool_error')`);
  assert.match(await text(`.subagent-view[data-sub="${FF_SUB3}"] .sv-tool_error`), /Exit code 1/);
});

test('follows the bottom; "Load older" adds the earlier lines and keeps the place; scrolling up shows Jump to latest', async () => {
  const sel = `.subagent-view[data-sub="${FF_SUB3}"]`;
  const bottom = `(() => { const c = document.querySelector(${q(`${sel} .sv-conv`)}); return c.scrollHeight - c.scrollTop - c.clientHeight <= 24; })()`;
  assert.equal(await app.evaluate(bottom), true, 'starts at the end');
  assert.equal(await app.evaluate(`document.querySelector(${q(`${sel} .sv-jump`)}).hidden`), true);
  const before = await count(`${sel} .sv-line`);
  assert.ok(before <= 300 && before > 100, `first page (${before})`);
  await app.evaluate(`document.querySelector(${q(`${sel} .sv-conv`)}).scrollTop = 0`);
  await app.waitFor(`document.querySelector(${q(`${sel} .sv-jump`)}).hidden === false`);
  const firstSeq = await app.evaluate(`document.querySelector(${q(`${sel} .sv-line`)}).dataset.seq`);
  await app.click(`${sel} .sv-older`);
  await app.waitFor(`document.querySelectorAll(${q(`${sel} .sv-line`)}).length > ${before}`);
  assert.equal(await app.evaluate(`document.querySelector(${q(`${sel} .sv-older`)}).hidden`), true, 'all loaded, button gone');
  assert.ok(Number(await app.evaluate(`document.querySelector(${q(`${sel} .sv-line`)}).dataset.seq`)) < Number(firstSeq));
  // a live line while scrolled up does not drag the reader down
  const top = await app.evaluate(`document.querySelector(${q(`${sel} .sv-conv`)}).scrollTop`);
  await liveLine(FF, FF_SUB3, 'while you are reading');
  await app.waitFor(`document.querySelector(${q(sel)}).textContent.includes('while you are reading')`);
  assert.equal(await app.evaluate(`document.querySelector(${q(`${sel} .sv-conv`)}).scrollTop`), top);
  await app.click(`${sel} .sv-jump`);
  await app.waitFor(bottom);
  assert.equal(await app.evaluate(`document.querySelector(${q(`${sel} .sv-jump`)}).hidden`), true);
});

/** Push a reply line into a subagent's transcript and announce it like the core does. */
async function liveLine(/** @type {string} */ a, /** @type {string} */ s, /** @type {string} */ words) {
  const tl = mock.activity.transcripts.get(`${a}/${s}`);
  const line = { seq: tl[tl.length - 1].seq + 1, at: Date.now(), kind: 'text', text: words };
  tl.push(line);
  mock.broadcast('subagent.output', { agentId: a, subagentId: s, lines: [line] });
}

test('a live line appears at the end of an open conversation, and the view keeps following', async () => {
  await open(FF, FF_SUB1);
  const sel = `.subagent-view[data-sub="${FF_SUB1}"]`;
  await app.waitFor(`document.querySelector(${q(`${sel} .sv-line`)})`);
  await liveLine(FF, FF_SUB1, 'LIVE-LINE-ONE');
  await app.waitFor(`document.querySelector(${q(`${sel} .sv-line:last-child`)}).textContent.includes('LIVE-LINE-ONE')`);
  assert.equal(await app.evaluate(`(() => { const c = document.querySelector(${q(`${sel} .sv-conv`)}); return c.scrollHeight - c.scrollTop - c.clientHeight <= 24; })()`), true);
  assert.ok((await app.evaluate('window.__cc.subViews()')).includes(tabOf(FF, FF_SUB3)), 'other open views are kept');
});

test('"subagent of <parent>" and "Open <parent>" go to the parent agent', async () => {
  await open(RA, RA_SUB1);
  await app.waitFor(`document.querySelector('.subagent-view[data-sub="${RA_SUB1}"] .sv-input .btn')`);
  await app.click(`.subagent-view[data-sub="${RA_SUB1}"] .sv-input .btn`);
  await app.waitFor(`window.__cc.snapshot().layout.panes[window.__cc.snapshot().layout.focused] === ${q(RA)}`);
  assert.ok((await snap()).tabs.includes(tabOf(RA, RA_SUB1)), 'the subagent tab stays open');
  await open(RA, RA_SUB1);
  await app.waitFor(`document.querySelector('.pane-head .sv-parent-link')`);
  await app.click('.pane-head .sv-parent-link');
  await app.waitFor(`window.__cc.snapshot().layout.panes[window.__cc.snapshot().layout.focused] === ${q(RA)}`);
});

test('Ctrl+Tab cycles through agent and subagent tabs; Ctrl+W closes a subagent tab, the agent keeps running', async () => {
  const before = await snap();
  const subs = before.tabs.filter((/** @type {string} */ t) => t.startsWith('sub:'));
  assert.ok(subs.length >= 3);
  const seen = new Set();
  for (let i = 0; i < before.tabs.length; i++) {
    await app.press('Tab', { ctrl: true });
    await sleep(120);
    seen.add((await snap()).layout.panes[(await snap()).layout.focused]);
  }
  assert.equal(seen.size, before.tabs.length, 'every tab, subagents included, was reached');
  await open(FF, FF_SUB1);
  await app.waitFor(`window.__cc.snapshot().layout.panes[window.__cc.snapshot().layout.focused] === ${q(tabOf(FF, FF_SUB1))}`);
  await app.press('w', { ctrl: true });
  await app.waitFor(`!window.__cc.snapshot().tabs.includes(${q(tabOf(FF, FF_SUB1))})`);
  assert.equal(await count(`.subagent-view[data-sub="${FF_SUB1}"]`), 0, 'its view is gone');
  assert.ok(!(await app.evaluate('window.__cc.subViews()')).includes(tabOf(FF, FF_SUB1)));
  assert.ok((await app.evaluate('window.__cc.snapshot().agents')).includes(FF), 'the agent is untouched');
});

test('Ctrl+K lists subagents (title, parent, state) and opens one', async () => {
  await app.press('k', { ctrl: true });
  await app.waitFor(`document.querySelector('.quick-switcher .qs-input')`);
  assert.ok(await count('.quick-switcher .qs-item.qs-sub') >= 6, 'subagents are listed');
  await app.insertText('Map checkout');
  await app.waitFor(`document.querySelectorAll('.quick-switcher .qs-item').length === 1`);
  const row = await text('.quick-switcher .qs-item');
  assert.match(row, /Map checkout fixtures/);
  assert.match(row, /subagent of fix-flaky-tests/);
  assert.match(row, /Working/);
  await app.press('Enter');
  await app.waitFor(`window.__cc.snapshot().layout.panes[window.__cc.snapshot().layout.focused] === ${q(tabOf(FF, FF_SUB1))}`);
  assert.equal(await count('.quick-switcher'), 0);
});

test('1024x768: header, conversation and footer fit; subagent tabs persist in the window', async () => {
  const fit = await app.evaluate(`(() => { const p = document.querySelector('.pane'); const r = p.getBoundingClientRect(); return { w: innerWidth, h: innerHeight, over: document.documentElement.scrollWidth > innerWidth, head: p.querySelector('.pane-head').scrollWidth <= p.querySelector('.pane-head').clientWidth + 1, foot: p.querySelector('.pane-foot').scrollWidth <= p.querySelector('.pane-foot').clientWidth + 1, right: r.right }; })()`);
  assert.equal(fit.over, false);
  assert.equal(fit.head, true, 'header does not overflow');
  assert.equal(fit.foot, true, 'footer does not overflow');
  assert.match(await app.evaluate(`localStorage.getItem('cc.ui.v1')`), /sub:fix-flaky-tests\/b2e1d3f0c2a8b0001/);
});

for (const theme of ['dark', 'light']) {
  test(`readable in the ${theme} theme (>= 4.5:1), with a screenshot`, async () => {
    await app.press(',', { ctrl: true, code: 'Comma', keyCode: 188 });
    await app.waitFor(`document.querySelector('[data-modal="settings"]')`);
    await app.click(`[data-name="theme"] [data-value="${theme}"]`);
    await app.waitFor(`document.documentElement.dataset.theme === ${q(theme)}`);
    await app.press('Escape');
    await app.waitFor(`!document.querySelector('[data-modal]')`);
    for (const [a, s, shotName] of [[FF, FF_SUB3, 'failed'], [RA, RA_SUB1, 'done']]) {
      await open(a, s);
      await app.waitFor(`document.querySelector('.subagent-view[data-sub="${s}"] .sv-tool_result')`);
      await sleep(300);
      await shot(`m6b-subagent-${shotName}-${theme}`);
      /** @type {Array<{text:string, cls:string, ratio:number}>} */
      const rows = await app.evaluate(AUDIT);
      assert.ok(rows.length > 20, 'the audit saw the view');
      const bad = rows.filter((r) => r.ratio < 4.5);
      assert.deepEqual(bad.map((r) => `${r.text} (${r.cls}) ${r.ratio}`), [], `${theme} ${shotName}: unreadable text`);
    }
  });
}

test('a subagent whose parent is removed loses its tab', async () => {
  mock.broadcast('agent.removed', { id: FF });
  await app.waitFor(`!window.__cc.snapshot().tabs.some((t) => t.startsWith('sub:${FF}/'))`);
  assert.equal(await count(`.subagent-view[data-agent="${FF}"]`), 0);
});

test('a reconnect whose subagents.list fails keeps the open subagent tab and its cards', async () => {
  await open(RA, RA_SUB1);
  const tab = tabOf(RA, RA_SUB1);
  await app.waitFor(`document.querySelector('.subagent-view[data-sub="${RA_SUB1}"] .sv-line')`);
  mock.failNext('subagents.list', 50); // every reload of every session's list fails
  mock.dropClients();
  await app.waitFor(`window.__cc.snapshot().conn === 'open'`, 15000);
  await new Promise((r) => setTimeout(r, 1500)); // the background reloads have answered (with errors)
  assert.ok((await snap()).tabs.includes(tab), 'the subagent tab is still open');
  assert.equal(await count(`.tab.sub-tab[data-agent=${q(tab)}]`), 1);
  mock.failNext('subagents.list', 0);
});
