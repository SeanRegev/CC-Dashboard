// @ts-check
'use strict';
/**
 * New-agent dialog while agents.create is slow (REAL core, fake Claude): the dialog must show that it is working
 * and a second Ctrl+Enter must not start a second agent. Temp CC_HOME, never the real claude.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const h = require('./helpers');
const { launchApp } = require('../../packages/app/src/renderer/dev/cdp.js');

const skip = h.missingPieces();
const sleep = (/** @type {number} */ ms) => new Promise((r) => setTimeout(r, ms));

test('slow agents.create: the dialog shows it is starting, and Ctrl+Enter twice creates one agent', { skip: skip || false, timeout: 120000 }, async (t) => {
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
  // delay every agents.create frame by 2 s on its way to the core
  await app.evaluate(`(() => { const o = WebSocket.prototype.send; window.__creates = 0;
    WebSocket.prototype.send = function (d) { if (typeof d === 'string' && d.indexOf('agents.create') >= 0) { window.__creates++; setTimeout(() => o.call(this, d), 2000); return; } return o.call(this, d); }; })()`);
  await app.press('t', { ctrl: true });
  await app.waitFor(`document.querySelector('[data-modal="new-agent"]')`, 5000);
  await app.evaluate(`document.getElementById('na-name').value = 'slow-one'`);
  await app.press('Enter', { ctrl: true });
  await sleep(300);
  await app.press('Enter', { ctrl: true });
  await sleep(300);
  assert.match(await app.evaluate(`document.getElementById('na-create').textContent`), /Starting/);
  await app.waitFor(`!document.querySelector('[data-modal]')`, 10000);
  assert.equal(await app.evaluate('window.__creates'), 1);
  assert.equal(await app.evaluate(`document.querySelectorAll('.tab').length`), 1);
  assert.equal((await rpc.call('agents.list', {})).length, 1);
});
