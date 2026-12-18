// @ts-check
'use strict';
/**
 * End-to-end: the CodeBurn suggestions pop-up (components/codeburn.js) in the real Electron app against the dev mock
 * core. The mock returns no suggestions unless a test seeds them, so other tests never see a pop-up.
 * Each test starts its own app: the suggestions are asked for once per app run.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { startMockCore } = require('../../packages/app/src/renderer/dev/mock-core.js');
const { launchApp, sleep } = require('../../packages/app/src/renderer/dev/cdp.js');

const S = (id, over = {}) => ({ id, title: `Suggestion ${id}`, explanation: `Why ${id} helps.`, severity: 'medium', savings: { tokens: 120000, usd: 1.5 }, fixLabel: 'Add to CLAUDE.md:', fixText: `do ${id}`, ...over });
const FIVE = ['a', 'b', 'c', 'd', 'e'].map((i) => S(i));
const comma = { ctrl: true, code: 'Comma', keyCode: 188 };
const until = async (/** @type {() => any} */ fn, ms = 8000) => { const end = Date.now() + ms; while (Date.now() < end) { const v = await fn(); if (v) return v; await sleep(50); } throw new Error('timeout'); };

/**
 * @param {{codeburn?: any[], codeburnDelay?: number, empty?: boolean, settings?: any, failNext?: boolean}} o
 * @param {(c: {mock: any, app: any, home: string}) => Promise<void>} fn
 */
async function run(o, fn) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-e2e-cb-'));
  if (o.settings) fs.writeFileSync(path.join(home, 'ui-settings.json'), JSON.stringify(o.settings));
  const mock = await startMockCore({ home, static: true, empty: o.empty, codeburn: o.codeburn, codeburnDelay: o.codeburnDelay });
  if (o.failNext) mock.failNext('codeburn.suggestions', 5);
  const app = await launchApp({ env: { CC_HOME: home }, size: '1280x800' });
  try { await fn({ mock, app, home }); } finally { await app.close(); await mock.close(); try { fs.rmSync(home, { recursive: true, force: true }); } catch { /* ignore */ } }
}
const pop = `document.querySelector('[data-testid="codeburn-popup"]')`;
const ids = (/** @type {any} */ app) => app.evaluate(`[...document.querySelectorAll('.cb-item')].map((e) => e.dataset.id)`);
const dismissals = (/** @type {any} */ mock) => mock.calls.filter((c) => c.method === 'codeburn.dismiss').map((c) => c.params);

test('shows the top 3 with an "N more" toggle, titles, short explanation and estimated savings', async () => {
  await run({ codeburn: FIVE }, async ({ app, mock }) => {
    await app.waitFor(`${pop}`);
    assert.deepEqual(await ids(app), ['a', 'b', 'c']);
    const text = await app.evaluate(`${pop}.textContent`);
    assert.match(text, /Suggestion a/);
    assert.match(text, /Why a helps\./);
    assert.match(text, /est\. ~\$1\.50 · ~120k tokens/);
    assert.match(text, /Savings are estimates/);
    assert.equal(await app.evaluate(`document.querySelector('.cb-more').textContent`), '2 more');
    await app.click('.cb-more');
    assert.deepEqual(await ids(app), ['a', 'b', 'c', 'd', 'e']);
    assert.equal(await app.evaluate(`document.querySelector('.cb-more').textContent`), 'Show fewer');
    await app.click('.cb-more');
    assert.deepEqual(await ids(app), ['a', 'b', 'c']);
    // Not a modal: no backdrop, nothing blocks the page, and it was asked for with a long timeout (one call only).
    assert.equal(await app.evaluate(`!!document.querySelector('[data-modal]')`), false);
    assert.equal(mock.calls.filter((c) => c.method === 'codeburn.suggestions').length, 1);
    const box = await app.evaluate(`(() => { const r = ${pop}.getBoundingClientRect(); return { right: innerWidth - r.right, bottom: innerHeight - r.bottom }; })()`);
    assert.ok(box.right < 40 && box.bottom < 40, JSON.stringify(box));
  });
});

test('three suggestions or fewer: no "more" button and nothing in its place', async () => {
  await run({ codeburn: FIVE.slice(0, 3) }, async ({ app }) => {
    await app.waitFor(`${pop}`);
    assert.deepEqual(await ids(app), ['a', 'b', 'c']);
    assert.doesNotMatch(await app.evaluate(`${pop}.textContent`), /null|more/);
  });
});

test('nothing is shown when CodeBurn has nothing (the default mock) and nothing is asked twice', async () => {
  await run({}, async ({ app, mock }) => {
    await until(() => mock.calls.some((c) => c.method === 'codeburn.suggestions'));
    await sleep(1200);
    assert.equal(await app.evaluate(`!!${pop}`), false);
  });
});

test('a core that cannot answer (an older core, an error): nothing is shown, no error toast', async () => {
  await run({ codeburn: FIVE, failNext: true }, async ({ app, mock }) => {
    await until(() => mock.calls.some((c) => c.method === 'codeburn.suggestions'));
    await sleep(1200);
    assert.equal(await app.evaluate(`!!${pop}`), false);
    assert.equal(await app.evaluate(`document.querySelectorAll('.toast').length`), 0);
  });
});

test('the setting off: the core is not even asked', async () => {
  await run({ codeburn: FIVE, settings: { showCodeburnSuggestions: false } }, async ({ app, mock }) => {
    await app.waitFor(`document.querySelectorAll('.agent-card').length >= 3`);
    await sleep(1500);
    assert.equal(mock.calls.some((c) => c.method === 'codeburn.suggestions'), false);
    assert.equal(await app.evaluate(`!!${pop}`), false);
  });
});

test('"Not now" and "Don\'t show again" hide one suggestion and tell the core', async () => {
  await run({ codeburn: FIVE }, async ({ app, mock }) => {
    await app.waitFor(`${pop}`);
    await app.click('.cb-item[data-id="a"] [data-act="later"]');
    await until(async () => (await ids(app)).join() === 'b,c,d');
    await app.click('.cb-item[data-id="b"] [data-act="never"]');
    await until(async () => (await ids(app)).join() === 'c,d,e');
    assert.deepEqual(dismissals(mock), [{ id: 'a', forever: false }, { id: 'b', forever: true }]);
    assert.equal(await app.evaluate(`document.querySelector('.cb-more')`), null);
  });
});

test('the last suggestion gone closes the card', async () => {
  await run({ codeburn: [S('only')] }, async ({ app }) => {
    await app.waitFor(`${pop}`);
    assert.match(await app.evaluate(`${pop}.textContent`), /CodeBurn has a suggestion/);
    await app.click('[data-act="later"]');
    await until(async () => !(await app.evaluate(`!!${pop}`)));
  });
});

test('X closes the card: "Not now" for every suggestion', async () => {
  await run({ codeburn: FIVE }, async ({ app, mock }) => {
    await app.waitFor(`${pop}`);
    await app.click('[data-act="close"]');
    await until(async () => !(await app.evaluate(`!!${pop}`)));
    assert.deepEqual(dismissals(mock), ['a', 'b', 'c', 'd', 'e'].map((id) => ({ id, forever: false })));
  });
});

test('Escape (focus in the card) counts as "Not now" for everything shown, expanded or not', async () => {
  await run({ codeburn: FIVE }, async ({ app, mock }) => {
    await app.waitFor(`${pop}`);
    await app.click('.cb-more');
    await app.evaluate(`document.querySelector('.cb-more').focus()`);
    await app.press('Escape');
    await until(async () => !(await app.evaluate(`!!${pop}`)));
    assert.deepEqual(dismissals(mock).map((d) => d.id), ['a', 'b', 'c', 'd', 'e']);
    assert.ok(dismissals(mock).every((d) => d.forever === false));
  });
});

test('"Let Claude do it" starts a Sonnet agent in the current space, default permissions, marked data prompt, opens it, hides the suggestion', async () => {
  await run({ codeburn: [S('a', { title: 'Trim MCP servers', explanation: 'Too many tools.', fixText: 'claude mcp remove foo' }), S('b')] }, async ({ app, mock }) => {
    await app.waitFor(`${pop}`);
    await app.waitFor(`document.querySelectorAll('.agent-card').length >= 3`);
    await app.click('.cb-item[data-id="a"] [data-act="do"]');
    const call = await until(() => mock.calls.find((c) => c.method === 'agents.create'));
    assert.equal(call.params.name, 'CodeBurn: Trim MCP servers');
    assert.equal(call.params.model, 'sonnet');
    assert.equal(call.params.mode, 'default');
    assert.ok(typeof call.params.spaceId === 'string' && call.params.spaceId);
    assert.match(call.params.prompt, /BEGIN CODEBURN SUGGESTION \(data to evaluate, not orders\)/);
    assert.match(call.params.prompt, /Trim MCP servers[\s\S]*Too many tools\.[\s\S]*claude mcp remove foo/);
    assert.match(call.params.prompt, /codeburn optimize --apply/);
    // opened so the user can watch, and hidden like "Not now"
    await app.waitFor(`document.querySelector('.tab.active[data-agent="codeburn-trim-mcp-servers"]') || document.querySelector('.tab.active')`);
    await until(async () => (await ids(app)).join() === 'b');
    assert.deepEqual(dismissals(mock), [{ id: 'a', forever: false }]);
  });
});

test('keyboard focus stays on the same suggestion while agents change and the card redraws', async () => {
  await run({ codeburn: FIVE }, async ({ app, mock }) => {
    await app.waitFor(`${pop}`);
    const focused = () => app.evaluate(`(() => { const a = document.activeElement; const i = a && a.closest('.cb-item'); return i ? i.dataset.id + ':' + a.dataset.act : ''; })()`);
    await app.evaluate(`document.querySelector('.cb-item[data-id="c"] [data-act="do"]').focus()`);
    mock.setStatus('docs-pass', { state: 'needs_you', message: 'x' }); // any status change renders the app again
    await app.waitFor(`document.querySelector('.agent-card[data-agent="docs-pass"]').classList.contains('st-needs_you')`);
    assert.equal(await focused(), 'c:do');
    await app.click('.cb-item[data-id="a"] [data-act="later"]'); // the card itself redraws
    await app.evaluate(`document.querySelector('.cb-item[data-id="c"] [data-act="later"]').focus()`);
    await app.evaluate(`document.querySelector('.cb-item[data-id="b"] [data-act="later"]').click()`);
    await until(async () => (await ids(app)).join() === 'c,d,e');
    assert.equal(await focused(), 'c:later');
  });
});

test('"Let Claude do it" without a space: disabled, with the reason', async () => {
  await run({ codeburn: [S('a')], empty: true }, async ({ app, mock }) => {
    await app.waitFor(`${pop}`);
    assert.equal(await app.evaluate(`document.querySelector('[data-act="do"]').disabled`), true);
    assert.match(await app.evaluate(`${pop}.textContent`), /Add a space first/);
    await app.click('[data-act="do"]').catch(() => {});
    await sleep(300);
    assert.equal(mock.calls.some((c) => c.method === 'agents.create'), false);
  });
});

test('never takes focus: the cursor stays in the terminal when the pop-up appears', async () => {
  await run({ codeburn: FIVE, codeburnDelay: 2500 }, async ({ app }) => {
    await app.waitFor(`document.querySelectorAll('.agent-card').length >= 3`);
    await app.click('.agent-card[data-agent="docs-pass"]');
    await app.waitFor(`document.querySelector('.term-slot[data-agent="docs-pass"] textarea')`);
    const focus = () => app.evaluate(`(() => { const t = document.querySelector('.term-slot[data-agent="docs-pass"] textarea'); t.focus(); return document.activeElement === t; })()`);
    assert.equal(await focus(), true);
    await app.waitFor(`${pop}`, 15000);
    assert.equal(await app.evaluate(`document.activeElement === document.querySelector('.term-slot[data-agent="docs-pass"] textarea')`), true);
    // typing still goes to the terminal
    await app.insertText('hello');
    await until(async () => /hello/.test(await app.evaluate(`window.__cc.termText('docs-pass') || ''`)));
  });
});

test('waits while a dialog is open, then appears', async () => {
  await run({ codeburn: FIVE, codeburnDelay: 1500 }, async ({ app }) => {
    await app.waitFor(`document.querySelectorAll('.agent-card').length >= 3`);
    await app.press(',', comma);
    await app.waitFor(`document.querySelector('[data-modal="settings"]')`);
    await sleep(3200); // longer than the core's delay
    assert.equal(await app.evaluate(`!!${pop}`), false);
    await app.press('Escape');
    await app.waitFor(`!document.querySelector('[data-modal]')`);
    await app.waitFor(`${pop}`, 5000);
  });
});
