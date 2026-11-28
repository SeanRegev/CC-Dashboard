// @ts-check
/**
 * Updates (M5 track D): the core-version banner and the update-notice state.
 *
 *   createUpdateBanner(ctx, host)  banner above the workspace when the running core is not this app's version:
 *                                  older -> "Restart now" (stops the core and starts this app's own), newer -> a warning
 *   initUpdates(bridge, onChange)  loads the update-notice status (main/updates.js) and keeps it live
 *   updateInfo()                   the latest status { enabled, current, latest, available, ... } or null
 *   compareVersions(a, b)          'older' | 'same' | 'newer' | 'unknown' (a relative to b)
 */
import { h, mount } from '../dom.js';

/** @param {any} v @returns {{nums:number[], pre:string}|null} */
function parse(v) {
  const m = /^v?(\d+(?:\.\d+)*)(?:-([0-9A-Za-z.-]+))?$/.exec(String(v || '').trim());
  return m ? { nums: m[1].split('.').map(Number), pre: m[2] || '' } : null;
}

/**
 * Where version `a` stands relative to `b`. Anything that is not a version ('mock-0.1.0', '', undefined) is 'unknown'.
 * @param {any} a @param {any} b @returns {'older'|'same'|'newer'|'unknown'}
 */
export function compareVersions(a, b) {
  const x = parse(a);
  const y = parse(b);
  if (!x || !y) return 'unknown';
  for (let i = 0; i < Math.max(x.nums.length, y.nums.length); i++) {
    const d = (x.nums[i] || 0) - (y.nums[i] || 0);
    if (d) return d > 0 ? 'newer' : 'older';
  }
  if (x.pre === y.pre) return 'same';
  if (!x.pre) return 'newer';
  if (!y.pre) return 'older';
  return x.pre.localeCompare(y.pre, 'en', { numeric: true }) > 0 ? 'newer' : 'older';
}

/** @param {any} v */
const shown = (v) => String(v).replace(/^v/, '');

/**
 * What the banner says. null when the versions match or cannot be compared.
 * @param {any} coreVersion hello's version @param {any} appVersion the app's own
 * @returns {{kind:'older'|'newer', text:string}|null}
 */
export function bannerModel(coreVersion, appVersion) {
  const c = compareVersions(coreVersion, appVersion);
  if (c === 'older') {
    return { kind: 'older', text: `The background service is from version ${shown(coreVersion)}. Restart it to finish the update. Your agents will stop and can be resumed.` };
  }
  if (c === 'newer') {
    return { kind: 'newer', text: `The background service (version ${shown(coreVersion)}) is newer than this app (version ${shown(appVersion)}). Update the app so they match.` };
  }
  return null;
}

// ---- the update notice (state lives in the main process; this is its mirror) ----

/** @type {any} */
let info = null;
let started = false;

/** @returns {any} the latest update status, or null before it loaded */
export function updateInfo() { return info; }

/** @param {any} bridge window.cc @param {() => void} onChange */
export function initUpdates(bridge, onChange) {
  if (started || !bridge || typeof bridge.getUpdate !== 'function') return;
  started = true;
  const set = (/** @type {any} */ s) => { if (s) { info = s; onChange(); } };
  Promise.resolve(bridge.getUpdate()).then(set).catch(() => {});
  if (typeof bridge.onUpdate === 'function') bridge.onUpdate(set);
}

// ---- the banner ----

/**
 * @param {import('../context.js').ViewContext} ctx @param {HTMLElement} host the banner floats in it (app.js passes document.body)
 * @returns {{update: () => void}}
 */
export function createUpdateBanner(ctx, host) {
  /** @type {string} */
  let appVersion = '';
  let restarting = false;
  let dismissed = '';
  const bridge = /** @type {any} */ (ctx.bridge);
  if (bridge && typeof bridge.getVersion === 'function') {
    Promise.resolve(bridge.getVersion()).then((v) => { appVersion = String(v || ''); ctx.render(); }).catch(() => {});
  }

  async function restart() {
    if (restarting) return;
    restarting = true; update();
    try {
      await bridge.restartCore();
    } catch (e) {
      ctx.toast(`Could not restart the background service: ${/** @type {any} */ (e).message}`, 'error');
    }
    restarting = false; update();
  }

  function update() {
    const m = bannerModel(ctx.state().version, appVersion);
    let el = /** @type {HTMLElement|null} */ (host.querySelector('.update-banner'));
    if (!m || (m.kind === 'newer' && dismissed === String(ctx.state().version))) { if (el) el.remove(); return; }
    if (!el) { el = h('div', { class: 'update-banner' }); host.append(el); }
    el.className = `update-banner ${m.kind}`;
    el.setAttribute('role', m.kind === 'older' ? 'alert' : 'status');
    el.dataset.testid = 'update-banner';
    mount(el,
      h('span', { class: 'ub-text' }, m.text),
      m.kind === 'older'
        ? h('button', { class: 'btn small primary', type: 'button', dataset: { act: 'restart-core' }, disabled: restarting || !bridge || typeof bridge.restartCore !== 'function', onclick: restart }, restarting ? 'Restarting…' : 'Restart now')
        : h('button', { class: 'btn small ghost', type: 'button', dataset: { act: 'dismiss-update-banner' }, onclick: () => { dismissed = String(ctx.state().version); update(); } }, 'Dismiss'));
  }

  return { update };
}
