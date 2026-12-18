'use strict';
// The ready-made subagents Main starts with (core/crew.js, `--agents '<json>'`): what is in the JSON, that it survives
// quoting on every spawn path, and that only Main gets it, on a fresh start and on resume.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { startCore, tempHome, rmrf, waitFor, claudeCmd, argvLog, FIXTURES, FAKE } = require('./helpers');
const { crewAgents, crewArgs } = require('../../packages/core/src/crew');
const { spawnSpec } = require('../../packages/core/src/command');
const { DEFAULT_DIFFICULTY, SUBAGENT_TYPES, ROLES } = require('../../packages/shared/protocol');

const WRAPPED = path.join(FIXTURES, 'wrapped-claude.js');
const WIN = process.platform === 'win32';
const NAMES = ['cc-worker-1', 'cc-worker-2', 'cc-worker-3', 'cc-worker-4', 'cc-worker-5',
  'cc-research', 'cc-docs', 'cc-tests', 'cc-reviewer', 'cc-design', 'cc-debug', 'cc-advisor'];
const LEVEL = { 'cc-worker-1': 1, 'cc-worker-2': 2, 'cc-worker-3': 3, 'cc-worker-4': 4, 'cc-worker-5': 5,
  'cc-research': 2, 'cc-docs': 2, 'cc-tests': 3, 'cc-reviewer': 3, 'cc-design': 4, 'cc-debug': 4 };

/** A space table with a different model and effort per level. */
const CUSTOM = ['sonnet', 'opus', 'claude-opus-4-1', 'haiku', 'fable'].map((model, i) => (
  { model, effort: ['max', 'xhigh', 'high', '', 'low'][i], worktree: false, reviewer: '' }));

// ---- the definitions ------------------------------------------------------------------------

test('crew: every subagent is there, with a description and a prompt', () => {
  const crew = crewAgents({}, {});
  assert.deepEqual(Object.keys(crew), NAMES);
  for (const [name, a] of Object.entries(crew)) {
    assert.ok(a.description && a.prompt, name);
    assert.ok(a.description.length <= 420 && a.prompt.length <= 420, `${name} is short`);
  }
});

test('crew: model and effort come from the difficulty row of the level', () => {
  const crew = crewAgents(undefined, undefined);
  for (const [name, d] of Object.entries(LEVEL)) {
    assert.equal(crew[name].model, DEFAULT_DIFFICULTY[d - 1].model, name);
    assert.equal(crew[name].effort, DEFAULT_DIFFICULTY[d - 1].effort, name);
  }
});

test("crew: a space's own table changes the models; an empty effort is left out", () => {
  const crew = crewAgents({ settings: { difficulty: CUSTOM } }, {});
  for (const [name, d] of Object.entries(LEVEL)) {
    assert.equal(crew[name].model, CUSTOM[d - 1].model, name);
    if (CUSTOM[d - 1].effort) assert.equal(crew[name].effort, CUSTOM[d - 1].effort, name);
    else assert.equal('effort' in crew[name], false, name);
  }
  assert.equal(crew['cc-advisor'].model, 'opus', 'the advisor has its own setting');
});

test('crew: advisor setting: opus by default, sonnet, off leaves it out', () => {
  assert.equal(crewAgents({}, null)['cc-advisor'].model, 'opus');
  assert.equal(crewAgents({}, { advisor: 'nonsense' })['cc-advisor'].model, 'opus');
  assert.equal(crewAgents({}, { advisor: 'sonnet' })['cc-advisor'].model, 'sonnet');
  const off = crewAgents({}, { advisor: 'off' });
  assert.equal('cc-advisor' in off, false);
  assert.equal(Object.keys(off).length, NAMES.length - 1);
});

test('crew: the readers have read-only tools, the others have all tools', () => {
  const crew = crewAgents({}, {});
  assert.deepEqual(crew['cc-research'].tools, ['Read', 'Grep', 'Glob', 'WebSearch', 'WebFetch']);
  assert.deepEqual(crew['cc-reviewer'].tools, ['Read', 'Grep', 'Glob', 'Bash']);
  assert.deepEqual(crew['cc-advisor'].tools, ['Read']);
  for (const n of NAMES.filter((x) => !['cc-research', 'cc-reviewer', 'cc-advisor'].includes(x))) assert.equal('tools' in crew[n], false, n);
});

test('crew: the advisor is asked rarely and with a summary; level 5 goes to the user', () => {
  const crew = crewAgents({}, {});
  const d = crew['cc-advisor'].description;
  for (const re of [/hard decision/, /two failed attempts/, /once per job/, /never for routine/i, /summary/, /200 words/, /goal, options, what was tried, the question/, /never paste the conversation or whole files/i]) assert.match(d, re);
  assert.match(crew['cc-advisor'].prompt, /200 words/);
  assert.match(crew['cc-advisor'].prompt, /two files/);
  assert.match(crew['cc-worker-5'].description, /user/);
  assert.match(crew['cc-worker-5'].description, /not.*(finished|done)/);
});

test('crew: the JSON is one line of plain ASCII under 6,000 characters', () => {
  for (const space of [{}, { settings: { difficulty: CUSTOM } }]) {
    const [flag, json] = crewArgs(space, {});
    assert.equal(flag, '--agents');
    assert.ok(json.length < 6000, `${json.length} characters`);
    // Plain ASCII without cmd.exe's special characters: a batch file parses its arguments a second time.
    assert.match(json, /^[\x20-\x7e]*$/);
    assert.doesNotMatch(json, /[&|<>^%!]/);
  }
});

test('crew: every subagent has its own icon and label in the contract', () => {
  const types = new Map(SUBAGENT_TYPES.map((t) => [t.id, t]));
  const emoji = (/** @type {string} */ id) => (ROLES.find((r) => r.id === id) || { emoji: '' }).emoji;
  for (let d = 1; d <= 5; d++) assert.deepEqual(types.get(`cc-worker-${d}`), { id: `cc-worker-${d}`, label: `Worker ◆${d}`, emoji: emoji('worker') });
  for (const [id, label] of [['research', 'Research'], ['docs', 'Docs'], ['tests', 'Tests'], ['reviewer', 'Reviewer'], ['design', 'Design'], ['debug', 'Debug']]) {
    assert.deepEqual(types.get(`cc-${id}`), { id: `cc-${id}`, label, emoji: emoji(id) });
  }
  assert.deepEqual(types.get('cc-advisor'), { id: 'cc-advisor', label: 'Advisor', emoji: '🧠' });
  assert.deepEqual(SUBAGENT_TYPES.map((t) => t.id).filter((id) => id.startsWith('cc-')), NAMES);
});

// ---- quoting on every spawn path --------------------------------------------------------------

/** Start a spawnSpec result for real and return the argv its script got. */
function argvThrough(spec) {
  const win = typeof spec.args === 'string';
  // Verbatim means the program's own name needs its quotes too (node-pty adds them itself).
  const out = execFileSync(spec.file, win ? [spec.args] : spec.args, { encoding: 'utf8', windowsHide: true, ...(win ? { windowsVerbatimArguments: true, argv0: `"${spec.file}"` } : {}) });
  return JSON.parse(out);
}

/** A temp folder (with a space in its name) holding a script that prints its argv. */
function echoDir(t) {
  const home = tempHome();
  t.after(() => rmrf(home));
  const dir = path.join(home, 'a b');
  fs.mkdirSync(dir);
  const js = path.join(dir, 'echo.js');
  fs.writeFileSync(js, 'process.stdout.write(JSON.stringify(process.argv.slice(2)));');
  return { dir, js };
}

const ARGS = ['--session-id', 'x', ...crewArgs({}, {}), 'the prompt'];

test('quoting: a plain executable gets the JSON unchanged (this platform)', (t) => {
  const { js } = echoDir(t);
  const got = argvThrough(spawnSpec([process.execPath, js], ARGS));
  assert.deepEqual(got, ARGS);
  assert.deepEqual(JSON.parse(got[3]), crewAgents({}, {}));
});

test('quoting: Linux passes the arguments as a list, untouched', () => {
  // On Windows any file will do, as a path without its drive letter.
  const file = WIN ? FAKE.replace(/^[A-Za-z]:/, '').replace(/\\/g, '/') : process.execPath;
  const spec = spawnSpec([file], ARGS, { platform: 'linux' });
  assert.deepEqual(spec.args, ARGS);
});

test('quoting: an npm shim run with node gets the JSON unchanged', { skip: !WIN }, (t) => {
  const { dir } = echoDir(t);
  const shim = path.join(dir, 'claude.cmd');
  fs.writeFileSync(shim, '@ECHO off\r\nSET dp0=%~dp0\r\n"node"  "%dp0%\\echo.js" %*\r\n');
  const spec = spawnSpec([shim], ARGS);
  assert.match(path.basename(spec.file), /^node/i);
  assert.deepEqual(argvThrough(spec), ARGS);
});

for (const folder of ['npm', 'tools']) {
  test(`quoting: the cmd.exe fallback (a .cmd in ${folder}) gets the JSON unchanged and fits its limit`, { skip: !WIN }, (t) => {
    const { dir, js } = echoDir(t);
    const shim = path.join(dir, folder, 'claude.cmd');
    fs.mkdirSync(path.dirname(shim));
    fs.writeFileSync(shim, `@echo off\r\n"${process.execPath}" "${js}" %*\r\n`);
    const spec = spawnSpec([shim], ARGS);
    assert.match(path.basename(spec.file), /^cmd/i);
    assert.ok(spec.args.length < 6500, `${spec.args.length} characters: leave room for a prompt (cmd.exe stops at 8191)`);
    assert.deepEqual(argvThrough(spec), ARGS);
  });
}

test('spawnSpec says when a Windows command line is too long', { skip: !WIN }, (t) => {
  const { dir } = echoDir(t);
  const shim = path.join(dir, 'claude.cmd');
  fs.writeFileSync(shim, '@echo off\r\n');
  assert.equal(spawnSpec([shim], ['x'.repeat(7000)]).tooLong, false);
  assert.equal(spawnSpec([shim], ['x'.repeat(8200)]).tooLong, true, 'cmd.exe: 8191');
  assert.equal(spawnSpec([process.execPath], ['x'.repeat(8200)]).tooLong, false);
  assert.equal(spawnSpec([process.execPath], ['x'.repeat(33000)]).tooLong, true, 'CreateProcess: 32767');
});

// ---- launches ---------------------------------------------------------------------------------

/** @param {string[]} argv @returns {any} the parsed --agents value, or null */
function agentsOf(argv) {
  const i = argv.indexOf('--agents');
  return i < 0 ? null : JSON.parse(argv[i + 1]);
}

/** The nth launch's argv (the fake logs it just after it starts). */
const nthRun = (core, n) => waitFor(() => argvLog(core.home)[n], { what: `launch ${n + 1} in argv.log` });

async function coreWith(t, { settings, claude = claudeCmd(WRAPPED) } = {}) {
  const home = tempHome();
  t.after(() => rmrf(home));
  if (settings) fs.writeFileSync(path.join(home, 'ui-settings.json'), JSON.stringify(settings));
  const core = await startCore({ home, claude: typeof claude === 'function' ? claude(home) : claude });
  t.after(() => core.dispose());
  return core;
}

async function stopAgent(core, id) {
  await core.client.call('agents.stop', { id });
  await core.waitStatus(id, (s) => !s.running, 'stopped');
}

test('launch: Main gets --agents before the prompt, a worker and a reviewer do not', async (t) => {
  const core = await coreWith(t);
  const space = await core.space();
  const main = await core.client.call('agents.create', { spaceId: space.id, name: 'boss', prompt: 'hello there' });
  assert.equal(main.role.id, 'main');
  const argv = await nthRun(core, 0);
  assert.deepEqual(agentsOf(argv), crewAgents({}, {}));
  assert.equal(argv[argv.length - 1], 'hello there');
  let n = 0;
  for (const id of ['worker', 'reviewer']) {
    await core.client.call('agents.create', { spaceId: space.id, name: id, prompt: 'hi', role: { id } });
    assert.equal((await nthRun(core, ++n)).includes('--agents'), false, id);
  }
});

test("launch: resume keeps --agents, with the space's table and the advisor setting read again", async (t) => {
  const core = await coreWith(t, { settings: { advisor: 'sonnet' } });
  const space = await core.space();
  const main = await core.client.call('agents.create', { spaceId: space.id, name: 'boss', prompt: 'first' });
  assert.equal(agentsOf(await nthRun(core, 0))['cc-advisor'].model, 'sonnet');
  await core.waitStatus(main.id, (s) => s.state === 'idle' && s.counts.turns === 1);
  await stopAgent(core, main.id);
  await core.client.call('spaces.update', { id: space.id, settings: { difficulty: CUSTOM } });
  fs.writeFileSync(path.join(core.home, 'ui-settings.json'), JSON.stringify({ advisor: 'off' }));
  await core.client.call('agents.resume', { id: main.id });
  const argv = await nthRun(core, 1);
  assert.equal(argv[0], '--resume');
  assert.deepEqual(agentsOf(argv), crewAgents({ settings: { difficulty: CUSTOM } }, { advisor: 'off' }));
  // The fake must not take the JSON for a prompt (no second turn).
  await core.waitStatus(main.id, (s) => s.state === 'idle');
  assert.equal((await core.status(main.id)).counts.turns, 1);
});

test('launch: through cmd.exe, a prompt that leaves no room for the crew still starts, without --agents', { skip: !WIN }, async (t) => {
  const core = await coreWith(t, { claude: (home) => {
    const shim = path.join(home, 'npm', 'claude.cmd');
    fs.mkdirSync(path.dirname(shim));
    fs.writeFileSync(shim, `@echo off\r\n"${process.execPath}" "${WRAPPED}" %*\r\n`);
    return `"${shim}"`;
  } });
  const space = await core.space();
  const a = await core.client.call('agents.create', { spaceId: space.id, name: 'boss', prompt: 'short' });
  const first = await nthRun(core, 0);
  assert.deepEqual(agentsOf(first), crewAgents({}, {}), 'room for a short prompt');
  assert.equal(first[first.length - 1], 'short');
  await stopAgent(core, a.id);
  const b = await core.space('other');
  const prompt = 'x'.repeat(5000);
  await core.client.call('agents.create', { spaceId: b.id, name: 'boss2', prompt });
  const argv = await nthRun(core, 1);
  assert.equal(argv.includes('--agents'), false);
  assert.equal(argv[argv.length - 1], prompt);
});
