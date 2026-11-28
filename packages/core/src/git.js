// @ts-check
'use strict';
/**
 * Thin git runner (track A, M5). git.exe / git from PATH, never a shell, never blocks the event loop (the async one),
 * and never prompts. A non-zero exit is a result, not an exception: callers look at `code`.
 */
const { execFile, spawnSync } = require('child_process');

/** @typedef {{code: number, stdout: string, stderr: string, timedOut: boolean, truncated: boolean}} GitResult */

const BASE_ARGS = ['-c', 'core.longpaths=true', '-c', 'core.quotepath=off'];
const DEFAULT_TIMEOUT = 5000;
const MAX_BUFFER = 32 * 1024 * 1024;

function gitEnv() {
  return { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0', GCM_INTERACTIVE: 'never' };
}

/**
 * @param {string[]} args @param {{cwd: string, timeout?: number}} opts
 * @returns {Promise<GitResult>}
 */
function git(args, opts) {
  return new Promise((resolve) => {
    execFile('git', [...BASE_ARGS, ...args], {
      cwd: opts.cwd, env: gitEnv(), timeout: opts.timeout || DEFAULT_TIMEOUT, maxBuffer: MAX_BUFFER, windowsHide: true, encoding: 'utf8',
    }, (err, stdout, stderr) => {
      /** @type {any} */
      const e = err;
      if (!e) return resolve({ code: 0, stdout, stderr, timedOut: false, truncated: false });
      const truncated = e.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER';
      const timedOut = Boolean(e.killed) && !truncated;
      resolve({ code: typeof e.code === 'number' ? e.code : -1, stdout: stdout || '', stderr: (stderr || '') || String(e.message || ''), timedOut, truncated });
    });
  });
}

/**
 * Synchronous variant for the few calls the core makes while it holds an RPC (create, remove).
 * @param {string[]} args @param {{cwd: string, timeout?: number}} opts
 * @returns {GitResult}
 */
function gitSync(args, opts) {
  const r = spawnSync('git', [...BASE_ARGS, ...args], {
    cwd: opts.cwd, env: gitEnv(), timeout: opts.timeout || 15000, maxBuffer: MAX_BUFFER, windowsHide: true, encoding: 'utf8',
  });
  if (r.error) return { code: -1, stdout: '', stderr: String(r.error.message), timedOut: /** @type {any} */ (r.error).code === 'ETIMEDOUT', truncated: false };
  return { code: r.status === null ? -1 : r.status, stdout: r.stdout || '', stderr: r.stderr || '', timedOut: false, truncated: false };
}

module.exports = { git, gitSync };
