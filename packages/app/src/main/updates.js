// @ts-check
'use strict';
/**
 * Update notice (M5 track D). Once a day, and when Settings asks, read the latest GitHub release; a newer
 * version than this app's becomes a notice (⋯ menu, Settings) with a button that opens the release page.
 * Nothing is downloaded or installed (that needs code signing, later). Offline or any other failure: silent
 * (the manual check says it could not check). The user can turn the daily check off.
 *
 * State: <CC_HOME>/update-state.json { enabled, checkedAt, latest: {version, url, name} | null }.
 * IPC: cc:update:get → status, cc:update:check → status (runs now), cc:update:set { enabled } → status,
 *      cc:update:open (opens the release page we found), pushes 'cc:update' (status) to the window.
 * Env: CC_UPDATE_URL  releases/latest URL override (tests: a local fake server; http allowed only then)
 *      CC_UPDATE_STARTUP_MS  delay before the first automatic check (default 20 s)
 */
const fs = require('fs');
const path = require('path');

const DEFAULT_URL = 'https://api.github.com/repos/SeanRegev/CC-Dashboard/releases/latest';
const DAY_MS = 24 * 3600e3;
const TIMEOUT_MS = 10000;

/** Dotted numbers compare numerically; a release beats its pre-release; non-versions are never newer. @param {any} a @param {any} b */
function isNewerVersion(a, b) {
  const parse = (/** @type {any} */ v) => {
    const m = /^v?(\d+(?:\.\d+)*)(?:-([0-9A-Za-z.-]+))?$/.exec(String(v || '').trim());
    return m ? { nums: m[1].split('.').map(Number), pre: m[2] || '' } : null;
  };
  const x = parse(a);
  const y = parse(b);
  if (!x || !y) return false;
  for (let i = 0; i < Math.max(x.nums.length, y.nums.length); i++) {
    const d = (x.nums[i] || 0) - (y.nums[i] || 0);
    if (d) return d > 0;
  }
  if (x.pre === y.pre) return false;
  if (!x.pre) return true;
  if (!y.pre) return false;
  return x.pre.localeCompare(y.pre, 'en', { numeric: true }) > 0;
}

/**
 * What we keep of a releases/latest answer; null when it is not usable. Drafts and pre-releases are ignored
 * (GitHub's "latest" never returns them, but a fake server might).
 * @param {any} json @param {{allowHttp?: boolean}} [o]
 * @returns {{version: string, url: string, name: string}|null}
 */
function parseRelease(json, o = {}) {
  if (!json || typeof json !== 'object' || json.draft || json.prerelease) return null;
  const tag = typeof json.tag_name === 'string' ? json.tag_name.trim() : '';
  const version = tag.replace(/^v/i, '');
  if (!/^\d+(\.\d+)*(-[0-9A-Za-z.-]+)?$/.test(version)) return null;
  let url = '';
  try {
    const u = new URL(String(json.html_url || ''));
    if (u.protocol === 'https:' || (o.allowHttp && u.protocol === 'http:')) url = u.href;
  } catch { /* no page to open */ }
  if (!url) return null;
  return { version, url, name: typeof json.name === 'string' ? json.name.slice(0, 120) : '' };
}

/** @param {{enabled: boolean, checkedAt: number}} st @param {number} now */
function checkDue(st, now) { return st.enabled && (!st.checkedAt || now - st.checkedAt >= DAY_MS || st.checkedAt > now); }

/** @param {string} file @returns {{enabled: boolean, checkedAt: number, latest: {version: string, url: string, name: string}|null}} */
function loadState(file) {
  /** @type {any} */
  let j = null;
  try { j = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { /* first run */ }
  const l = j && j.latest;
  const latest = l && typeof l.version === 'string' && typeof l.url === 'string' ? { version: l.version, url: l.url, name: typeof l.name === 'string' ? l.name : '' } : null;
  return { enabled: !j || j.enabled !== false, checkedAt: j && Number.isFinite(j.checkedAt) ? j.checkedAt : 0, latest };
}

/** @param {string} file @param {object} state */
function saveState(file, state) {
  const tmp = `${file}.${process.pid}.tmp`;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(tmp, JSON.stringify(state, null, 2));
  fs.renameSync(tmp, file);
}

/**
 * @param {{home: string, currentVersion: () => string, openExternal: (url: string) => any, notify?: (status: any) => void,
 *          env?: NodeJS.ProcessEnv, fetch?: typeof fetch, now?: () => number}} deps
 */
function createUpdates(deps) {
  const env = deps.env || process.env;
  const url = (env.CC_UPDATE_URL || '').trim() || DEFAULT_URL;
  const allowHttp = Boolean((env.CC_UPDATE_URL || '').trim());
  const doFetch = deps.fetch || globalThis.fetch;
  const now = deps.now || Date.now;
  const file = path.join(deps.home, 'update-state.json');
  let state = loadState(file);
  let checking = false;
  /** @type {string} */
  let error = '';
  /** @type {any} */
  let timer = null;

  function status() {
    const current = String(deps.currentVersion() || '');
    const latest = state.latest;
    const available = Boolean(latest && isNewerVersion(latest.version, current));
    return { enabled: state.enabled, current, latest, available, checkedAt: state.checkedAt, checking, error };
  }
  const push = () => { try { if (deps.notify) deps.notify(status()); } catch { /* window gone */ } };

  /** Read the latest release now. Never throws. */
  async function check() {
    if (checking) return status();
    checking = true; error = ''; push();
    try {
      if (typeof doFetch !== 'function') throw new Error('no fetch');
      const ctl = new AbortController();
      const t = setTimeout(() => ctl.abort(), TIMEOUT_MS);
      let res;
      try {
        res = await doFetch(url, { signal: ctl.signal, headers: { accept: 'application/vnd.github+json', 'user-agent': 'CC-Dashboard-update-check' } });
      } finally { clearTimeout(t); }
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const rel = parseRelease(await res.json(), { allowHttp });
      if (!rel) throw new Error('unexpected answer');
      state = { ...state, latest: rel, checkedAt: now() };
      try { saveState(file, state); } catch { /* not saved: asks again next time */ }
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
    } finally {
      checking = false;
    }
    push();
    return status();
  }

  /** @param {boolean} enabled */
  function setEnabled(enabled) {
    state = { ...state, enabled: Boolean(enabled) };
    try { saveState(file, state); } catch { /* keep in memory */ }
    push();
    return status();
  }

  /** Automatic check when one is due; then every hour look again whether a day has passed. @param {number} [firstDelayMs] */
  function start(firstDelayMs = Number(env.CC_UPDATE_STARTUP_MS) >= 0 && env.CC_UPDATE_STARTUP_MS !== undefined ? Number(env.CC_UPDATE_STARTUP_MS) : 20000) {
    const tick = () => { if (checkDue(state, now())) check().catch(() => {}); };
    const first = setTimeout(tick, firstDelayMs);
    if (first.unref) first.unref();
    timer = setInterval(tick, 3600e3);
    if (timer.unref) timer.unref();
  }

  function stop() { clearInterval(timer); }

  /** Open the release page we found (never a URL from the renderer). */
  function openRelease() {
    const s = status();
    if (!s.latest) return false;
    deps.openExternal(s.latest.url);
    return true;
  }

  return { status, check, setEnabled, start, stop, openRelease };
}

/** @param {{ipcMain: Electron.IpcMain, app: Electron.App, shell: Electron.Shell, getWindow: () => Electron.BrowserWindow|null, home: string}} d */
function register(d) {
  const updates = createUpdates({
    home: d.home,
    currentVersion: () => d.app.getVersion(),
    openExternal: (u) => d.shell.openExternal(u),
    notify: (s) => { const w = d.getWindow(); if (w && !w.isDestroyed()) w.webContents.send('cc:update', s); },
  });
  d.ipcMain.handle('cc:update:get', () => updates.status());
  d.ipcMain.handle('cc:update:check', () => updates.check());
  d.ipcMain.handle('cc:update:set', (_e, /** @type {any} */ msg) => updates.setEnabled(Boolean(msg && msg.enabled)));
  d.ipcMain.handle('cc:update:open', () => updates.openRelease());
  d.app.whenReady().then(() => updates.start());
  return updates;
}

module.exports = { register, createUpdates, isNewerVersion, parseRelease, checkDue, loadState, DEFAULT_URL };
