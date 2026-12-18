// @ts-check
'use strict';
/**
 * New-agent dialog while agents.create is slow (REAL core, fake Claude): the dialog closes at once, a failed create
 * brings it back with what was typed, and a second Ctrl+Enter must not start a second agent. Temp CC_HOME, never the real claude.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const h = require('./helpers');
const { launchApp } = require('../../packages/app/src/renderer/dev/cdp.js');

const skip = h.missingPieces();
const sleep = (/** @type {number} */ ms) => new Promise((r) => setTimeout(r, ms));

test('the dialog closes at submit; a slow create opens the terminal when it answers; a failed create brings the dialog back; double Ctrl+Enter creates one agent', { skip: skip || false, timeout: 120000 }, async (t) => {
  const ccHome = h.makeCcHome();
  const dir = path.join(ccHome, 'proj');
  fs.mkdirSync(dir, { recursive: true });
  /** @type {any[]} */ const closers = [];
  t.after(async () => { for (const c of closers.reverse()) { try { await c(); } catch { /* best effort */ } } h.removeCcHome(ccHome); });
  const core = await h.startCore({ ccHome, name: 'newagent-slow' });
  closers.push(() => core.stop());
  const rpc = await h.connectRpc(core.info);
  closers.push(() => rpc.close());
  await rpc.call('hello', { clientName: 'e2e-newagent' });
  const space = await rpc.call('spaces.add', { path: dir, name: 'Proj' });
  const app = await launchApp({ env: h.testEnv({ ccHome }), size: '1280x800' });
  closers.push(() => app.close());
  await app.waitFor(`document.querySelector('.space[data-space="${space.id}"]')`, 20000);
  await app.click(`.space[data-space="${space.id}"]`);
  // delay every agents.create frame by 2 s on its way to the core; window.__fail makes the core refuse it
  await app.evaluate(`(() => { const o = WebSocket.prototype.send; window.__creates = 0;
    WebSocket.prototype.send = function (d) { if (typeof d === 'string' && d.indexOf('agents.create') >= 0) { window.__creates++; if (window.__fail) d = d.replace('agents.create', 'agents.nope'); setTimeout(() => o.call(this, d), 2000); return; } return o.call(this, d); }; })()`);
  const open = async () => { await app.press('t', { ctrl: true }); await app.waitFor(`document.querySelector('[data-modal="new-agent"]')`, 5000); };
  // failing create: the dialog comes back with what was typed and the error; Cancel works; a second try works
  await app.evaluate('window.__fail = true');
  await open();
  await app.evaluate(`document.getElementById('na-name').value = 'try-one'; document.getElementById('na-prompt').value = 'my prompt'`);
  await app.press('Enter', { ctrl: true });
  await app.waitFor(`!document.querySelector('[data-modal]')`, 1000); // gone right away
  await app.waitFor(`document.querySelector('[data-modal="new-agent"] .form-error').textContent.length > 0`, 10000);
  assert.equal(await app.evaluate(`document.getElementById('na-prompt').value`), 'my prompt');
  assert.equal(await app.evaluate(`document.getElementById('na-name').value`), 'try-one');
  await app.press('Escape');
  await app.waitFor(`!document.querySelector('[data-modal]')`, 2000);
  await open();
  await app.evaluate(`document.getElementById('na-name').value = 'try-two'`);
  await app.press('Enter', { ctrl: true });
  await app.waitFor(`document.querySelector('[data-modal="new-agent"] .form-error').textContent.length > 0`, 10000);
  await app.evaluate('window.__fail = false');
  await app.evaluate(`document.getElementById('na-create').click()`); // second try, on the reopened dialog
  await app.waitFor(`!document.querySelector('[data-modal]')`, 1000);
  await app.waitFor(`document.querySelectorAll('.tab').length === 1`, 10000);
  // the create fails while another dialog is open: that dialog stays, and the next New agent brings the typed text back
  await app.evaluate('window.__fail = true');
  await open();
  await app.evaluate(`document.getElementById('na-prompt').value = 'kept prompt'`);
  await app.press('Enter', { ctrl: true });
  await app.waitFor(`!document.querySelector('[data-modal]')`, 1000);
  await app.press('k', { ctrl: true });
  await app.waitFor(`document.querySelector('[data-modal="quick-switch"]')`, 1500);
  await app.waitFor(`document.querySelector('.toast.error')`, 10000);
  assert.ok(await app.evaluate(`!!document.querySelector('[data-modal="quick-switch"]')`));
  await app.press('Escape');
  await open();
  assert.equal(await app.evaluate(`document.getElementById('na-prompt').value`), 'kept prompt');
  await app.press('Escape');
  await app.waitFor(`!document.querySelector('[data-modal]')`, 2000);
  await open();
  assert.equal(await app.evaluate(`document.getElementById('na-prompt').value`), '', 'brought back once only');
  await app.press('Escape');
  await app.evaluate('window.__fail = false');
  // slow create + double Ctrl+Enter in one tick: dialog gone at once, one agent, focus in its terminal
  const before = await app.evaluate('window.__creates');
  await open();
  await app.evaluate(`document.getElementById('na-name').value = 'slow-one';
    const f = document.querySelector('.new-agent-modal'); const ev = () => new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true, cancelable: true });
    f.dispatchEvent(ev()); f.dispatchEvent(ev());`);
  await app.waitFor(`!document.querySelector('[data-modal]')`, 1000);
  assert.equal(await app.evaluate(`document.querySelectorAll('.tab').length`), 1, 'terminal not open before the core answers');
  await app.waitFor(`document.querySelectorAll('.tab').length === 2`, 10000);
  assert.equal(await app.evaluate('window.__creates') - before, 1);
  await app.waitFor(`document.activeElement && !!document.activeElement.closest('.xterm')`, 5000);
  assert.equal((await rpc.call('agents.list', {})).length, 2);
});
