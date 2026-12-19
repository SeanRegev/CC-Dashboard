// @ts-check
'use strict';
/**
 * The Codex adapter: how to start OpenAI's `codex` for an agent with provider 'codex'. Pure functions: no I/O.
 *
 * Checked against codex-cli 0.179:
 * - Its hooks have the names and payload fields of Claude's, so status.js and activity.js take them as they are.
 * - The hooks go on the command line (`-c hooks.<Event>=...`), so the user's ~/.codex is never edited. Codex runs
 *   them only after the user has trusted them once (it asks at startup, or /hooks). Trust belongs to the exact command text: keep it
 *   stable. We never pass --dangerously-bypass-hook-trust, which would also run other hooks the user has not trusted.
 * - `--no-daemon`: the shared background server would run hooks with its own environment, without CC_AGENT_ID.
 * - Codex makes its own session id; core.js takes it from the SessionStart hook and resumes with it.
 */
const { HOOK_EVENTS } = require('../../shared/protocol');
const { splitCommand } = require('./command');

/** Codex has no Notification event. */
const CODEX_EVENTS = Object.freeze(HOOK_EVENTS.filter((e) => e !== 'Notification'));

/** Our permission modes as Codex's sandbox and approval policy. @type {Record<string, string[]>} */
const MODES = {
  '': ['--sandbox', 'read-only', '--ask-for-approval', 'on-request'], // Ask: anything that changes something asks first
  acceptEdits: ['--sandbox', 'workspace-write', '--ask-for-approval', 'on-request'],
  plan: ['--sandbox', 'read-only', '--ask-for-approval', 'never'], // nothing can be changed, so nothing to ask
};

/**
 * The hook command. On Windows Codex runs it in PowerShell, where a quoted path alone is text, not a command;
 * this form works in PowerShell and in cmd.exe.
 * @param {string} launcher @param {string} event @param {NodeJS.Platform} [platform]
 */
function hookCommand(launcher, event, platform = process.platform) {
  if (platform === 'win32') return `cmd.exe /d /c "${launcher.replace(/\\/g, '/')}" ${event}`;
  return `'${launcher.replace(/'/g, `'\\''`)}' ${event}`;
}

/** @param {string} launcher @param {NodeJS.Platform} [platform] @returns {string[]} */
function hookArgs(launcher, platform = process.platform) {
  /** @param {string} event @param {string} sendAs @param {number} timeout  a JSON string is also a TOML string */
  const one = (event, sendAs, timeout) => ['-c',
    `hooks.${event}=[{hooks=[{type="command",command=${JSON.stringify(hookCommand(launcher, sendAs, platform))},timeout=${timeout}}]}]`];
  return [
    ...CODEX_EVENTS.flatMap((e) => one(e, e, e === 'SessionEnd' ? 3 : 10)),
    ...one('Interrupt', 'Stop', 3), // Esc ends the turn: the agent is waiting again
  ];
}

/**
 * @param {{sessionId?: string, model?: string, effort?: string, mode?: string}} agent
 * @param {{resume: boolean, launcher: string, prompt?: string, followUp?: string, extra?: string[], platform?: NodeJS.Platform}} opts
 *   followUp: with resume, the next message of that conversation. extra: more options (delegate.js)
 * @returns {string[]}
 */
function codexArgs(agent, opts) {
  const args = opts.resume ? ['resume'] : [];
  args.push('--no-daemon', '--no-alt-screen', ...hookArgs(opts.launcher, opts.platform), ...(opts.extra || []));
  if (agent.model) args.push('--model', agent.model);
  if (agent.effort) args.push('-c', `model_reasoning_effort=${JSON.stringify(agent.effort)}`);
  args.push(...(MODES[agent.mode || ''] || MODES['']));
  // Without a known session id `codex resume` shows its own list: never guess which conversation it was.
  if (opts.resume) { if (agent.sessionId) args.push(agent.sessionId, ...(opts.followUp ? ['--', opts.followUp] : [])); } else if (opts.prompt) args.push('--', opts.prompt);
  return args;
}

/** The base command: CC_CODEX (split) or `codex`. */
function codexCommand(env = process.env) {
  const v = (env.CC_CODEX || '').trim();
  return v ? splitCommand(v) : ['codex'];
}

module.exports = { CODEX_EVENTS, MODES, hookCommand, hookArgs, codexArgs, codexCommand };
