// @ts-check
'use strict';
// Update notice (main/updates.js): parsing, the daily schedule, the off switch, and a local fake release server.
// Never the real GitHub API: CC_UPDATE_URL points at a server on 127.0.0.1.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const U = require('../../packages/app/src/main/updates.js');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'cc-updates-'));

/** A fake releases/latest server. @param {() => {status?: number, body?: any, delay?: number}} answer */
async function fakeServer(answer) {
  const hits = [];
  const server = http.createServer((req, res) => {
    hits.push({ url: req.url, ua: req.headers['user-agent'] });
    const a = answer();
    setTimeout(() => { res.writeHead(a.status || 200, { 'content-type': 'application/json' }); res.end(typeof a.body === 'string' ? a.body : JSON.stringify(a.body ?? {})); }, a.delay || 0);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', () => r(undefined)));
  const url = `http://127.0.0.1:${/** @type {any} */ (server.address()).port}/releases/latest`;
  return { url, hits, close: () => new Promise((r) => { server.closeAllConnections(); server.close(() => r(undefined)); }) };
}

const release = (tag, extra = {}) => ({ tag_name: tag, name: `Release ${tag}`, html_url: `https://github.com/SeanRegev/CC-Dashboard/releases/tag/${tag}`, ...extra });

test('isNewerVersion: numeric, pre-releases, junk', () => {
  assert.equal(U.isNewerVersion('0.10.0', '0.9.2'), true);
  assert.equal(U.isNewerVersion('0.5.0', '0.4.0'), true);
  assert.equal(U.isNewerVersion('v1.0.0', '0.9.9'), true);
  assert.equal(U.isNewerVersion('0.4.0', '0.4.0'), false);
  assert.equal(U.isNewerVersion('0.3.9', '0.4.0'), false);
  assert.equal(U.isNewerVersion('1.0.0', '1.0.0-beta.1'), true);
  assert.equal(U.isNewerVersion('1.0.0-beta.1', '1.0.0'), false);
  assert.equal(U.isNewerVersion('latest', '0.4.0'), false);
  assert.equal(U.isNewerVersion('', ''), false);
});

test('parseRelease: needs a version tag and an https page; drafts and pre-releases are ignored', () => {
  assert.deepEqual(U.parseRelease(release('v0.5.0')), { version: '0.5.0', url: 'https://github.com/SeanRegev/CC-Dashboard/releases/tag/v0.5.0', name: 'Release v0.5.0' });
  assert.equal(U.parseRelease(release('v0.5.0', { draft: true })), null);
  assert.equal(U.parseRelease(release('v0.5.0', { prerelease: true })), null);
  assert.equal(U.parseRelease(release('nightly')), null);
  assert.equal(U.parseRelease(release('v1.0.0', { html_url: 'javascript:alert(1)' })), null);
  assert.equal(U.parseRelease(release('v1.0.0', { html_url: 'http://example.com/x' })), null, 'plain http only when the URL is overridden');
  assert.ok(U.parseRelease(release('v1.0.0', { html_url: 'http://127.0.0.1/x' }), { allowHttp: true }));
  assert.equal(U.parseRelease(null), null);
  assert.equal(U.parseRelease('x'), null);
});

test('checkDue: once a day, never when off, a clock set back counts as due', () => {
  const now = 1_000_000_000_000;
  assert.equal(U.checkDue({ enabled: true, checkedAt: 0 }, now), true);
  assert.equal(U.checkDue({ enabled: true, checkedAt: now - 3600e3 }, now), false);
  assert.equal(U.checkDue({ enabled: true, checkedAt: now - 25 * 3600e3 }, now), true);
  assert.equal(U.checkDue({ enabled: false, checkedAt: 0 }, now), false);
  assert.equal(U.checkDue({ enabled: true, checkedAt: now + 5 * 3600e3 }, now), true);
});

test('check against a fake server: a newer release becomes the notice and is remembered; open goes to its page', async (t) => {
  const home = tmp();
  const srv = await fakeServer(() => ({ body: release('v9.1.0') }));
  t.after(async () => { await srv.close(); fs.rmSync(home, { recursive: true, force: true }); });
  const opened = [];
  const pushed = [];
  const up = U.createUpdates({ home, currentVersion: () => '0.4.0', openExternal: (u) => opened.push(u), notify: (s) => pushed.push(s), env: { CC_UPDATE_URL: srv.url } });
  assert.equal(up.status().available, false);
  assert.equal(up.openRelease(), false, 'nothing to open yet');
  const s = await up.check();
  assert.equal(s.available, true);
  assert.equal(s.latest.version, '9.1.0');
  assert.equal(s.error, '');
  assert.ok(srv.hits[0].ua && /CC-Dashboard/.test(srv.hits[0].ua));
  assert.ok(pushed.some((p) => p.checking) && pushed[pushed.length - 1].available, 'the window hears about it');
  assert.equal(up.openRelease(), true);
  assert.deepEqual(opened, ['https://github.com/SeanRegev/CC-Dashboard/releases/tag/v9.1.0']);
  // remembered across a restart, and compared with the version running then
  const again = U.createUpdates({ home, currentVersion: () => '0.4.0', openExternal() {}, env: { CC_UPDATE_URL: srv.url } });
  assert.equal(again.status().available, true);
  const upgraded = U.createUpdates({ home, currentVersion: () => '9.1.0', openExternal() {}, env: { CC_UPDATE_URL: srv.url } });
  assert.equal(upgraded.status().available, false, 'no notice once the app is that version');
});

test('the same version or an older release is no notice', async (t) => {
  const home = tmp();
  const srv = await fakeServer(() => ({ body: release('v0.4.0') }));
  t.after(async () => { await srv.close(); fs.rmSync(home, { recursive: true, force: true }); });
  const up = U.createUpdates({ home, currentVersion: () => '0.4.0', openExternal() {}, env: { CC_UPDATE_URL: srv.url } });
  const s = await up.check();
  assert.equal(s.available, false);
  assert.ok(s.checkedAt > 0);
});

test('offline, errors, junk and timeouts are silent: no throw, no notice, an error string for the manual check', async (t) => {
  const home = tmp();
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  // nothing listens on this port
  const dead = http.createServer();
  await new Promise((r) => dead.listen(0, '127.0.0.1', () => r(undefined)));
  const port = /** @type {any} */ (dead.address()).port;
  await new Promise((r) => dead.close(() => r(undefined)));
  const off = U.createUpdates({ home, currentVersion: () => '0.4.0', openExternal() {}, env: { CC_UPDATE_URL: `http://127.0.0.1:${port}/x` } });
  const s = await off.check();
  assert.equal(s.available, false);
  assert.ok(s.error);
  assert.equal(s.checkedAt, 0, 'a failed check does not count as checked');
  for (const answer of [{ status: 500 }, { body: 'not json' }, { body: { nothing: true } }]) {
    const srv = await fakeServer(() => answer);
    const up = U.createUpdates({ home, currentVersion: () => '0.4.0', openExternal() {}, env: { CC_UPDATE_URL: srv.url } });
    const r = await up.check();
    assert.equal(r.available, false, JSON.stringify(answer));
    assert.ok(r.error, JSON.stringify(answer));
    await srv.close();
  }
  const noFetch = U.createUpdates({ home, currentVersion: () => '0.4.0', openExternal() {}, env: {}, fetch: async () => { throw new Error('offline'); } });
  assert.equal((await noFetch.check()).error, 'offline');
});

test('the off switch: saved, no automatic check; the manual check still works', async (t) => {
  const home = tmp();
  const srv = await fakeServer(() => ({ body: release('v9.0.0') }));
  t.after(async () => { await srv.close(); fs.rmSync(home, { recursive: true, force: true }); });
  const env = { CC_UPDATE_URL: srv.url, CC_UPDATE_STARTUP_MS: '0' };
  const up = U.createUpdates({ home, currentVersion: () => '0.4.0', openExternal() {}, env });
  assert.equal(up.setEnabled(false).enabled, false);
  assert.equal(JSON.parse(fs.readFileSync(path.join(home, 'update-state.json'), 'utf8')).enabled, false);
  const again = U.createUpdates({ home, currentVersion: () => '0.4.0', openExternal() {}, env });
  assert.equal(again.status().enabled, false, 'remembered');
  again.start(0);
  await new Promise((r) => setTimeout(r, 150));
  assert.equal(srv.hits.length, 0, 'no automatic check while off');
  again.stop();
  assert.equal((await again.check()).available, true, 'Check for updates always works');
  assert.equal(srv.hits.length, 1);
});

test('the automatic check runs once when due, not again within a day', async (t) => {
  const home = tmp();
  const srv = await fakeServer(() => ({ body: release('v9.0.0') }));
  t.after(async () => { await srv.close(); fs.rmSync(home, { recursive: true, force: true }); });
  const mk = () => U.createUpdates({ home, currentVersion: () => '0.4.0', openExternal() {}, env: { CC_UPDATE_URL: srv.url } });
  const a = mk();
  a.start(0);
  await new Promise((r) => setTimeout(r, 300));
  a.stop();
  assert.equal(srv.hits.length, 1);
  const b = mk(); // a later start the same day
  b.start(0);
  await new Promise((r) => setTimeout(r, 200));
  b.stop();
  assert.equal(srv.hits.length, 1, 'checked less than a day ago');
});
