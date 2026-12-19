// @ts-check
'use strict';
/**
 * Does this machine have a claude.ai login? Agents use it instead of ANTHROPIC_API_KEY / ANTHROPIC_AUTH_TOKEN
 * when the app setting "Use my Claude subscription" is on (see core.js agentEnv). The answer comes from
 * `claude auth status`, run once in the background; it is never awaited by a launch.
 */
const childProcess = require('child_process');
const { EventEmitter } = require('events');
const { spawnSpec } = require('./command');

/** The env keys a claude.ai login replaces. */
const LOGIN_KEYS = Object.freeze(['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN']);
/** Env that points Claude at another provider; with one of them set the login keys are left alone. */
const GATEWAY_VARS = Object.freeze(['ANTHROPIC_BASE_URL', 'CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CODE_USE_VERTEX']);
const TIMEOUT_MS = 15_000;

/** @param {NodeJS.ProcessEnv} env @param {readonly string[]} names */
const anySet = (env, names) => names.some((k) => typeof env[k] === 'string' && env[k] !== '');

/** @param {NodeJS.ProcessEnv} env */
const hasLoginKeys = (env) => anySet(env, LOGIN_KEYS);

/** @param {NodeJS.ProcessEnv} env */
const gatewayInUse = (env) => anySet(env, GATEWAY_VARS);

/** A copy of env without the login keys (the check must not use them). @param {NodeJS.ProcessEnv} env */
function withoutLoginKeys(env) {
  /** @type {NodeJS.ProcessEnv} */
  const out = { ...env };
  for (const k of LOGIN_KEYS) delete out[k];
  return out;
}

/**
 * The JSON from `claude auth status`: a login counts only when loggedIn is true and the method is claude.ai.
 * @param {string} text @returns {boolean}
 */
function parseAuthStatus(text) {
  try {
    const v = JSON.parse(text);
    return Boolean(v && typeof v === 'object' && v.loggedIn === true && v.authMethod === 'claude.ai');
  } catch {
    return false;
  }
}

/**
 * Asks `claude auth status` once and remembers the answer. `loggedIn` is null until a check has ended.
 * Any error (no claude, a non-zero exit, a timeout, bad JSON) means no login.
 */
class LoginCheck {
  /**
   * @param {{
   *   env: NodeJS.ProcessEnv,
   *   command: () => string[],
   *   spawn?: typeof childProcess.spawn,
   *   timeoutMs?: number,
   * }} opts  command() gives the claude command (CC_CLAUDE or ['claude']); spawn and timeoutMs are for tests.
   */
  constructor(opts) {
    this.env = opts.env;
    this.command = opts.command;
    this.spawn = opts.spawn || childProcess.spawn;
    this.timeoutMs = opts.timeoutMs ?? TIMEOUT_MS;
    /** @type {boolean|null} true: a claude.ai login exists; false: none (or the check failed); null: not known yet */
    this.loggedIn = null;
    /** @type {Promise<void>|null} the check running now */
    this.running = null;
  }

  /**
   * Start a check unless one runs or a login is already known. Returns at once.
   * A "no login" answer is looked at again on the next call.
   */
  refresh() {
    if (this.running || this.loggedIn === true) return;
    this.running = authStatus(this).then((ok) => {
      this.loggedIn = ok;
    }).finally(() => {
      this.running = null;
    });
  }

  /** Resolves when no check is running (at once if none is). */
  settled() {
    return this.running || Promise.resolve();
  }
}

/**
 * Run `claude auth status` with the login keys removed. Resolves true only for a claude.ai login.
 * @param {LoginCheck} check @returns {Promise<boolean>}
 */
async function authStatus(check) {
  const r = await runCommand(check.command(), ['auth', 'status'], { env: withoutLoginKeys(check.env), spawn: check.spawn, timeoutMs: check.timeoutMs });
  return Boolean(r && r.code === 0 && parseAuthStatus(r.out));
}

/**
 * Run a short command in the background. Null when it could not start or did not end in time.
 * @param {string[]} base @param {string[]} args @param {{env: NodeJS.ProcessEnv, spawn?: typeof childProcess.spawn, timeoutMs?: number}} o
 * @returns {Promise<{code: number|null, out: string}|null>}
 */
function runCommand(base, args, o) {
  return new Promise((resolve) => {
    const env = o.env;
    /** @type {ReturnType<typeof spawnSpec>} */
    let spec;
    try {
      spec = spawnSpec(base, args, { env });
    } catch {
      resolve(null);
      return;
    }
    // spec.display is the exact argv for a plain executable or a node-run npm shim. Only the cmd.exe fallback
    // (display starts with /d /s /c) needs spec.args as one command line, passed verbatim.
    const cmdShell = spec.display[1] === '/d' && spec.display[2] === '/s';
    const argv = cmdShell ? [String(spec.args)] : spec.display.slice(1);
    const opts = { env, windowsHide: true, stdio: /** @type {const} */ (['ignore', 'pipe', 'ignore']), windowsVerbatimArguments: cmdShell };
    let out = '';
    /** @type {NodeJS.Timeout|null} */
    let timer = null;
    let done = false;
    /** @param {{code: number|null, out: string}|null} r */
    const finish = (r) => {
      if (done) return;
      done = true;
      if (timer) clearTimeout(timer);
      resolve(r);
    };
    /** @type {EventEmitter & {stdout?: EventEmitter|null, kill?: () => boolean}} */
    let child;
    try {
      child = /** @type {any} */ ((o.spawn || childProcess.spawn)(spec.file, argv, /** @type {any} */ (opts)));
    } catch {
      finish(null);
      return;
    }
    timer = setTimeout(() => {
      try { child.kill?.(); } catch { /* already gone */ }
      finish(null);
    }, o.timeoutMs ?? TIMEOUT_MS);
    timer.unref?.();
    child.stdout?.on('data', (/** @type {Buffer|string} */ d) => { out += String(d); });
    child.on('error', () => finish(null));
    child.on('close', (/** @type {number|null} */ code) => finish({ code, out }));
  });
}

module.exports = { LoginCheck, runCommand, parseAuthStatus, hasLoginKeys, gatewayInUse, withoutLoginKeys, LOGIN_KEYS, GATEWAY_VARS };
