// @ts-check
'use strict';
/**
 * What Codex shows on its screen (codex-cli 0.179; fixtures in tests/fixtures/codex/). Pure: text in, object out.
 *
 * parseCodexPrompt is safety-critical, like prompt.js: the app's Allow presses a key for what it returns. So what is
 * asked comes from the PermissionRequest hook, and the screen must show exactly that; anything else returns null,
 * and the app sends the user to the terminal.
 */
const crypto = require('crypto');
const path = require('path');

/** The files a patch touches. @param {string} patch @returns {string[]} */
function patchFiles(patch) {
  return [...String(patch).matchAll(/^\*\*\* (?:Add|Update|Delete) File: (.+?)\s*$/gm)].map((m) => m[1]);
}

/**
 * A Codex hook payload in the shape of Claude's: `apply_patch` becomes an Edit of its first file (with all of them
 * in `files`), so status, the activity log and the list of changed files read it.
 * @param {any} payload
 */
function normalizePayload(payload) {
  if (!payload || payload.tool_name !== 'apply_patch') return payload;
  const patch = payload.tool_input && payload.tool_input.command;
  const files = typeof patch === 'string' ? patchFiles(patch) : [];
  if (!files.length) return payload;
  const abs = files.map((f) => (payload.cwd ? path.resolve(payload.cwd, f) : f));
  return { ...payload, tool_name: 'Edit', tool_input: { file_path: abs[0], files: abs } };
}

/** Codex waits at its empty input line (it sends no hook until the first prompt). @param {string} screen */
function codexReady(screen) {
  return /^\s*› Ask Codex to do anything\s*$/m.test(screen) && !/^\s*loading\s*$/m.test(screen) && !/esc to interrupt/i.test(screen);
}

/** @param {string} label @returns {import('./prompt').OptionKind} */
function kindOf(label) {
  if (/^Yes, proceed(?: \(y\))?$/i.test(label)) return 'allow';
  if (/^Yes, and don['’]t ask again\b/i.test(label)) return 'allow_always';
  return /^No\b/i.test(label) ? 'deny' : 'allow_other';
}

const squash = (/** @type {string} */ s) => s.replace(/\s+/g, '');

/**
 * The approval prompt at the bottom of the screen.
 * @param {string} screen
 * @param {{salt?: string, hook?: {tool: string, input: any}}} opts  hook: the last PermissionRequest (normalized)
 * @returns {import('./prompt').PermissionPrompt|null}
 */
function parseCodexPrompt(screen, opts) {
  const hook = opts.hook;
  if (!screen || !hook || !hook.input || typeof hook.input !== 'object') return null;
  const lines = screen.split(/\r?\n/).map((l) => l.trim());
  while (lines.length && !lines[lines.length - 1]) lines.pop();
  if (/^enter to submit \| esc to cancel$/i.test(lines[lines.length - 1] || '')) return parseMcpPrompt(lines, hook, opts.salt || '');
  if (!/^Press enter to confirm or esc to cancel$/i.test(lines.pop() || '')) return null;
  while (lines.length && !lines[lines.length - 1]) lines.pop();

  // The options: the last block without a blank line. A long label wraps onto the next line.
  const top = lines.lastIndexOf('') + 1;
  /** @type {{key: string, label: string}[]} */
  const found = [];
  for (const s of lines.slice(top)) {
    const m = /^(?:› )?(\d)\. (\S.*)$/.exec(s);
    if (m) found.push({ key: m[1], label: m[2] });
    else if (found.length) found[found.length - 1].label += ` ${s}`;
    else return null;
  }
  if (found.some((o, i) => o.key !== String(i + 1))) return null;
  const options = found.map((o) => ({ ...o, kind: kindOf(o.label) }));
  const count = (/** @type {string} */ k) => options.filter((o) => o.kind === k).length;
  if (count('allow') !== 1 || count('allow_always') > 1 || count('deny') !== 1) return null;

  let q = top - 1;
  while (q >= 0 && !/^Would you like to .*\?$/i.test(lines[q])) q--;
  if (q < 0) return null;
  const question = lines[q];
  const body = lines.slice(q + 1, top);
  let detail = '';
  if (/^Would you like to run the following command\?$/i.test(question)) {
    const at = body.findIndex((s) => s.startsWith('$ '));
    if (hook.tool !== 'Bash' || typeof hook.input.command !== 'string' || at < 0) return null;
    if (squash(body.slice(at).join('').slice(2)) !== squash(hook.input.command)) return null;
    detail = hook.input.command;
  } else if (/^Would you like to make the following edits\?$/i.test(question)) {
    const files = Array.isArray(hook.input.files) ? hook.input.files : [];
    const shown = squash(body.join(''));
    if (hook.tool !== 'Edit' || !files.length || !files.every((/** @type {string} */ f) => shown.includes(squash(path.basename(f))))) return null;
    detail = files.join(', ');
  } else return null;

  const hash = crypto.createHash('sha256').update(JSON.stringify([opts.salt || '', hook.tool, detail, question, options])).digest('hex');
  return { id: `p-${hash.slice(0, 24)}`, tool: hook.tool, detail: detail.slice(0, 2000), question, options };
}

/**
 * "Allow the <server> MCP server to run tool "<tool>"?", with some of the arguments (short ones) and the choices.
 * @param {string[]} lines trimmed, ending with the footer @param {{tool: string, input: any}} hook @param {string} salt
 * @returns {import('./prompt').PermissionPrompt|null}
 */
function parseMcpPrompt(lines, hook, salt) {
  let q = lines.length - 1;
  while (q >= 0 && !/^Allow the .+ MCP server to run tool ".+"\?$/.test(lines[q])) q--;
  const m = q < 0 ? null : /^Allow the (.+) MCP server to run tool "(.+)"\?$/.exec(lines[q]);
  if (!m || hook.tool !== `mcp__${m[1]}__${m[2]}`) return null;
  /** @type {import('./prompt').PromptOption[]} */
  const options = [];
  for (const s of lines.slice(q + 1, -1).filter(Boolean)) {
    const o = /^(?:› )?(\d)\. (\S.*?)(?:\s{2,}.*)?$/.exec(s);
    if (o) {
      const kind = o[2] === 'Allow' ? 'allow' : o[2] === 'Cancel' ? 'deny' : 'allow_other';
      options.push({ key: o[1], label: o[2], kind });
      continue;
    }
    if (options.length) return null; // text between or under the choices
    // An argument on screen must be the one the hook named, or this is another request.
    const a = /^([\w-]+): (.*)$/.exec(s);
    if (a && Object.hasOwn(hook.input, a[1])) {
      const v = hook.input[a[1]];
      if (!squash(typeof v === 'string' ? v : JSON.stringify(v)).startsWith(squash(a[2].replace(/(?:…|\.\.\.)$/, '')))) return null;
    }
  }
  if (options.some((o, i) => o.key !== String(i + 1))) return null;
  if (options.filter((o) => o.kind === 'allow').length !== 1 || options.filter((o) => o.kind === 'deny').length !== 1) return null;
  const detail = JSON.stringify(hook.input);
  const hash = crypto.createHash('sha256').update(JSON.stringify([salt, hook.tool, detail, options])).digest('hex');
  return { id: `p-${hash.slice(0, 24)}`, tool: hook.tool, detail: detail.slice(0, 2000), question: lines[q], options };
}

module.exports = { parseCodexPrompt, codexReady, normalizePayload, patchFiles };
