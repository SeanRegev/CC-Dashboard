// @ts-check
'use strict';
/**
 * tools.check: which tools are on this computer, and is the user signed in to them? Looks for the program on PATH and
 * asks it (`claude auth status`, `codex login status`). Never starts a session and never installs anything.
 */
const { spawnSync } = require('child_process');
const { which, splitCommand, baseCommand } = require('./command');
const { codexCommand } = require('./codex');
const { runCommand, hasLoginKeys, gatewayInUse } = require('./login');

/** @param {string[]} base @param {NodeJS.ProcessEnv} env */
const found = (base, env) => Boolean(base[0] && which(base[0], { env }));

/** @param {NodeJS.ProcessEnv} env @returns {Promise<boolean|null>} null: no clear answer */
async function claudeSignedIn(env) {
  if (hasLoginKeys(env) || gatewayInUse(env)) return true;
  const r = await runCommand(baseCommand(env), ['auth', 'status'], { env });
  try {
    const v = JSON.parse(r ? r.out : '');
    return typeof v.loggedIn === 'boolean' ? v.loggedIn : null;
  } catch { return null; }
}

/** @param {NodeJS.ProcessEnv} env @returns {Promise<boolean|null>} */
async function codexSignedIn(env) {
  const r = await runCommand(codexCommand(env), ['login', 'status'], { env });
  return r && (r.code === 0 || r.code === 1) ? r.code === 0 : null;
}

/**
 * @param {NodeJS.ProcessEnv} env  with `again`, its PATH gets the folders that installers added since the core started
 * @param {{again?: boolean, commands?: string[]}} [params]
 */
async function checkTools(env, params = {}) {
  if (params.again) refreshPath(env);
  const commands = Array.isArray(params.commands) ? params.commands.filter((c) => typeof c === 'string').slice(0, 50) : [];
  const claude = found(baseCommand(env), env);
  const codex = found(codexCommand(env), env);
  const [a, b] = await Promise.all([claude ? claudeSignedIn(env) : null, codex ? codexSignedIn(env) : null]);
  return {
    claude: { installed: claude, signedIn: a },
    codex: { installed: codex, signedIn: b },
    commands: Object.fromEntries(commands.map((c) => [c, found(splitCommand(c), env)])),
  };
}

// ---------- PATH ----------
// A program keeps the PATH it was started with. Windows keeps the current one in the registry.

/** The value in `reg query <key> /v Path` output. @param {string} text */
function parseRegPath(text) {
  const m = /^\s*Path\s+REG_(?:EXPAND_)?SZ\s+(.*?)\s*$/im.exec(text);
  return m ? m[1] : '';
}

/** %NAME% in a registry value, any letter case; unknown names stay. @param {string} s @param {NodeJS.ProcessEnv} env */
function expandVars(s, env) {
  return s.replace(/%([^%;]+)%/g, (all, name) => {
    const k = Object.keys(env).find((x) => x.toLowerCase() === name.toLowerCase());
    return (k && env[k]) || all;
  });
}

/** Add the folders of a Windows PATH value that env does not have yet, at the end. @param {NodeJS.ProcessEnv} env @param {string} value */
function addToPath(env, value) {
  const key = Object.keys(env).find((k) => k.toLowerCase() === 'path') || 'PATH';
  const norm = (/** @type {string} */ d) => d.replace(/[\\/]+$/, '').toLowerCase();
  const dirs = (env[key] || '').split(';').filter(Boolean);
  const have = new Set(dirs.map(norm));
  for (const d of value.split(';')) if (d && !have.has(norm(d))) { have.add(norm(d)); dirs.push(d); }
  env[key] = dirs.join(';');
}

/** @param {NodeJS.ProcessEnv} env */
function refreshPath(env) {
  if (process.platform !== 'win32' || env.CC_NO_SYSTEM_PATH) return;
  for (const key of ['HKCU\\Environment', 'HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment']) {
    const r = spawnSync('reg.exe', ['query', key, '/v', 'Path'], { encoding: 'utf8', env, windowsHide: true, timeout: 5000 });
    if (r.status === 0) addToPath(env, expandVars(parseRegPath(r.stdout), env));
  }
}

module.exports = { checkTools, parseRegPath, expandVars, addToPath };
