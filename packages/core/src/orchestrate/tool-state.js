// @ts-check
'use strict';
/**
 * Can Claude and Codex be started now? From the marks in the app's Tools page (ui-settings.json `tools`) and, when
 * Codex is marked, tools.check (installed, signed in), kept for a few minutes. Without a Codex mark nothing is
 * checked and everything goes to Claude.
 */
const { checkTools } = require('../tools');

const FRESH_MS = 5 * 60_000;
const RETRY_MS = 20_000; // after a "no": the user may be installing or signing in
/** @type {import('./choose').ToolState} */
const ONLY_CLAUDE = Object.freeze({ claude: { ok: true, why: '' }, codex: { ok: false, why: '' } });

class ToolStates {
  /** @param {any} core @param {{check?: (env: any) => Promise<any>}} [opts] */
  constructor(core, opts = {}) {
    this.core = core;
    this.check = opts.check || checkTools;
    /** @type {{at: number, result: any}|null} */ this.last = null;
    /** @type {Promise<void>|null} */ this.pending = null;
  }

  marks() {
    const t = this.core.uiSettings().tools;
    return t && typeof t === 'object' ? t : null;
  }

  /** What is known now; null while the first check runs. Starts a new check when the last one is old. @returns {import('./choose').ToolState|null} */
  get() {
    const marks = this.marks();
    if (!marks || marks.codex !== true) return ONLY_CLAUDE;
    const r = this.last && this.last.result;
    const ready = (/** @type {any} */ t) => Boolean(t && t.installed && t.signedIn !== false);
    const age = this.last ? Date.now() - this.last.at : Infinity;
    if (age > (r && ready(r.codex) && ready(r.claude) ? FRESH_MS : RETRY_MS)) this.refresh();
    if (!r) return null;
    const one = (/** @type {any} */ t, /** @type {boolean} */ marked) => ({ ok: marked && ready(t), why: !marked ? '' : !t.installed ? 'not installed' : t.signedIn === false ? 'not signed in' : '' });
    return { claude: one(r.claude, marks.claude !== false), codex: one(r.codex, true) };
  }

  /** @returns {Promise<import('./choose').ToolState>} */
  async ready() {
    const now = this.get();
    if (now) return now;
    await this.pending;
    return this.get() || ONLY_CLAUDE;
  }

  refresh() {
    if (this.pending) return;
    this.pending = Promise.resolve(this.check(this.core.env))
      .catch(() => ({ claude: { installed: true, signedIn: null }, codex: { installed: false, signedIn: null } }))
      .then((result) => {
        this.last = { at: Date.now(), result };
        this.pending = null;
        if (this.core.tasks) this.core.tasks.scheduleSoon();
      });
  }
}

module.exports = { ToolStates, ONLY_CLAUDE };
