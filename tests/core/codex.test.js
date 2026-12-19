'use strict';
// The Codex adapter (core/codex.js) and agents with provider 'codex', end to end with tests/fake-codex.js.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { startCore, REPO, waitFor } = require('./helpers');
const { codexArgs, hookArgs, hookCommand, codexCommand } = require('../../packages/core/src/codex');

const FAKE_CODEX = `"${process.execPath}" "${path.join(REPO, 'tests', 'fake-codex.js')}"`;
const start = (env = {}) => startCore({ env: { CC_CODEX: FAKE_CODEX, ...env } });
const log = (core) => fs.readFileSync(path.join(core.home, 'codex-args.log'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
const agentOf = async (core, id) => (await core.client.call('agents.list')).find((r) => r.agent.id === id).agent;

test('arguments: own background process, hooks on the command line, trust never bypassed, prompt last', () => {
  const a = codexArgs({ model: 'gpt-6.3-astra', effort: 'high', mode: 'acceptEdits' }, { resume: false, launcher: '/h/cc-hook.sh', prompt: '--odd prompt', platform: 'linux' });
  assert.ok(a.includes('--no-daemon'));
  assert.ok(!a.some((x) => /bypass/.test(x)));
  assert.deepEqual(a.slice(a.indexOf('--model')), ['--model', 'gpt-6.3-astra', '-c', 'model_reasoning_effort="high"', '--sandbox', 'workspace-write', '--ask-for-approval', 'on-request', '--', '--odd prompt']);
  const flags = (/** @type {string} */ mode) => codexArgs({ mode }, { resume: false, launcher: 'x' }).slice(-4);
  assert.deepEqual(flags(''), ['--sandbox', 'read-only', '--ask-for-approval', 'on-request']);
  assert.deepEqual(flags('plan'), ['--sandbox', 'read-only', '--ask-for-approval', 'never']);
});

test('resume: by session id; with no id known Codex shows its list, and the first prompt is not sent again', () => {
  const o = { resume: true, launcher: 'x', prompt: 'do it' };
  const a = codexArgs({ sessionId: 'abc' }, o);
  assert.equal(a[0], 'resume');
  assert.equal(a[a.length - 1], 'abc');
  assert.ok(!codexArgs({ sessionId: '' }, o).includes('do it'));
});

test('hook command: runs in PowerShell and cmd.exe on Windows; the text is stable, as trust depends on it', () => {
  assert.equal(hookCommand('C:\\my home\\cc-hook.cmd', 'Stop', 'win32'), 'cmd.exe /d /c "C:/my home/cc-hook.cmd" Stop');
  assert.equal(hookCommand("/it's/cc-hook.sh", 'Stop', 'linux'), "'/it'\\''s/cc-hook.sh' Stop");
  assert.deepEqual(hookArgs('/h/x', 'linux'), hookArgs('/h/x', 'linux'));
  assert.ok(hookArgs('/h/x', 'linux').some((x) => x.startsWith('hooks.Interrupt=') && x.includes(' Stop"')));
  assert.deepEqual(codexCommand({}), ['codex']);
});

test('a Codex agent: status and activity from its hooks, its own session id, and resume with it', async (t) => {
  const core = await start();
  t.after(() => core.dispose());
  const space = await core.space();
  const a = await core.client.call('agents.create', { spaceId: space.id, name: 'cx', provider: 'codex', model: 'gpt-6.2-sol', prompt: 'run the tests' });
  assert.equal(a.provider, 'codex');
  const s = await core.waitStatus(a.id, (x) => x.state === 'idle' && x.counts.turns > 0, 'done', 20000);
  assert.equal(s.counts.tools, 1);
  const sid = (await agentOf(core, a.id)).sessionId;
  assert.match(sid, /^[0-9a-f-]{36}$/);
  assert.match(await core.replay(a.id), new RegExp(sid));
  assert.equal(s.usage.contextPct, 25);
  assert.equal(s.usage.contextWindow, 258400);
  const u = await core.client.call('usage.get');
  assert.equal(u.codexLimits.fiveHour.usedPct, 42);
  assert.equal(u.codexLimits.sevenDay.usedPct, 17);
  assert.equal(u.limits.updatedAt, 0, "Claude's limits are separate");
  const first = log(core)[0];
  assert.ok(!first.includes('--agents') && !first.includes('--settings'), 'no Claude flags');

  await core.client.call('agents.stop', { id: a.id });
  await core.waitStatus(a.id, (x) => !x.running, 'stopped');
  await core.client.call('agents.resume', { id: a.id });
  const second = await waitFor(() => log(core)[1], { what: 'second start' });
  assert.equal(second[0], 'resume');
  assert.equal(second[second.length - 1], sid);
});

test('a Codex permission request needs you until it is answered in the terminal', async (t) => {
  const core = await start();
  t.after(() => core.dispose());
  const space = await core.space();
  const a = await core.client.call('agents.create', { spaceId: space.id, name: 'cx', provider: 'codex', prompt: 'permission please' });
  const s = await core.waitStatus(a.id, (x) => x.state === 'needs_you', 'needs you', 20000);
  assert.equal(s.permission, true);
  await core.client.call('agents.input', { id: a.id, data: 'y' });
  await core.waitStatus(a.id, (x) => x.state === 'idle', 'idle after the answer', 20000);
});

test('Allow and Deny from the app answer the Codex prompt on screen', async (t) => {
  const core = await start();
  t.after(() => core.dispose());
  const space = await core.space();
  for (const [method, shown] of [['agents.approve', 'ran npm test'], ['agents.deny', 'canceled']]) {
    const a = await core.client.call('agents.create', { spaceId: space.id, name: 'cx', provider: 'codex', prompt: 'permission please' });
    const s = await core.waitStatus(a.id, (x) => x.state === 'needs_you' && x.prompt, 'a readable prompt', 20000);
    assert.equal(s.prompt.detail, 'npm test');
    assert.deepEqual(s.prompt.options.map((/** @type {any} */ o) => o.kind), ['allow', 'allow_always', 'deny']);
    await core.client.call(method, { id: a.id, promptId: s.prompt.id });
    await core.waitStatus(a.id, (x) => x.state === 'idle', 'idle', 20000);
    await waitFor(async () => (await core.replay(a.id)).includes(shown), { what: shown });
  }
});

test('started without a prompt: idle once its input line shows, though no hook has come yet', async (t) => {
  const core = await start({ CC_STUCK_MS: '600000' });
  t.after(() => core.dispose());
  const space = await core.space();
  const a = await core.client.call('agents.create', { spaceId: space.id, name: 'cx', provider: 'codex' });
  await core.waitStatus(a.id, (x) => x.state === 'idle', 'idle');
});

test('hooks not trusted yet: the agent needs you, and the message says what to do', async (t) => {
  const core = await start({ CC_FAKE_CODEX: 'nohooks', CC_STUCK_MS: '400' });
  t.after(() => core.dispose());
  const space = await core.space();
  const a = await core.client.call('agents.create', { spaceId: space.id, name: 'cx', provider: 'codex' });
  const s = await core.waitStatus(a.id, (x) => x.state === 'needs_you', 'needs you');
  assert.match(s.message, /trust the Helmio hooks/);
  await core.client.call('agents.input', { id: a.id, data: 'T' });
  await core.waitStatus(a.id, (x) => x.state === 'idle', 'idle after the choice');
});

test('Codex not installed, an unknown provider, and Claude agents stay as they were', async (t) => {
  const core = await startCore();
  t.after(() => core.dispose());
  const space = await core.space();
  const a = await core.client.call('agents.create', { spaceId: space.id, name: 'cx', provider: 'codex' });
  const s = await core.waitStatus(a.id, (x) => x.state === 'exited', 'exited');
  assert.match(s.detail, /Could not start Codex.*Install Codex/);
  const { replay } = await core.client.call('agents.attach', { id: a.id });
  assert.match(replay, /npm install -g @openai\/codex/, 'its terminal says what to do');
  await assert.rejects(core.client.call('agents.create', { spaceId: space.id, name: 'x', provider: 'nope' }), /unknown provider/);
  const c = await core.client.call('agents.create', { spaceId: space.id, name: 'cl' });
  assert.equal(c.provider, undefined);
  assert.match(c.sessionId, /^[0-9a-f-]{36}$/);
});

test('installed after a failed start: Resume starts it with its first prompt, not with a list of conversations', async (t) => {
  const dir = fs.mkdtempSync(path.join(require('os').tmpdir(), 'cc-codex-'));
  const exe = path.join(dir, 'codex.exe');
  const core = await startCore({ env: { CC_CODEX: `"${exe}" "${path.join(REPO, 'tests', 'fake-codex.js')}"` } });
  t.after(async () => { await core.dispose(); fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); });
  const space = await core.space();
  const a = await core.client.call('agents.create', { spaceId: space.id, name: 'cx', provider: 'codex', prompt: 'do it' });
  await core.waitStatus(a.id, (x) => x.state === 'exited', 'exited');
  fs.copyFileSync(process.execPath, exe);
  await core.client.call('agents.resume', { id: a.id });
  await core.waitStatus(a.id, (x) => x.state === 'idle', 'idle');
  const args = log(core)[0];
  assert.notEqual(args[0], 'resume');
  assert.equal(args[args.length - 1], 'do it');
  await core.client.call('agents.stop', { id: a.id }); // Windows cannot delete a running program
  await waitFor(async () => !(await core.client.call('agents.list'))[0].running, 'the process to end');
});
