#!/usr/bin/env node
// Stand-in for `claude` in tests. Run with CC_CLAUDE="node tests/fake-claude.js".
// It reads --settings like Claude does and fires the hooks registered there, so the core's
// status logic is exercised end to end without spending real Claude usage.
//
// Behaviour:
//   - prints "FAKE CLAUDE READY"
//   - fires SessionStart
//   - if a prompt (last non-flag argument) was given: UserPromptSubmit, PreToolUse(Bash), PostToolUse(Edit)
//       - prompt contains "permission": prints a permission dialog, then PermissionRequest + Notification
//       - otherwise: Stop
//   - every line typed afterwards: prints "GOT: <line>", fires UserPromptSubmit + Stop
//   - a line "/exit" fires SessionEnd and exits
//
// Real permission prompt layouts (tests/fixtures/prompts/<name>.txt): a prompt containing
// "layout:<name>[,<name>…]" (e.g. "layout:bash-4opt,edit") switches stdin to raw keys and, after
// UserPromptSubmit + PreToolUse, fires PermissionRequest and draws the first layout. Every key chunk
// received is appended (JSON, one per line) to <CC_HOME>/keys-<sessionId>.log. While a prompt is shown:
//   - a digit that is one of its options: clears it, prints "CHOSE: <n>", fires PostToolUse + Stop
//   - Escape: clears it, prints "DENIED" (no hook, like real Claude)
//   - "~": the prompt changes to the next layout (PermissionRequest fires again)
//   - "!": the same prompt is asked again (PermissionRequest fires again, same text)
// With "nohook" in the prompt too, a "needs your permission" Notification stands in for
// PermissionRequest (older Claude Code).
// Without a prompt, typed lines (ending in Enter) behave as above.
//
// Subagents (M3): a prompt (or typed line) with "subagents:<n>" fires the hook sequence real Claude
// Code 2.1 fires when it hands work to n subagents (tests/fixtures/hooks/subagent-background.jsonl),
// and writes each one's meta.json next to the transcript (<CC_HOME>/<sessionId>/subagents/):
//   - default (foreground): PreToolUse(Agent) x n, SubagentStart, Bash + Read inside each subagent,
//     SubagentStop, PostToolUse(Agent) with the agentId, Stop
//   - with "bg": PreToolUse(Agent) + PostToolUse(Agent, async_launched) + SubagentStart each, one tool
//     each, Stop (background_tasks lists them), a pause (CC_FAKE_SUBAGENT_MS, default 300 ms), then
//     per subagent: its tools, SubagentStop, and a <task-notification> turn (UserPromptSubmit + Stop)
//   - with "nopre": no PreToolUse / PostToolUse(Agent): titles come only from meta.json, which is
//     written after SubagentStart (like real Claude, where it can lag behind)
// Titles: "Count files here", "Find token call sites", "Plan the retry fix", "Subagent task 4", ...
//
// Status line (M4): when --settings has statusLine.command, it is run through the shell with a
// snapshot on stdin like real Claude 2.1.332 sends (tests/fixtures/statusline/): once at start
// (startup.json: used_percentage null, no rate_limits), and for a prompt or line with
// "statusline:<pct>" (sample.json with used_percentage <pct>, a context of <pct>% of the 1M window,
// and cost / total tokens that grow with every such update in this process). Each run appends
// {pct, stdout, stderr, code, ms} as a JSON line to <CC_HOME>/statusline-<sessionId>.log; a prompted
// run also prints "STATUSLINE: <stdout>". CC_FAKE_STATUSLINE_SHELL: run it with that shell instead.
'use strict';
const crypto = require('crypto');
const { execSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const readline = require('readline');

const args = process.argv.slice(2);
// `claude auth status` (the core's login check, core/login.js): answers with CC_FAKE_AUTH (the JSON to print;
// "error" exits 1 with no output; unset = logged out) and exits. Logs the login keys it got to CC_HOME/auth.log
// (the keys' names only, never their values), so tests can see the check ran without them.
if (args[0] === 'auth') {
  const keys = ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN'].filter((k) => process.env[k]);
  fs.appendFileSync(path.join(process.env.CC_HOME || path.join(require('os').tmpdir(), 'cc-fake'), 'auth.log'),
    JSON.stringify({ args, keys }) + '\n');
  const out = process.env.CC_FAKE_AUTH === undefined ? JSON.stringify({ loggedIn: false }) : process.env.CC_FAKE_AUTH;
  if (out === 'error') process.exit(1);
  process.stdout.write(out, () => process.exit(0));
  return;
}
const flagWithValue = new Set(['--settings', '--session-id', '--resume', '--model', '--effort', '--permission-mode', '--agents']);
const get = (flag) => { const i = args.indexOf(flag); return i >= 0 ? args[i + 1] : undefined; };
let prompt = '';
for (let i = 0; i < args.length; i++) {
  if (flagWithValue.has(args[i])) { i++; continue; }
  if (!args[i].startsWith('-')) prompt = args[i];
}
const settings = get('--settings') ? JSON.parse(fs.readFileSync(get('--settings'), 'utf8')) : { hooks: {} };
const sessionId = get('--session-id') || get('--resume') || 'fake-session';
const home = process.env.CC_HOME || path.join(require('os').tmpdir(), 'cc-fake');
fs.mkdirSync(home, { recursive: true });
const transcript = path.join(home, `transcript-${sessionId}.jsonl`);

function fire(event, payload = {}) {
  const body = JSON.stringify({ ...payload, session_id: sessionId, transcript_path: transcript, cwd: process.cwd(), hook_event_name: event });
  for (const entry of (settings.hooks && settings.hooks[event]) || []) {
    for (const h of entry.hooks || []) {
      try { execSync(h.command, { input: body, stdio: ['pipe', 'ignore', 'ignore'], shell: true, timeout: 10000 }); } catch (e) { /* hooks never break claude */ }
    }
  }
}

// Tasks (M5): a prompt or typed line with the task prompt's instruction ("reply with a line starting DONE:") ends
// its turn with Stop { last_assistant_message: "Worked on it.\n**DONE:** finished attempt <n>" } (n counts such turns
// in this process). Markers in the task text (the prompt, or any earlier typed line: a multi-line send arrives here
// as separate lines): "task:nodone" (the reply has no DONE line), "task:hang" (no Stop: the turn never ends),
// "task:exit" (exits with code 3 instead of answering). A marker applies to the next DONE turn only.
var taskMode = '';
var taskTurns = 0;
/** @returns {object|null} the Stop payload, or null for no Stop */
function taskStop(text) {
  const m = /task:(nodone|hang|exit)/.exec(text);
  if (m) taskMode = m[1];
  if (!/reply with a line starting DONE:/.test(text)) return {};
  const mode = taskMode;
  taskMode = '';
  if (mode === 'exit') { process.stdout.write('TASK EXIT\r\n'); process.exit(3); }
  if (mode === 'hang') return null;
  taskTurns += 1;
  return { last_assistant_message: mode === 'nodone' ? 'Worked on it. Any questions?' : `Worked on it.\n**DONE:** finished attempt ${taskTurns}` };
}

// Review gate (M5 track C): a prompt or typed line with "write:<file>" (not a reviewer's prompt) writes <file> in
// the current folder (the agent's worktree), so the gate sees a change. A launch prompt with the reviewer's
// instruction ("VERDICT: PASS" or "VERDICT: FAIL") ends its turn with Stop { last_assistant_message: "...VERDICT: PASS" }.
// Markers in that prompt (it carries the task text): "review:fail" (VERDICT: FAIL), "review:failonce" (FAIL the
// first time in this CC_HOME, PASS after), "review:noverdict" (no VERDICT line), "review:hang" (no Stop),
// "review:exit" (exits with code 4).
const REVIEW_ASK = /"VERDICT: PASS" or "VERDICT: FAIL"/;
function reviewWrite(text) {
  if (REVIEW_ASK.test(text)) return;
  const re = /write:([\w.-]+)/g;
  let m;
  while ((m = re.exec(text))) fs.writeFileSync(path.join(process.cwd(), m[1]), `fake change: ${m[1]}\n`);
}
/** @returns {object|null|undefined} the Stop payload, null for no Stop, undefined when this is no reviewer prompt */
function reviewStop(text) {
  if (!REVIEW_ASK.test(text)) return undefined;
  const m = /review:(failonce|fail|noverdict|hang|exit)/.exec(text);
  let mode = m ? m[1] : 'pass';
  if (mode === 'failonce') {
    const mark = path.join(home, 'review-failonce');
    if (fs.existsSync(mark)) mode = 'pass'; else { fs.writeFileSync(mark, '1'); mode = 'fail'; }
  }
  if (mode === 'exit') { process.stdout.write('REVIEW EXIT\r\n'); process.exit(4); }
  if (mode === 'hang') return null;
  if (mode === 'noverdict') return { last_assistant_message: 'I looked at it. Hard to say.' };
  return { last_assistant_message: mode === 'fail'
    ? 'The change misses the edge case.\n**VERDICT: FAIL** handle the empty input'
    : 'Looks right to me.\nVERDICT: PASS small and correct' };
}

fs.appendFileSync(transcript, JSON.stringify({ type: 'assistant', timestamp: new Date().toISOString(), message: {
  id: 'm-' + sessionId, model: 'fake-model', usage: { input_tokens: 10, output_tokens: 500, cache_read_input_tokens: 1000, cache_creation_input_tokens: 0 } } }) + '\n');

process.stdout.write('FAKE CLAUDE READY\r\n');
fire('SessionStart', { source: get('--resume') ? 'resume' : 'startup' });
setImmediate(() => runStatusLine(null)); // after the constants below are set
if (prompt && /statusline:\d/.test(prompt)) {
  setImmediate(() => runStatusLine(Number(/statusline:(\d+)/.exec(prompt)[1]), prompt));
} else if (prompt && /subagents:\d/.test(prompt) && !/layout:/.test(prompt)) {
  setImmediate(() => runSubagents(prompt)); // after the constants below are set
} else if (prompt && !/layout:/.test(prompt)) {
  fire('UserPromptSubmit', { prompt });
  fire('PreToolUse', { tool_name: 'Bash', tool_input: { command: 'npm test' } });
  fire('PostToolUse', { tool_name: 'Edit', tool_input: { file_path: path.join(process.cwd(), 'app.js') }, tool_response: {} });
  if (prompt.includes('permission')) {
    process.stdout.write('Do you want to proceed?\r\n > 1. Yes\r\n   2. No\r\n Esc to cancel\r\n');
    setTimeout(() => {
      fire('PermissionRequest', { tool_name: 'Bash', tool_input: { command: 'npm test' } });
      fire('Notification', { message: 'Claude needs your permission to use Bash' });
    }, 200);
  } else {
    reviewWrite(prompt);
    const rv = reviewStop(prompt);
    const stop = rv === undefined ? taskStop(prompt) : rv;
    if (stop) fire('Stop', stop);
  }
}

function onLine(line) {
  const text = line.trim();
  if (text === '/exit') { fire('SessionEnd', { reason: 'exit' }); process.exit(0); }
  process.stdout.write(`GOT: ${text}\r\n`);
  if (/statusline:\d/.test(text)) { runStatusLine(Number(/statusline:(\d+)/.exec(text)[1]), text); return; }
  if (/subagents:\d/.test(text)) { runSubagents(text); return; }
  fire('UserPromptSubmit', { prompt: text });
  reviewWrite(text);
  const stop = taskStop(text);
  if (stop) fire('Stop', stop);
}

const SUB_TITLES = ['Count files here', 'Find token call sites', 'Plan the retry fix'];
const SUB_TYPES = ['general-purpose', 'Explore', 'Plan'];
// M4: the model each fake subagent's meta.json names (index order)
const SUB_MODELS = ['claude-haiku-4-5-20251001', 'claude-sonnet-4-5', 'claude-opus-4-1'];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let subRun = 0;

/** The hooks real Claude fires when it starts subagents (see the header). @param {string} text */
async function runSubagents(text) {
  const n = Math.max(1, Math.min(9, Number(/subagents:(\d+)/.exec(text)[1])));
  const bg = /\bbg\b/.test(text);
  const noPre = /\bnopre\b/.test(text);
  const pause = Number(process.env.CC_FAKE_SUBAGENT_MS || 300);
  const run = ++subRun;
  const subs = [];
  for (let i = 0; i < n; i++) {
    const id = 'a' + crypto.createHash('sha1').update(`${sessionId}:${run}:${i}`).digest('hex').slice(0, 16);
    subs.push({ id, title: SUB_TITLES[i] || `Subagent task ${i + 1}`, type: SUB_TYPES[i % SUB_TYPES.length], toolUseId: `toolu_fake_${run}_${i}` });
  }
  const subDir = path.join(path.dirname(transcript), sessionId, 'subagents');
  const meta = (s, finished) => {
    fs.mkdirSync(subDir, { recursive: true });
    fs.writeFileSync(path.join(subDir, `agent-${s.id}.meta.json`), JSON.stringify({
      agentType: s.type, isBuiltIn: true, description: s.title, toolUseId: s.toolUseId, spawnDepth: 1,
      requestShape: bg ? 'background' : 'foreground', model: SUB_MODELS[subs.indexOf(s) % SUB_MODELS.length], finished,
    }));
  };
  const agentInput = (s) => ({ description: s.title, prompt: `Do this: ${s.title}`, subagent_type: s.type });
  const inSub = (s, event, extra) => {
    // the ls call goes into the subagent's transcript just before its PreToolUse hook (a reply that calls the tool)
    if (event === 'PreToolUse' && extra && extra.tool_name === 'Bash') {
      subAsk(s, [{ type: 'tool_use', id: extra.tool_use_id, name: 'Bash', input: extra.tool_input }]);
    }
    fire(event, { agent_id: s.id, agent_type: s.type, ...extra });
  };
  const ls = (s) => ({ tool_name: 'Bash', tool_input: { command: 'ls', description: 'List files' }, tool_use_id: `toolu_ls_${s.id}` });
  const read = (s) => ({ tool_name: 'Read', tool_input: { file_path: path.join(process.cwd(), 'a.txt') }, tool_use_id: `toolu_read_${s.id}` });
  // M6: each subagent's own transcript (agent-<id>.jsonl), in Claude's real format (tests/fixtures/sessions/agent-*.jsonl)
  const subFile = (s) => path.join(subDir, `agent-${s.id}.jsonl`);
  const subLine = (s, type, message) => {
    fs.mkdirSync(subDir, { recursive: true });
    fs.appendFileSync(subFile(s), JSON.stringify({ isSidechain: true, agentId: s.id, type, uuid: crypto.randomUUID(), timestamp: new Date().toISOString(), sessionId, message }) + '\n');
  };
  let subReplies = 0;
  const subAsk = (s, content) => subLine(s, 'assistant', { role: 'assistant', model: SUB_MODELS[subs.indexOf(s) % SUB_MODELS.length], id: `msg_${s.id}_${++subReplies}`, content,
    usage: { input_tokens: 5, cache_creation_input_tokens: 100, cache_read_input_tokens: 1000 * subReplies, output_tokens: 20 } });
  const subResult = (s, id, text) => subLine(s, 'user', { role: 'user', content: [{ tool_use_id: id, type: 'tool_result', content: text, is_error: false }] });
  const startSub = (s) => {
    if (!noPre) meta(s, false);
    subLine(s, 'user', { role: 'user', content: `Do this: ${s.title}` });
    fire('SubagentStart', { agent_id: s.id, agent_type: s.type });
    if (noPre) meta(s, false);
  };
  const finishSub = (s, stillRunning) => {
    if (!fs.existsSync(subFile(s))) subLine(s, 'user', { role: 'user', content: `Do this: ${s.title}` });
    inSub(s, 'PostToolUse', { ...ls(s), tool_response: { stdout: 'a.txt', stderr: '', interrupted: false }, duration_ms: 40 });
    subResult(s, `toolu_ls_${s.id}`, 'a.txt');
    inSub(s, 'PreToolUse', read(s));
    subAsk(s, [{ type: 'tool_use', id: `toolu_read_${s.id}`, name: 'Read', input: { file_path: path.join(process.cwd(), 'a.txt') } }]);
    inSub(s, 'PostToolUse', { ...read(s), tool_response: { type: 'text', file: { content: 'hello\n' } }, duration_ms: 5 });
    subResult(s, `toolu_read_${s.id}`, 'hello');
    meta(s, true);
    subAsk(s, [{ type: 'text', text: `Done: ${s.title}. Found a.txt.` }]);
    inSub(s, 'SubagentStop', {
      agent_transcript_path: path.join(subDir, `agent-${s.id}.jsonl`), last_assistant_message: `Done: ${s.title}. Found a.txt.`,
      background_tasks: bg ? stillRunning.map(task) : [],
    });
  };
  const task = (s) => ({ id: s.id, type: 'subagent', status: 'running', description: s.title, agent_type: s.type });

  fire('UserPromptSubmit', { prompt: text });
  if (bg) {
    for (const s of subs) {
      if (!noPre) {
        fire('PreToolUse', { tool_name: 'Agent', tool_input: agentInput(s), tool_use_id: s.toolUseId });
        fire('PostToolUse', { tool_name: 'Agent', tool_input: agentInput(s), tool_use_id: s.toolUseId, duration_ms: 15,
          tool_response: { isAsync: true, status: 'async_launched', agentId: s.id, description: s.title } });
      }
      startSub(s);
    }
    for (const s of subs) inSub(s, 'PreToolUse', ls(s));
    fire('Stop', { last_assistant_message: `${n} subagent${n === 1 ? ' is' : 's are'} running in the background.`, background_tasks: subs.map(task) });
    process.stdout.write(`SUBAGENTS RUNNING: ${n}\r\n`);
    await sleep(pause);
    const left = [...subs];
    for (const s of subs) {
      finishSub(s, left);
      left.shift();
      fire('UserPromptSubmit', { prompt: `<task-notification>\n<task-id>${s.id}</task-id>\n<tool-use-id>${s.toolUseId}</tool-use-id>\n`
        + `<status>completed</status>\n<summary>Agent "${s.title}" finished</summary>\n<result>Done: ${s.title}</result>\n</task-notification>` });
      fire('Stop', { last_assistant_message: `${s.title}: done.`, background_tasks: left.map(task) });
    }
  } else {
    if (!noPre) for (const s of subs) fire('PreToolUse', { tool_name: 'Agent', tool_input: agentInput(s), tool_use_id: s.toolUseId });
    for (const s of subs) startSub(s);
    for (const s of subs) { inSub(s, 'PreToolUse', ls(s)); finishSub(s, []); }
    if (!noPre) {
      for (const s of subs) {
        fire('PostToolUse', { tool_name: 'Agent', tool_input: agentInput(s), tool_use_id: s.toolUseId, duration_ms: 900,
          tool_response: { status: 'completed', agentId: s.id, totalToolUseCount: 2 } });
      }
    }
    fire('Stop', { last_assistant_message: 'All subagents are done.', background_tasks: [] });
  }
  process.stdout.write(`SUBAGENTS DONE: ${n}\r\n`);
}

// ---- status line (M4) ----------------------------------------------------------------------
const STATUSLINE_FIXTURES = path.join(__dirname, 'fixtures', 'statusline');
let statusRuns = 0;
/** M5 QA: "limit:<pct>" in a prompt or line sets the 5-hour used_percentage of this and later status lines. */
let limitFive = null;

/** One after another, like Claude (which aborts an older run; here they simply queue). */
let statusQueue = Promise.resolve();

/** The snapshot real Claude sends: startup (pct null) or after a reply. @param {number|null} pct */
function statusSnapshot(pct) {
  const p = JSON.parse(fs.readFileSync(path.join(STATUSLINE_FIXTURES, pct === null ? 'startup.json' : 'sample.json'), 'utf8'));
  p.session_id = sessionId;
  p.transcript_path = transcript;
  p.cwd = process.cwd();
  p.workspace = { ...p.workspace, current_dir: process.cwd(), project_dir: process.cwd(), added_dirs: [] };
  if (pct !== null) {
    const n = ++statusRuns;
    const size = p.context_window.context_window_size;
    p.context_window.used_percentage = pct;
    p.context_window.remaining_percentage = 100 - pct;
    p.context_window.current_usage = { input_tokens: 6, output_tokens: 100, cache_creation_input_tokens: 0, cache_read_input_tokens: Math.round((size * pct) / 100) - 6 };
    p.context_window.total_input_tokens = 1000 * n;
    p.context_window.total_output_tokens = 100 * n;
    p.cost.total_cost_usd = Math.round(0.01 * n * 100) / 100;
    // the fixture's reset times are in the past (the UI says "reset"): move them ahead, 5 h and 7 days
    if (p.rate_limits) {
      const nowS = Math.floor(Date.now() / 1000);
      if (p.rate_limits.five_hour) p.rate_limits.five_hour.resets_at = nowS + 5 * 3600;
      if (p.rate_limits.five_hour && limitFive !== null) p.rate_limits.five_hour.used_percentage = limitFive;
      if (p.rate_limits.seven_day) p.rate_limits.seven_day.resets_at = nowS + 7 * 86400;
    }
  }
  return p;
}

/** Run the registered statusLine command the way Claude does (stdin JSON, stdout is the line). @param {number|null} pct */
function runStatusLine(pct, text = '') {
  const lm = /limit:(\d+)/.exec(text);
  if (lm) limitFive = Number(lm[1]);
  const sl = settings.statusLine;
  if (!sl || sl.type !== 'command' || typeof sl.command !== 'string') return;
  const input = JSON.stringify(statusSnapshot(pct));
  const { spawn } = require('child_process');
  statusQueue = statusQueue.then(() => new Promise((resolve) => {
    const started = Date.now();
    const shell = process.env.CC_FAKE_STATUSLINE_SHELL || true;
    const child = spawn(sl.command, { shell, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => { stdout += d; });
    child.stderr.on('data', (d) => { stderr += d; });
    child.on('error', (e) => { stderr += String(e); });
    child.on('close', (code) => {
      try { fs.appendFileSync(path.join(home, `statusline-${sessionId}.log`), JSON.stringify({ pct, stdout, stderr, code, ms: Date.now() - started }) + '\n'); } catch { /* ignore */ }
      if (pct !== null) process.stdout.write(`STATUSLINE: ${stdout.trim()}\r\n`);
      resolve(undefined);
    });
    child.stdin.on('error', () => {});
    child.stdin.end(input);
  }));
}

const layoutMatch = /layout:([\w,-]+)/.exec(prompt);
if (layoutMatch) {
  runLayouts(layoutMatch[1].split(',').filter(Boolean));
} else {
  const rl = readline.createInterface({ input: process.stdin });
  rl.on('line', onLine);
}

/** The tool call each fixture shows, for the PermissionRequest hook. */
function toolFor(name) {
  if (name.startsWith('edit')) return { tool_name: 'Edit', tool_input: { file_path: path.join(process.cwd(), 'src', 'app.js') } };
  if (name.startsWith('create')) return { tool_name: 'Write', tool_input: { file_path: path.join(process.cwd(), 'notes', 'todo.md') } };
  if (name.startsWith('fetch')) return { tool_name: 'WebFetch', tool_input: { url: 'https://docs.example.com/api/v2' } };
  if (name.startsWith('mcp')) return { tool_name: 'mcp__github__create_issue', tool_input: { title: 'Login fails on Safari' } };
  return { tool_name: 'Bash', tool_input: { command: 'npm test' } };
}

function runLayouts(names) {
  const keysLog = path.join(home, `keys-${sessionId}.log`);
  const fixtures = path.join(__dirname, 'fixtures', 'prompts');
  let index = 0;
  let shown = false;
  let options = 0;
  let line = '';
  const draw = () => {
    const text = fs.readFileSync(path.join(fixtures, `${names[index]}.txt`), 'utf8').replace(/\r\n/g, '\n').replace(/\n$/, '');
    options = text.split(/\r?\n/).filter((l) => /^[\s│]*(?:❯\s*)?\d+\.\s/.test(l)).length;
    process.stdout.write(`\x1b[2J\x1b[HFAKE CLAUDE READY\r\n${text.split(/\r?\n/).join('\r\n')}\r\n`);
    shown = true;
  };
  const ask = () => {
    if (/nohook/.test(prompt)) fire('Notification', { message: `Claude needs your permission to use ${toolFor(names[index]).tool_name}` });
    else fire('PermissionRequest', toolFor(names[index]));
    draw();
  };
  const close = (msg) => {
    shown = false;
    process.stdout.write(`\x1b[2J\x1b[HFAKE CLAUDE READY\r\n${msg}\r\n`);
  };
  if (process.stdin.isTTY) process.stdin.setRawMode(true);
  process.stdin.on('data', (buf) => {
    const data = buf.toString('utf8');
    fs.appendFileSync(keysLog, JSON.stringify(data) + '\n');
    if (!shown) {
      for (const ch of data) {
        if (ch === '\r' || ch === '\n') { const l = line; line = ''; onLine(l); } else if (ch >= ' ') line += ch;
      }
      return;
    }
    if (data === '\x1b') { close('DENIED'); return; }
    if (data === '~') { index = (index + 1) % names.length; ask(); return; }
    if (data === '!') { ask(); return; }
    if (/^[1-9]$/.test(data) && Number(data) <= options) {
      close(`CHOSE: ${data}`);
      const t = toolFor(names[index]);
      fire('PostToolUse', { ...t, tool_response: {} });
      fire('Stop');
    }
  });
  fire('UserPromptSubmit', { prompt });
  fire('PreToolUse', toolFor(names[0]));
  setTimeout(ask, 100);
}
