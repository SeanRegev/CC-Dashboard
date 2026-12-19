// @ts-check
'use strict';
/**
 * The user's tools (REAL core, fake Claude, no Codex): the welcome screen marks what is installed, New agent offers
 * only marked tools, the Tools view adds one of the user's own and starts it. Temp CC_HOME, never the real tools.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const h = require('./helpers');
const { launchApp } = require('../../packages/app/src/renderer/dev/cdp.js');

const skip = h.missingPieces();

/** @param {import('node:test').TestContext} t @param {{space?: boolean}} o */
async function boot(t, o) {
  const ccHome = h.makeCcHome();
  const dir = path.join(ccHome, 'proj');
  fs.mkdirSync(dir, { recursive: true });
  /** @type {any[]} */ const closers = [];
  t.after(async () => { for (const c of closers.reverse()) { try { await c(); } catch { /* best effort */ } } h.removeCcHome(ccHome); });
  const core = await h.startCore({ ccHome, name: 'tools', env: { CC_FAKE_AUTH: JSON.stringify({ loggedIn: true, authMethod: 'claude.ai' }) } });
  closers.push(() => core.stop());
  const rpc = await h.connectRpc(core.info);
  closers.push(() => rpc.close());
  if (o.space) await rpc.call('spaces.add', { path: dir, name: 'Proj' });
  const app = await launchApp({ env: h.testEnv({ ccHome }), size: '1280x800' });
  closers.push(() => app.close());
  const saved = () => { try { return JSON.parse(fs.readFileSync(path.join(ccHome, 'ui-settings.json'), 'utf8')); } catch { return {}; } };
  return { app, rpc, dir, saved };
}

const row = (/** @type {string} */ name) => `document.querySelector('.tl-row[data-tool="${name}"]')`;
const choices = `[...document.querySelectorAll('[data-name="provider"] .seg')].map((b) => b.textContent).join()`;

test('welcome: installed tools are marked, a marked missing one says how to install it, and New agent follows the marks', { skip: skip || false, timeout: 120000 }, async (t) => {
  const { app, rpc, dir, saved } = await boot(t, {});
  await app.waitFor(`${row('Claude Code')} && ${row('Claude Code')}.querySelector('.tl-status').textContent === 'Ready'`, 20000);
  assert.equal(await app.evaluate(`[...document.querySelectorAll('[data-mark]')].map((b) => b.checked).join()`), 'true,false,false');
  assert.equal(await app.evaluate(`${row('Codex')}.querySelector('.tl-status').textContent`), 'Not installed');
  assert.equal(await app.evaluate(`!!document.querySelector('.tl-help')`), false, 'no install help for a tool the user did not mark');
  assert.equal(saved().tools || null, null, 'nothing is saved before the user chose');

  await app.evaluate(`(() => { const b = document.querySelector('[data-mark="codex"]'); b.focus(); b.click(); })()`);
  await app.waitFor(`document.querySelector('.tl-help code')`, 5000);
  assert.equal(await app.evaluate(`document.querySelector('.tl-help code').textContent`), 'npm install -g @openai/codex');
  assert.equal(await app.evaluate(`document.activeElement.dataset.mark`), 'codex', 'the keyboard focus stays on the checkbox');
  assert.deepEqual(saved().tools, { claude: true, codex: true, custom: false });

  await rpc.call('spaces.add', { path: dir, name: 'Proj' });
  await app.waitFor(`document.querySelector('.space')`, 10000);
  await app.waitFor(`!document.querySelector('.tools-list')`, 5000); // the welcome screen is gone
  await app.click('.space');
  await app.press('t', { ctrl: true });
  await app.waitFor(`document.querySelector('[data-modal="new-agent"]')`, 5000);
  assert.equal(await app.evaluate(choices), 'Claude Code,Codex');
  assert.equal(await app.evaluate(`document.getElementById('na-tool-note').offsetParent === null`), true);
  await app.click('[data-name="provider"] [data-value="codex"]');
  assert.match(String(await app.evaluate(`document.getElementById('na-tool-note').textContent`)), /Codex: not installed.*npm install -g @openai\/codex/);
});

test('Tools view: one marked tool hides the choice; the user adds their own tool, starts it and removes it', { skip: skip || false, timeout: 120000 }, async (t) => {
  const { app, rpc, saved } = await boot(t, { space: true });
  await app.waitFor(`document.querySelector('.space')`, 20000);
  for (let i = 0; i < 100 && !saved().tools; i++) await new Promise((r) => setTimeout(r, 100));
  assert.deepEqual(saved().tools, { claude: true, codex: false, custom: false }, 'with a space there is no welcome screen: what was found is marked');
  await app.click('.space');
  await app.press('t', { ctrl: true });
  await app.waitFor(`document.querySelector('[data-modal="new-agent"]')`, 5000);
  assert.equal(await app.evaluate(`document.querySelector('[data-name="provider"]').offsetParent === null`), true, 'nothing to choose');
  await app.press('Escape');

  await app.click('#sb-tools');
  await app.waitFor(`window.__cc.snapshot().view === 'tools' && document.querySelector('#tl-add').offsetParent`, 5000);
  await app.click('#tl-add');
  assert.match(String(await app.evaluate(`document.querySelector('.view-tools .form-error').textContent`)), /name/);
  const command = `"${process.execPath}" -i`;
  await app.evaluate(`document.getElementById('tl-name').value = 'Node'; document.getElementById('tl-command').value = ${JSON.stringify(command)}`);
  await app.click('#tl-add');
  await app.waitFor(`${row('Node')} && ${row('Node')}.querySelector('.tl-status').textContent === 'Installed'`, 15000);

  await app.press('t', { ctrl: true });
  await app.waitFor(`document.querySelector('[data-modal="new-agent"]')`, 5000);
  assert.equal(await app.evaluate(choices), 'Claude Code,Node');
  await app.evaluate(`document.querySelectorAll('[data-name="provider"] .seg')[1].click()`);
  assert.equal(await app.evaluate(`document.getElementById('na-command').offsetParent === null`), true, 'its command is known');
  await app.evaluate(`document.getElementById('na-name').value = 'mine'; document.getElementById('na-create').click()`);
  await app.waitFor(`document.querySelectorAll('.tab').length === 1`, 15000);
  const { agent } = (await rpc.call('agents.list')).find((/** @type {any} */ r) => r.agent.name === 'mine');
  assert.deepEqual([agent.provider, agent.command], ['custom', command]);

  await app.press('O', { ctrl: true, shift: true, code: 'KeyO' });
  await app.waitFor(`${row('Node')}`, 5000);
  await app.click('.tl-remove');
  await app.waitFor(`!${row('Node')}`, 5000);
  assert.deepEqual(saved().customTools, []);
});
