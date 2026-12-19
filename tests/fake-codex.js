#!/usr/bin/env node
// Stand-in for `codex` in tests (CC_CODEX). It takes the arguments the real codex-cli 0.179 takes, logs them to
// <CC_HOME>/codex-args.log, and runs the hooks given with `-c hooks.<Event>=...` with payloads like the real ones.
//   - "nohooks" in CC_FAKE_CODEX: the hooks are not trusted, so none run (like a first start)
//   - a prompt containing "permission": PermissionRequest, then waits; "y" or "1" allows it, Esc declines
//   - "/exit" ends the session
'use strict';
const { execSync } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const args = process.argv.slice(2);
// `codex login status` (core/tools.js): exit 0 when signed in, else 1.
if (args[0] === 'login') { const ok = process.env.CC_FAKE_CODEX === 'loggedin'; console.error(ok ? 'Logged in using ChatGPT' : 'Not logged in'); process.exit(ok ? 0 : 1); }
fs.appendFileSync(path.join(process.env.CC_HOME, 'codex-args.log'), JSON.stringify(args) + '\n');
/** @type {Record<string, string>} */
const hooks = {};
args.forEach((a, i) => {
  const m = args[i - 1] === '-c' && /^hooks\.(\w+)=.*?command=("(?:[^"\\]|\\.)*")/.exec(a);
  if (m) hooks[m[1]] = JSON.parse(m[2]);
});
const last = args[args.length - 1];
const named = args.includes('--') ? args[args.lastIndexOf('--') - 1] : last; // `resume <id>` or `resume <id> -- <next message>`
const sid = args[0] === 'resume' && /^[0-9a-f-]{36}$/.test(named) ? named : crypto.randomUUID();
const prompt = args.includes('--') ? last : '';
// The session file, with the records the core reads (codex-usage.js): 25% context, 5h 42%, week 17%.
const rollout = path.join(process.env.CC_HOME, `rollout-${sid}.jsonl`);
const now = Date.now();
fs.writeFileSync(rollout, [
  { type: 'turn_context', payload: { model: 'gpt-6.3-astra' } },
  { type: 'event_msg', payload: { type: 'token_count', info: { total_token_usage: { total_tokens: 91000 }, last_token_usage: { input_tokens: 64600 }, model_context_window: 258400 }, rate_limits: { primary: { used_percent: 42, window_minutes: 300, resets_at: Math.round(now / 1000) + 7200 }, secondary: { used_percent: 17, window_minutes: 10080, resets_at: Math.round(now / 1000) + 300000 } } } },
].map((r) => JSON.stringify({ timestamp: new Date(now).toISOString(), ...r })).join('\n') + '\n');
function fire(event, extra = {}) {
  if (!hooks[event] || process.env.CC_FAKE_CODEX === 'nohooks') return;
  const input = JSON.stringify({ session_id: sid, transcript_path: rollout, cwd: process.cwd(), hook_event_name: event, model: 'gpt-6.3-astra', permission_mode: 'default', ...extra });
  // The real one uses PowerShell on Windows: a quoted path alone would not run there.
  execSync(hooks[event], { input, stdio: ['pipe', 'ignore', 'ignore'], shell: process.platform === 'win32' ? 'powershell.exe' : '/bin/sh' });
}
const stop = (text) => fire('Stop', { stop_hook_active: false, last_assistant_message: text });
console.log(`FAKE CODEX READY ${sid}`);
const READY = '\x1b[2J\x1b[H\n› Ask Codex to do anything\n  ? for shortcuts\n'; // no hook before the first prompt
if (process.env.CC_FAKE_CODEX === 'nohooks') console.log('Hooks need review\n› 1. Review hooks\n  2. Trust all and continue');
else if (!prompt) console.log(READY);
else {
  fire('SessionStart', { source: args[0] === 'resume' ? 'resume' : 'startup' });
  fire('UserPromptSubmit', { prompt });
  const tool = { tool_name: 'Bash', tool_input: { command: 'npm test' } };
  fire('PreToolUse', tool);
  if (prompt.includes('permission')) {
    fire('PermissionRequest', tool);
    console.log("  Would you like to run the following command?\n\n  Environment: local\n\n  $ npm test\n\n› 1. Yes, proceed (y)\n  2. Yes, and don't ask again for commands that start with `npm test` (p)\n  3. No, and tell Codex what to do differently (esc)\n\n  Press enter to confirm or esc to cancel");
  } else { fire('PostToolUse', tool); stop('All done.'); }
}
if (process.stdin.isTTY) process.stdin.setRawMode(true); // the real one reads single keys, without Enter
process.stdin.setEncoding('utf8');
process.stdin.on('data', (d) => {
  if (/^[y1]$/.test(String(d)) && prompt.includes('permission')) { console.log('\x1b[2J\x1b[Hran npm test'); fire('PostToolUse', { tool_name: 'Bash', tool_input: { command: 'npm test' } }); stop('Tests pass.'); }
  if (String(d) === '\x1b' && prompt.includes('permission')) { console.log(`${READY}canceled`); fire('Interrupt'); }
  if (String(d) === 'T') console.log(READY); // the user chose at the hooks question
  if (String(d).includes('/exit')) { fire('SessionEnd', { reason: 'other' }); process.exit(0); }
});
