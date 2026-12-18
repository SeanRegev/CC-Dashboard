// @ts-check
'use strict';
/**
 * CodeBurn suggestions (protocol `codeburn.suggestions`, `codeburn.dismiss`).
 *
 * `codeburn optimize --json -p 30days` reads local session files, changes nothing and uses no tokens, but takes
 * about 10 seconds. So: it runs in the background (async spawn, 60 s timeout, output size limit), only one run
 * at a time, and at most once every 24 hours (a failed run counts too); in between the saved result answers.
 * The result and the user's choices live in <CC_HOME>/codeburn.json:
 *   { version, lastRun, suggestions: [...validated], snoozed: [ids "Not now"], dismissed: [ids "Don't show again"] }
 * Not installed, an error, a timeout or bad JSON: an empty list, quietly. Never `npx` (it would download a
 * package), never `--apply` (this file only asks for a report).
 */
const path = require('path');
const { execFile, spawn } = require('child_process');
const { ERRORS } = require('../../shared/protocol');
const { splitCommand, spawnSpec, which, quoteWinArg } = require('./command');
const { writeFileAtomic, readJson } = require('./store');

const FILE_VERSION = 1;
const DAY_MS = 24 * 3600 * 1000;
const TIMEOUT_MS = 60_000;
const MAX_BYTES = 8 * 1024 * 1024;
const MAX_SUGGESTIONS = 30;
const MAX_IDS = 500;
const LIMITS = { id: 100, title: 200, explanation: 600, label: 200, fixText: 4000 };
const ARGS = ['optimize', '--json', '-p', '30days'];

/** @param {string} code @param {string} message */
function rpcError(code, message) {
  const { RpcError } = require('./core');
  return new RpcError(code, message);
}

/** Higher = more important. Unknown words rank lowest. @param {unknown} s @returns {number} */
function rankSeverity(s) {
  return s === 'high' ? 3 : s === 'medium' ? 2 : 1;
}

/** @param {unknown} v @param {number} max @returns {string} */
const text = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
/** @param {unknown} v @returns {number} */
const num = (v) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0);

/**
 * The fix text of a finding, whatever shape the fix has: a string, {text}, {command}, or a list of strings.
 * @param {any} fix @returns {{label: string, text: string}}
 */
function fixOf(fix) {
  if (typeof fix === 'string') return { label: '', text: text(fix, LIMITS.fixText) };
  if (!fix || typeof fix !== 'object') return { label: '', text: '' };
  /** @param {any} v */
  const asText = (v) => (Array.isArray(v) ? v.filter((x) => typeof x === 'string').join('\n') : typeof v === 'string' ? v : '');
  const body = asText(fix.text) || asText(fix.command) || asText(fix.commands) || asText(fix.steps);
  return { label: text(fix.label, LIMITS.label), text: text(body, LIMITS.fixText) };
}

/**
 * Turn what `codeburn optimize --json` printed (already parsed) into the small list the app shows.
 * @param {any} data @returns {import('../../shared/protocol').CodeBurnSuggestion[]}
 */
function parseFindings(data) {
  const list = Array.isArray(data) ? data : data && typeof data === 'object' ? (Array.isArray(data.findings) ? data.findings : data.suggestions) : null;
  if (!Array.isArray(list)) return [];
  /** @type {import('../../shared/protocol').CodeBurnSuggestion[]} */
  const out = [];
  const seen = new Set();
  for (const f of list) {
    if (!f || typeof f !== 'object') continue;
    const id = text(f.id, LIMITS.id);
    const title = text(f.title, LIMITS.title);
    if (!id || !title || seen.has(id)) continue;
    seen.add(id);
    const fix = fixOf(f.fix);
    out.push({
      id, title, explanation: text(f.explanation, LIMITS.explanation),
      severity: f.severity === 'high' || f.severity === 'medium' ? f.severity : 'low',
      savings: { tokens: Math.round(num(f.tokensSaved)), usd: num(f.estimatedSavingsUSD) },
      fixLabel: fix.label, fixText: fix.text,
    });
  }
  return sortSuggestions(out).slice(0, MAX_SUGGESTIONS);
}

/**
 * The saved list (already in the shape parseFindings returns) checked again, in case the file was edited or damaged.
 * @param {any} list @returns {import('../../shared/protocol').CodeBurnSuggestion[]}
 */
function parseSaved(list) {
  if (!Array.isArray(list)) return [];
  const out = [];
  for (const x of list) {
    if (!x || typeof x !== 'object') continue;
    const id = text(x.id, LIMITS.id);
    const title = text(x.title, LIMITS.title);
    if (!id || !title) continue;
    const sv = x.savings && typeof x.savings === 'object' ? x.savings : {};
    out.push({
      id, title, explanation: text(x.explanation, LIMITS.explanation),
      severity: x.severity === 'high' || x.severity === 'medium' ? x.severity : 'low',
      savings: { tokens: Math.round(num(sv.tokens)), usd: num(sv.usd) },
      fixLabel: text(x.fixLabel, LIMITS.label), fixText: text(x.fixText, LIMITS.fixText),
    });
  }
  return sortSuggestions(out).slice(0, MAX_SUGGESTIONS);
}

/** Severity first, then the dollar estimate, then tokens. @template {{severity:string, savings:{tokens:number, usd:number}}} T @param {T[]} list */
function sortSuggestions(list) {
  return [...list].sort((a, b) => rankSeverity(b.severity) - rankSeverity(a.severity) || b.savings.usd - a.savings.usd || b.savings.tokens - a.savings.tokens);
}

/** Kill a process and what it started. @param {import('child_process').ChildProcess} child */
function killTree(child) {
  if (!child.pid || child.exitCode !== null || child.signalCode !== null) return;
  try {
    if (process.platform === 'win32') execFile('taskkill', ['/pid', String(child.pid), '/t', '/f'], { windowsHide: true }, () => {});
    else child.kill('SIGKILL');
  } catch { /* already gone */ }
}

/** @param {any} v @returns {string[]} */
const idList = (v) => (Array.isArray(v) ? v.filter((x) => typeof x === 'string' && x).slice(-MAX_IDS) : []);

class CodeBurn {
  /**
   * @param {{home: string, env?: NodeJS.ProcessEnv, uiSettings?: () => Record<string, any>, now?: () => number, timeoutMs?: number, maxBytes?: number}} o
   */
  constructor(o) {
    this.file = path.join(o.home, 'codeburn.json');
    this.env = o.env || process.env;
    this.uiSettings = o.uiSettings || (() => ({}));
    this.now = o.now || Date.now;
    this.timeoutMs = o.timeoutMs || TIMEOUT_MS;
    this.maxBytes = o.maxBytes || MAX_BYTES;
    /** @type {Promise<void>|null} */
    this.running = null;
  }

  /** @returns {{lastRun: number, suggestions: import('../../shared/protocol').CodeBurnSuggestion[], snoozed: string[], dismissed: string[]}} */
  load() {
    const d = readJson(this.file);
    const ok = d && typeof d === 'object' && !Array.isArray(d);
    return {
      lastRun: ok && typeof d.lastRun === 'number' && Number.isFinite(d.lastRun) ? d.lastRun : 0,
      suggestions: ok ? parseSaved(d.suggestions) : [],
      snoozed: ok ? idList(d.snoozed) : [],
      dismissed: ok ? idList(d.dismissed) : [],
    };
  }

  /** @param {ReturnType<CodeBurn['load']>} s */
  save(s) {
    try { writeFileAtomic(this.file, JSON.stringify({ version: FILE_VERSION, ...s })); } catch { /* the list still works without the file */ }
  }

  /** Is the "show suggestions" setting on (missing = on)? */
  enabled() {
    return this.uiSettings().showCodeburnSuggestions !== false;
  }

  /**
   * The suggestions to show: from the saved result, running codeburn first when the last run is over a day old.
   * Never throws. @returns {Promise<import('../../shared/protocol').CodeBurnSuggestion[]>}
   */
  async suggestions() {
    if (!this.enabled()) return [];
    try {
      let s = this.load();
      if (this.now() - s.lastRun >= DAY_MS || s.lastRun > this.now() + DAY_MS) {
        if (!this.running) this.running = this.refresh().finally(() => { this.running = null; });
        await this.running;
        s = this.load();
      }
      const hidden = new Set([...s.snoozed, ...s.dismissed]);
      return s.suggestions.filter((x) => !hidden.has(x.id));
    } catch {
      return [];
    }
  }

  /** One run of codeburn; stores the result (or, after a failure, keeps the old one). Never rejects. @returns {Promise<void>} */
  async refresh() {
    const base = this.command();
    if (!base) return; // not installed: nothing to remember, a later launch may find it
    const out = await this.run(base);
    const s = this.load(); // after the run: a choice made meanwhile is kept
    s.lastRun = this.now(); // a failure counts too: no retry before tomorrow
    s.snoozed = []; // "Not now" lasts until the next daily run
    if (out !== null) {
      try { s.suggestions = parseFindings(JSON.parse(out)); } catch { /* bad JSON: keep the old result */ }
    }
    this.save(s);
  }

  /** CC_CODEBURN, else `codeburn` on PATH. Never npx. @returns {string[]|null} */
  command() {
    const override = (this.env.CC_CODEBURN || '').trim();
    if (override) return splitCommand(override);
    return which('codeburn', { env: this.env }) ? ['codeburn'] : null;
  }

  /**
   * @param {string[]} base @returns {Promise<string|null>} stdout, or null on any failure
   */
  run(base) {
    return new Promise((resolve) => {
      let spec;
      try { spec = spawnSpec(base, ARGS, { env: this.env }); } catch { return resolve(null); }
      /** @type {import('child_process').ChildProcess} */
      let child;
      try {
        const so = { env: this.env, windowsHide: true, stdio: /** @type {any} */ (['ignore', 'pipe', 'ignore']) };
        child = typeof spec.args === 'string'
          ? spawn(spec.file, [spec.args], { ...so, windowsVerbatimArguments: true, argv0: quoteWinArg(spec.file) })
          : spawn(spec.file, spec.args, so);
      } catch { return resolve(null); }
      /** @type {Buffer[]} */
      const chunks = [];
      let size = 0;
      let done = false;
      /** @param {string|null} v */
      const finish = (v) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        if (v === null) { killTree(child); if (child.stdout) child.stdout.destroy(); } // stop reading and stop the process, once
        resolve(v);
      };
      const timer = setTimeout(() => finish(null), this.timeoutMs);
      if (child.stdout) child.stdout.on('data', (/** @type {Buffer} */ d) => {
        if (done) return;
        size += d.length;
        if (size > this.maxBytes) { finish(null); return; }
        chunks.push(d);
      });
      child.on('error', () => finish(null));
      child.on('close', (code) => finish(code === 0 ? Buffer.concat(chunks).toString('utf8') : null));
    });
  }

  /**
   * "Not now" (forever false) hides it until the next daily run; "Don't show again" for good.
   * @param {{id?: unknown, forever?: unknown}} [p] @returns {Promise<true>}
   */
  async dismiss(p) {
    const id = p && typeof p.id === 'string' ? p.id.trim() : '';
    if (!id) throw rpcError(ERRORS.BAD_REQUEST, 'codeburn.dismiss needs an id');
    const s = this.load();
    const key = p && p.forever === true ? 'dismissed' : 'snoozed';
    if (!s[key].includes(id)) s[key] = [...s[key], id].slice(-MAX_IDS);
    this.save(s);
    return true;
  }
}

module.exports = { CodeBurn, parseFindings, sortSuggestions, rankSeverity };
