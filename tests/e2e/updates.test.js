// @ts-check
'use strict';
/**
 * End-to-end (M5 D): the core-version banner (older / newer / same core), "Restart now", and the update notice
 * (⋯ menu, Settings, the off switch) against the dev mock core and a local fake release server.
 * Never the real GitHub API: CC_UPDATE_URL points at 127.0.0.1.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const { startMockCore } = require('../../packages/app/src/renderer/dev/mock-core.js');
const { launchApp, sleep } = require('../../packages/app/src/renderer/dev/cdp.js');

const APP_VERSION = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'package.json'), 'utf8')).version;

/** A releases/latest server. @param {string|null} tag null = not found */
async function releaseServer(tag) {
  const hits = [];
  const server = http.createServer((req, res) => {
    hits.push(req.url);
    if (!tag) { res.writeHead(404); res.end('{}'); return; }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ tag_name: tag, name: tag, html_url: `https://github.com/SeanRegev/CC-Dashboard/releases/tag/${tag}` }));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', () => r(undefined)));
  return { url: `http://127.0.0.1:${/** @type {any} */ (server.address()).port}/latest`, hits, close: () => new Promise((r) => { server.closeAllConnections(); server.close(() => r(undefined)); }) };
}

/** One app on one mock core that reports `version`. */
async function session(version, update) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-e2e-upd-'));
  const mock = await startMockCore({ home, static: true, version });
  const app = await launchApp({ env: { CC_HOME: home, CC_UPDATE_URL: update.url, CC_UPDATE_STARTUP_MS: '0' }, size: '1280x800' });
  await app.waitFor(`document.querySelectorAll('.agent-card').length >= 3`);
  return { home, mock, app, async end() { await app.close(); await mock.close(); try { fs.rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* Windows may still hold a file */ } } };
}

const banner = (/** @type {any} */ app) => app.evaluate(`(() => { const b = document.querySelector('.update-banner'); return b ? { text: b.textContent, kind: b.className, restart: !!b.querySelector('[data-act="restart-core"]'), dismiss: !!b.querySelector('[data-act="dismiss-update-banner"]') } : null; })()`);

test('an older core: banner with Restart now; the click stops the core through core.shutdown', async () => {
  const rel = await releaseServer(null);
  const s = await session('0.0.1', rel);
  try {
    await s.app.waitFor(`document.querySelector('.update-banner')`);
    const b = await banner(s.app);
    assert.match(b.text, /The background service is from version 0\.0\.1\. Restart it to finish the update\. Your agents will stop and can be resumed\./);
    assert.equal(b.restart, true);
    assert.equal(b.dismiss, false);
    await s.app.click('.update-banner [data-act="restart-core"]');
    const end = Date.now() + 15000;
    while (!s.mock.calls.some((c) => c.method === 'core.shutdown') && Date.now() < end) await sleep(100);
    assert.ok(s.mock.calls.some((c) => c.method === 'core.shutdown'), 'core.shutdown was called');
  } finally { await s.end(); await rel.close(); }
});

test('a newer core: a warning only, with Dismiss', async () => {
  const rel = await releaseServer(null);
  const s = await session('99.0.0', rel);
  try {
    await s.app.waitFor(`document.querySelector('.update-banner')`);
    const b = await banner(s.app);
    assert.match(b.text, /newer than this app/);
    assert.equal(b.restart, false);
    await s.app.click('.update-banner [data-act="dismiss-update-banner"]');
    await s.app.waitFor(`!document.querySelector('.update-banner')`);
  } finally { await s.end(); await rel.close(); }
});

test('the same version of core (or one that is not a version): no banner', async () => {
  const rel = await releaseServer(null);
  const s = await session(APP_VERSION, rel);
  try {
    await sleep(800);
    assert.equal(await banner(s.app), null);
  } finally { await s.end(); await rel.close(); }
});

test('a newer release: notice in the ⋯ menu and Settings; the off switch is saved; no notice for the same version', async () => {
  const rel = await releaseServer('v99.1.0');
  const s = await session(APP_VERSION, rel);
  try {
    await s.app.waitFor(`document.querySelector('#btn-menu.has-update')`, 15000);
    await s.app.click('#btn-menu');
    await s.app.waitFor(`document.querySelector('#menu-update')`);
    assert.match(await s.app.evaluate(`document.querySelector('#menu-update').textContent`), /Version 99\.1\.0 is available/);
    await s.app.press('Escape');
    await s.app.press(',', { ctrl: true, code: 'Comma', keyCode: 188 });
    await s.app.waitFor(`document.querySelector('#set-updates')`);
    await s.app.waitFor(`/99\\.1\\.0 is available/.test(document.getElementById('set-update-status').textContent)`);
    assert.equal(await s.app.evaluate(`document.getElementById('set-open-release').hidden`), false);
    // turn the daily check off: saved by the main process, and the notice leaves the menu
    await s.app.click('#set-update-auto');
    await s.app.waitFor(`!document.getElementById('set-update-auto').checked`);
    const file = path.join(s.home, 'update-state.json');
    const end = Date.now() + 8000;
    while (Date.now() < end && JSON.parse(fs.readFileSync(file, 'utf8')).enabled !== false) await sleep(100);
    assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).enabled, false);
    await s.app.press('Escape');
    await s.app.waitFor(`!document.querySelector('#btn-menu.has-update')`);
    // Check for updates still works by hand
    await s.app.press(',', { ctrl: true, code: 'Comma', keyCode: 188 });
    await s.app.waitFor(`document.querySelector('#set-check-update')`);
    const before = rel.hits.length;
    await s.app.click('#set-check-update');
    await s.app.waitFor(`/is available/.test(document.getElementById('set-update-status').textContent)`);
    assert.ok(rel.hits.length > before);
  } finally { await s.end(); await rel.close(); }
});

test('offline: no notice and no complaint on its own; the manual check says it could not check', async () => {
  const rel = await releaseServer(null); // answers 404, like an unreachable service
  const s = await session(APP_VERSION, rel);
  try {
    await sleep(800);
    assert.equal(await s.app.evaluate(`!!document.querySelector('#btn-menu.has-update')`), false);
    assert.equal(await banner(s.app), null);
    await s.app.press(',', { ctrl: true, code: 'Comma', keyCode: 188 });
    await s.app.waitFor(`document.querySelector('#set-check-update')`);
    assert.equal(await s.app.evaluate(`document.getElementById('set-update-status').textContent`), '', 'silent until asked');
    await s.app.click('#set-check-update');
    await s.app.waitFor(`/Could not check/.test(document.getElementById('set-update-status').textContent)`);
  } finally { await s.end(); await rel.close(); }
});
