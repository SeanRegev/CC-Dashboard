// @ts-check
'use strict';
/**
 * Codex agents in the app (REAL core, fake Codex and fake Claude): the New agent dialog's tool picker, the tool icon
 * wherever an agent is shown, and Allow on a Codex prompt. Temp CC_HOME, never the real tools.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const h = require('./helpers');
const { launchApp } = require('../../packages/app/src/renderer/dev/cdp.js');

const skip = h.missingPieces();
const FAKE_CODEX = `"${process.execPath}" "${path.join(h.REPO || path.resolve(__dirname, '..', '..'), 'tests', 'fake-codex.js')}"`;

test('pick Codex in the dialog, see its icon beside the Claude one, allow its command', { skip: skip || false, timeout: 120000 }, async (t) => {
  const ccHome = h.makeCcHome();
  const dir = path.join(ccHome, 'proj');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(ccHome, 'ui-settings.json'), JSON.stringify({ tools: { claude: true, codex: true, custom: true } }));
  /** @type {any[]} */ const closers = [];
  t.after(async () => { for (const c of closers.reverse()) { try { await c(); } catch { /* best effort */ } } h.removeCcHome(ccHome); });
  const core = await h.startCore({ ccHome, name: 'codex', env: { CC_CODEX: FAKE_CODEX } });
  closers.push(() => core.stop());
  const rpc = await h.connectRpc(core.info);
  closers.push(() => rpc.close());
  const space = await rpc.call('spaces.add', { path: dir, name: 'Proj' });
  const claude = await rpc.call('agents.create', { spaceId: space.id, name: 'cl' });
  const app = await launchApp({ env: h.testEnv({ ccHome }), size: '1280x800' });
  closers.push(() => app.close());
  await app.waitFor(`document.querySelector('.space[data-space="${space.id}"]')`, 20000);
  await app.click(`.space[data-space="${space.id}"]`);

  const models = `[...document.querySelectorAll('[data-name="model"] .seg')].map((b) => b.textContent).join()`;
  await app.press('t', { ctrl: true });
  await app.waitFor(`document.querySelector('[data-modal="new-agent"]')`, 5000);
  assert.equal(await app.evaluate(models), 'Default,Haiku,Sonnet,Opus');
  assert.equal(await app.evaluate(`document.querySelectorAll('[data-name="provider"] .seg .prov-badge svg').length`), 3);
  await app.click('[data-name="provider"] [data-value="codex"]');
  assert.equal(await app.evaluate(models), 'Default,Sol 6.2,Astra 6.3,Luna 6');
  await app.click('[data-name="model"] [data-value="gpt-6.3-astra"]');
  await app.evaluate(`document.getElementById('na-name').value = 'cx'; document.getElementById('na-prompt').value = 'permission please'`);
  await app.press('Enter', { ctrl: true });
  await app.waitFor(`document.querySelectorAll('.tab').length === 1`, 15000);

  const made = (await rpc.call('agents.list')).find((/** @type {any} */ r) => r.agent.name === 'cx').agent;
  assert.equal(made.provider, 'codex');
  assert.equal(made.model, 'gpt-6.3-astra');
  // One icon per agent in the sidebar, and on the open tab, each with a name for screen readers.
  const icons = (/** @type {string} */ root) => `[...document.querySelectorAll('${root} .prov-badge')].map((b) => (b.querySelector('svg') && !b.textContent ? 'icon' : b.textContent) + ':' + b.getAttribute('aria-label')).sort().join('|')`;
  await app.waitFor(`document.querySelectorAll('.agent-card .prov-badge').length === 2`, 5000);
  assert.match(String(await app.evaluate(icons('.tab'))), /^icon:Codex · Astra 6\.3$/);
  assert.ok(claude.id);

  await app.waitFor(`[...document.querySelectorAll('button')].some((b) => /^Allow/.test(b.textContent.trim()) && b.offsetParent)`, 20000);
  await app.evaluate(`[...document.querySelectorAll('button')].find((b) => /^Allow/.test(b.textContent.trim()) && b.offsetParent).click()`);
  for (let i = 0; i < 80; i++) {
    const row = (await rpc.call('agents.list')).find((/** @type {any} */ r) => r.agent.id === made.id);
    if (row.status.state === 'idle') break;
    assert.ok(i < 79, 'the Codex agent did not finish after Allow');
    await new Promise((r) => setTimeout(r, 250));
  }
  // The ChatGPT plan's limits in the top bar, after the Codex icon; the context in the pane footer.
  await app.waitFor(`document.querySelector('#usage-meter[data-plan="codex"]')`, 10000);
  assert.match(String(await app.evaluate(`document.querySelector('#usage-meter[data-plan="codex"]').textContent`)), /^5h 42%( · \d\d:\d\d)?Week 17%$/);
  assert.equal(await app.evaluate(`document.querySelectorAll('#usage-meter .ug-bar').length`), 2, 'Codex alone has the same bars as Claude alone');
  assert.match(String(await app.evaluate(`document.querySelector('.foot-item.gauge').textContent`)), /65k \/ 258k \(25%\)/);

  // Any other program: only a command to type, and its own icon.
  await app.press('t', { ctrl: true });
  await app.waitFor(`document.querySelector('[data-modal="new-agent"]')`, 5000);
  await app.click('[data-name="provider"] [data-value="custom"]');
  assert.equal(await app.evaluate(`[...document.querySelectorAll('#na-prompt, [data-name="model"], [data-name="mode"]')].filter((x) => x.offsetParent).length`), 0);
  await app.evaluate(`document.getElementById('na-create').click()`);
  assert.match(String(await app.evaluate(`document.querySelector('.form-error').textContent`)), /Type the command/);
  await app.evaluate(`document.getElementById('na-name').value = 'other'; document.getElementById('na-command').value = 'node -i'`);
  await app.evaluate(`document.getElementById('na-create').click()`);
  await app.waitFor(`document.querySelectorAll('.tab').length === 2`, 15000);
  const other = (await rpc.call('agents.list')).find((/** @type {any} */ r) => r.agent.name === 'other').agent;
  assert.equal(other.command, 'node -i');
  await app.waitFor(`document.querySelector('.prov-badge[aria-label="Other: node -i"]')`, 5000);
});
