'use strict';
// Agents that start agents (core/delegate.js): the MCP tools over the real server, with the fake Claude and Codex.
const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const { startCore, REPO, FIXTURES, claudeCmd, waitFor, argvLog } = require('./helpers');
const { childMode, modeRank, createdAgents, taskPrompt, friendlyPrompt } = require('../../packages/core/src/delegate');
const { codexArgs } = require('../../packages/core/src/codex');

const FAKE_CODEX = `"${process.execPath}" "${path.join(REPO, 'tests', 'fake-codex.js')}"`;
const ANSWER = 'reply with a line starting DONE:'; // the fake Claude answers such a prompt
const HANG = `task:hang ${ANSWER}`; // ... and never ends this turn

async function setup(t, { git = false, settings, mode = 'acceptEdits', ...opts } = {}) {
  const core = await startCore({ ...opts, env: { CC_CODEX: FAKE_CODEX, ...(opts.env || {}) } });
  t.after(() => core.dispose());
  const space = await core.space();
  if (git) {
    const g = (...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { cwd: space.path, stdio: 'pipe' });
    g('init', '-q', '-b', 'main'); fs.writeFileSync(path.join(space.path, 'a.txt'), 'a\n'); g('add', '.'); g('commit', '-qm', 'one');
  }
  if (settings) await core.client.call('spaces.update', { id: space.id, settings: { createdAgents: settings } });
  const boss = await core.client.call('agents.create', { spaceId: space.id, name: 'Boss', mode });
  await core.waitStatus(boss.id, (s) => s.state === 'idle', 'boss ready');
  const rpc = async (id, method, params, init = {}) => {
    const res = await fetch(`http://127.0.0.1:${core.info.port}/mcp?agent=${id}`, {
      method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'x-cc-token': core.info.token },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }), ...init,
    });
    const body = await res.text();
    const data = /^data: (.*)$/m.exec(body);
    return { status: res.status, body: JSON.parse(data ? data[1] : body) };
  };
  const call = async (name, args = {}, id = boss.id) => {
    const { result } = (await rpc(id, 'tools/call', { name, arguments: args })).body;
    return { text: result.content[0].text, error: result.isError === true };
  };
  const create = async (args) => {
    const r = await call('create_agent', { tool: 'claude', name: 'helper', task: ANSWER, ...args });
    assert.equal(r.error, false, r.text);
    return /\(id: ([\w-]+)\)/.exec(r.text)[1];
  };
  const agent = async (id) => ((await core.client.call('agents.list')).find((r) => r.agent.id === id) || {}).agent;
  return { core, space, boss, rpc, call, create, agent };
}

test('modes: never more than the creator, and Codex never asks when it only reads', () => {
  assert.deepEqual(['plan', '', 'default', 'acceptEdits', 'auto', 'bypassPermissions'].map(modeRank), [0, 1, 1, 2, 2, 2]);
  assert.equal(childMode('claude', true, 2), 'acceptEdits');
  assert.equal(childMode('claude', true, 1), 'default');
  assert.equal(childMode('codex', true, 1), 'default');
  assert.equal(childMode('claude', false, 2), 'default');
  assert.equal(childMode('claude', false, 0), 'plan');
  assert.equal(childMode('codex', false, 2), 'plan');
  const f = codexArgs({ mode: 'default' }, { resume: false, launcher: 'x' }).slice(-4);
  assert.deepEqual(f, ['--sandbox', 'read-only', '--ask-for-approval', 'on-request'], "Codex 'default' asks first");
});

test('settings: on, without asking, 3 at once; a task never starts with a flag or a command', () => {
  assert.deepEqual(createdAgents({}), { on: true, ask: false, max: 3 });
  assert.deepEqual(createdAgents({ settings: { createdAgents: { on: false, ask: false, max: 7 } } }), { on: false, ask: false, max: 7 });
  assert.ok(taskPrompt('x', '--dangerously-skip-permissions', true).startsWith('You were started'));
});

test('the approval: what starts and its task; a long task says it is cut; no "always"; another request is left alone', () => {
  const input = { tool: 'codex', name: 'Fix', task: 'Do it', can_edit: true };
  const raw = { id: 'p', tool: 'mcp__helmio__create_agent', detail: 'name: "Fix" task: Do it', options: [{ key: '1', kind: 'allow' }, { key: '2', kind: 'allow_always' }, { key: '3', kind: 'deny' }] };
  const p = friendlyPrompt(raw, input);
  assert.equal(p.detail, '"Fix" (Codex, edits files in its own worktree): Do it');
  assert.deepEqual(p.options.map((o) => o.kind), ['allow', 'allow_other', 'deny']);
  const long = friendlyPrompt(raw, { ...input, task: 'x'.repeat(5000) }).detail;
  assert.ok(long.length <= 2000 && long.startsWith('LONG TASK, only the start is shown'));
  assert.equal(friendlyPrompt(raw, { ...input, name: 'Other' }).detail, raw.detail, 'not the request on screen');
  const bash = { ...raw, tool: 'Bash' };
  assert.equal(friendlyPrompt(bash, input), bash);
});

test('the MCP server: handshake, tools, notifications, no token, GET', async (t) => {
  const { rpc, boss, core } = await setup(t);
  const init = (await rpc(boss.id, 'initialize', { protocolVersion: '2025-06-18' })).body.result;
  assert.equal(init.protocolVersion, '2025-06-18');
  assert.deepEqual(init.capabilities, { tools: {} });
  const { tools } = (await rpc(boss.id, 'tools/list')).body.result;
  assert.deepEqual(tools.map((x) => x.name), ['create_agent', 'get_result', 'send_message', 'list_agents', 'stop_agent']);
  assert.equal((await rpc(boss.id, 'nope')).body.error.code, -32601);
  const url = `http://127.0.0.1:${core.info.port}/mcp?agent=${boss.id}`;
  const headers = { 'x-cc-token': core.info.token };
  assert.equal((await fetch(url, { method: 'POST', headers, body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) })).status, 202);
  assert.equal((await fetch(url, { headers })).status, 405);
  assert.equal((await fetch(url, { method: 'POST', body: '{}' })).status, 401);
});

test('Claude starts a Codex agent and gets its answer', async (t) => {
  const { call, create, agent, boss, core } = await setup(t);
  const id = await create({ tool: 'codex', name: 'Look around', task: 'read it' });
  const a = await agent(id);
  assert.equal(a.provider, 'codex');
  assert.equal(a.createdBy, boss.id);
  assert.equal(a.mode, 'plan', 'it only reads');
  assert.equal(a.worktree, undefined);
  assert.equal(a.role.id, 'worker');
  const r = await call('get_result', { id });
  assert.match(r.text, /"Look around" finished[\s\S]*All done\./);
  assert.match((await call('list_agents')).text, /look-around: "Look around", Codex, finished/);
  // a follow-up reaches the same conversation, also after it was stopped
  await call('stop_agent', { id });
  await waitFor(async () => !(await core.status(id)).running, { what: 'stopped' });
  const sid = (await agent(id)).sessionId;
  assert.equal((await call('send_message', { id, message: 'and now?' })).error, false);
  assert.match((await call('get_result', { id })).text, /All done\./);
  const last = fs.readFileSync(path.join(core.home, 'codex-args.log'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)).pop();
  assert.equal(last[0], 'resume');
  assert.deepEqual(last.slice(-3, -1), [sid, '--']);
  assert.match(last[last.length - 1], /^Message from "Boss"[\s\S]*and now\?$/);
});

test('Codex starts a Claude agent that edits: own worktree, its changes and branch in the answer', async (t) => {
  const { core, space, call, agent } = await setup(t, { git: true });
  const cx = await core.client.call('agents.create', { spaceId: space.id, name: 'Cody', provider: 'codex', mode: 'acceptEdits', prompt: 'hi' });
  const made = await call('create_agent', { tool: 'claude', name: 'Fix it', task: `write:new.txt ${ANSWER}`, can_edit: true, model: 'haiku', effort: 'low' }, cx.id);
  assert.equal(made.error, false, made.text);
  const a = await agent('fix-it');
  assert.equal(a.createdBy, cx.id);
  assert.equal(a.mode, 'acceptEdits');
  assert.equal(a.model, 'haiku');
  assert.equal(a.branch, 'cc/fix-it');
  const r = await call('get_result', { id: 'fix-it' }, cx.id);
  assert.match(r.text, /finished attempt 1[\s\S]*branch cc\/fix-it/);
  assert.ok(fs.existsSync(path.join(a.cwd, 'new.txt')) && !fs.existsSync(path.join(space.path, 'new.txt')));
});

test('who may do what: created agents start nobody, and nobody touches another agent\'s agents', async (t) => {
  const { call, create, core, space, rpc } = await setup(t);
  const id = await create();
  assert.match((await call('create_agent', { tool: 'claude', name: 'x', task: 'y' }, id)).text, /may not start/);
  const other = await core.client.call('agents.create', { spaceId: space.id, name: 'Other' });
  for (const name of ['get_result', 'stop_agent']) assert.match((await call(name, { id }, other.id)).text, /You have no agent/);
  assert.match((await call('send_message', { id: other.id, message: 'hi' })).text, /You have no agent/, 'not the user\'s agents either');
  assert.match((await call('create_agent', { tool: 'claude', name: 'x', task: 'y' }, 'ghost')).text, /may not start/);
  assert.equal((await rpc(other.id, 'tools/call', { name: 'constructor' })).body.error.code, -32602);
  // the creator is removed: its agents are the user's now, and still start nobody
  await core.client.call('agents.remove', { id: (await core.client.call('agents.list')).find((r) => r.agent.name === 'Boss').agent.id });
  const left = (await core.client.call('agents.list')).find((r) => r.agent.id === id).agent;
  assert.equal(left.createdBy, '');
  assert.match((await call('list_agents', {}, id)).text, /may not start/);
});

test('a plan-mode creator gets readers only; the mode is the one it is in now', async (t) => {
  const { call, core, boss } = await setup(t);
  const { postHook } = require('./helpers');
  await postHook(core, boss.id, 'UserPromptSubmit', { prompt: 'x', permission_mode: 'plan' });
  const r = await call('create_agent', { tool: 'claude', name: 'x', task: 'y', can_edit: true });
  assert.equal(r.error, true);
  assert.match(r.text, /plan mode/);
});

test('bad requests are explained, and leave nothing behind', async (t) => {
  const { call, core } = await setup(t, { env: { CC_CODEX: 'cc-test-no-such-codex' } });
  const bad = async (args, re) => { const r = await call('create_agent', { tool: 'claude', name: 'n', task: 't', ...args }); assert.equal(r.error, true); assert.match(r.text, re); };
  await bad({ tool: 'bash' }, /"claude" or "codex"/);
  await bad({ tool: undefined }, /Give "difficulty"/);
  await bad({ difficulty: 6 }, /1 to 5/);
  await bad({ task: ' ' }, /"task" is missing/);
  await bad({ task: 'x'.repeat(12001) }, /too long/);
  await bad({ model: '--add-dir' }, /not a model/);
  await bad({ effort: 'huge' }, /effort/);
  await bad({ can_edit: true }, /not a git repository/);
  await bad({ tool: 'codex' }, /Install Codex/);
  assert.equal((await core.client.call('agents.list')).length, 1);
});

test('a difficulty instead of a tool: Helmio picks by the table and says why; level 5 goes to the user', async (t) => {
  const { core, space, call, agent, rpc, boss } = await setup(t, { env: { CC_FAKE_CODEX: 'loggedin', CC_FAKE_AUTH: JSON.stringify({ loggedIn: true, authMethod: 'claude.ai' }) } });
  const how = async () => (await rpc(boss.id, 'initialize', { protocolVersion: '2025-06-18' })).body.result.instructions;
  const start = async (args) => {
    const r = await call('create_agent', { name: 'job', task: ANSWER, ...args });
    assert.equal(r.error, false, r.text);
    return { text: r.text, agent: await agent(/\(id: ([\w-]+)\)/.exec(r.text)[1]) };
  };
  // Codex is not marked in Tools: Claude's side of the row, and nothing is said about sharing work.
  assert.equal(await how(), undefined);
  const a = await start({ difficulty: 3 });
  assert.deepEqual([a.agent.provider, a.agent.model, a.agent.effort, a.agent.picked], [undefined, 'sonnet', 'medium', { difficulty: 3, why: '' }]);

  fs.writeFileSync(path.join(core.home, 'ui-settings.json'), JSON.stringify({ tools: { claude: true, codex: true, custom: false } }));
  assert.match(await how(), /difficulty, can_edit true, no tool/);
  const b = await start({ difficulty: 3 });
  assert.deepEqual([b.agent.provider, b.agent.model, b.agent.effort], ['codex', 'gpt-6.2-sol', 'medium']);
  assert.match(b.agent.picked.why, /^Codex: score [\d.]+, Claude [\d.]+$/);
  assert.match(b.text, /Codex gpt-6\.2-sol, medium effort/);
  const c = await start({ difficulty: 5 });
  assert.deepEqual([c.agent.provider, c.agent.model], [undefined, 'opus']);
  assert.match(c.text, /show its result to the user/);
  const d = await start({ difficulty: 2, tool: 'claude', effort: 'high' });
  assert.deepEqual([d.agent.provider, d.agent.model, d.agent.effort], [undefined, 'haiku', 'high'], 'the user named the tool');

  const all = (pick) => [1, 2, 3, 4, 5].map(() => ({ model: 'haiku', effort: 'low', worktree: false, reviewer: '', pick }));
  await core.client.call('spaces.update', { id: space.id, settings: { difficulty: all('claude') } });
  assert.equal(await how(), undefined);
  for (const [bad, re] of [[{ pick: 'x' }, /unknown pick/], [{ use: 0 }, /use must be/], [{ pass: 101 }, /pass must be/], [{ codex: { model: '--x', effort: 'low' } }, /Codex model/], [{ codex: { model: 'x', effort: '' } }, /Codex effort/]]) {
    await assert.rejects(core.client.call('spaces.update', { id: space.id, settings: { difficulty: all('auto').map((r) => ({ ...r, ...bad })) } }), re);
  }
});

test('at most max at once: the next waits for a free place, and a finished one makes room', async (t) => {
  const { core, call, create } = await setup(t, { settings: { max: 1 } });
  const first = await create({ name: 'one', task: HANG });
  await core.waitStatus(first, (s) => s.state === 'working', 'one works');
  assert.match((await call('get_result', { id: first, wait_seconds: 0 })).text, /still working/);
  let second = null;
  const waiting = create({ name: 'two' }).then((id) => { second = id; });
  await new Promise((r) => setTimeout(r, 400));
  assert.equal(second, null, 'no place yet');
  await core.client.call('agents.stop', { id: first });
  await waiting;
  assert.match((await call('get_result', { id: first })).text, /stopped before it finished/);
  assert.match((await call('get_result', { id: 'two' })).text, /finished attempt 1/);
  await create({ name: 'three' }); // "two" has finished: it is stopped to make room, and keeps its answer
  assert.equal((await core.status('two')).state, 'stopped');
  assert.match((await call('get_result', { id: 'two' })).text, /finished attempt 1/);
});

test('a caller that goes away while it waits for a place starts nothing', async (t) => {
  const { core, create, rpc, boss } = await setup(t, { settings: { max: 1 } });
  const first = await create({ name: 'one', task: HANG });
  const stop = new AbortController();
  const p = rpc(boss.id, 'tools/call', {}, { signal: stop.signal, body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'create_agent', arguments: { tool: 'claude', name: 'late', task: 'x' } } }) }).catch(() => 'gone');
  await new Promise((r) => setTimeout(r, 300));
  stop.abort();
  assert.equal(await p, 'gone');
  await new Promise((r) => setTimeout(r, 200));
  await core.client.call('agents.stop', { id: first });
  await new Promise((r) => setTimeout(r, 400));
  assert.equal((await core.client.call('agents.list')).length, 2);
});

test('a message goes only to one that finished its turn; waiting for the user is said so', async (t) => {
  const { core, call, create } = await setup(t);
  const busy = await create({ name: 'busy', task: HANG });
  assert.match((await call('send_message', { id: busy, message: 'hi' })).text, /has not finished/);
  const asks = await create({ name: 'asks', task: 'permission' });
  await core.waitStatus(asks, (s) => s.state === 'needs_you', 'asks');
  assert.match((await call('get_result', { id: asks, wait_seconds: 0 })).text, /waiting for the user/);
  const id = await create({ name: 'chat' });
  await call('get_result', { id });
  await call('send_message', { id, message: `again: ${ANSWER}` });
  await waitFor(async () => /attempt 2/.test((await call('get_result', { id })).text), { what: 'second answer' });
});

test('launch: the tools go to the user\'s agents, with "ask first" in Claude\'s and Codex\'s own rules', async (t) => {
  const { core, space, create, call } = await setup(t, { settings: { ask: true }, claude: claudeCmd(path.join(FIXTURES, 'wrapped-claude.js')) });
  const opt = (argv, name) => argv[argv.indexOf(name) + 1];
  const boss = argvLog(core.home)[0];
  const file = boss.find((x) => x.startsWith('--mcp-config=')).slice(13);
  const cfg = fs.readFileSync(file, 'utf8');
  assert.ok(!cfg.includes(core.info.token), 'no secret on disk');
  assert.equal(JSON.parse(cfg).mcpServers.helmio.url, '${CC_CORE_URL}/mcp?agent=${CC_AGENT_ID}');
  const perms = JSON.parse(fs.readFileSync(opt(boss, '--settings'), 'utf8'));
  assert.deepEqual(perms.permissions.ask, ['mcp__helmio__create_agent']);
  assert.ok(!perms.permissions.allow.includes('mcp__helmio__create_agent'));
  assert.ok(perms.hooks.Stop, 'our hooks are still there');

  await create();
  const child = await waitFor(() => argvLog(core.home)[1], { what: 'child argv' });
  assert.ok(!child.some((x) => x.startsWith('--mcp-config')), 'a created agent has no tools');
  assert.match(child[child.length - 1], /^You were started in Helmio by another agent, "Boss"/);

  await core.client.call('agents.create', { spaceId: space.id, name: 'cx', provider: 'codex', prompt: 'hi' });
  const cx = await waitFor(() => JSON.parse(fs.readFileSync(path.join(core.home, 'codex-args.log'), 'utf8').trim().split('\n')[0]), { what: 'codex argv' });
  const server = cx.find((x) => x.startsWith('mcp_servers.helmio='));
  assert.match(server, /create_agent=\{approval_mode="prompt"\},get_result=\{approval_mode="approve"\}/);
  assert.ok(!server.includes(core.info.token));

  // "don't ask" applies to agents started from then on; asking again needs a restart of those
  await core.client.call('spaces.update', { id: space.id, settings: { createdAgents: { ask: false, max: 3 } } });
  const b = await core.client.call('agents.create', { spaceId: space.id, name: 'free' });
  const free = await waitFor(() => argvLog(core.home)[2], { what: 'free argv' });
  const p2 = JSON.parse(fs.readFileSync(opt(free, '--settings'), 'utf8')).permissions;
  assert.equal(p2.ask, undefined);
  assert.ok(p2.allow.includes('mcp__helmio__create_agent'));
  await core.client.call('spaces.update', { id: space.id, settings: { createdAgents: { ask: true, max: 3 } } });
  assert.match((await call('create_agent', { tool: 'claude', name: 'x', task: 'y' }, b.id)).text, /approve each new agent/);

  await core.client.call('spaces.update', { id: space.id, settings: { createdAgents: { on: false } } });
  await core.client.call('agents.create', { spaceId: space.id, name: 'none' });
  const none = await waitFor(() => argvLog(core.home)[3], { what: 'argv without the tools' });
  assert.ok(!none.some((x) => x.startsWith('--mcp-config')));
  await assert.rejects(core.client.call('spaces.update', { id: space.id, settings: { createdAgents: { max: 11 } } }), /1 to 10/);
});

test('after a restart of the core the answer is still there', async (t) => {
  const { core, create, call, boss } = await setup(t);
  const id = await create();
  await call('get_result', { id });
  await core.stop('SIGKILL');
  const again = await startCore({ home: core.home });
  t.after(() => again.dispose());
  const res = await fetch(`http://127.0.0.1:${again.info.port}/mcp?agent=${boss.id}`, { method: 'POST', headers: { 'x-cc-token': again.info.token }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'get_result', arguments: { id } } }) });
  assert.match((await res.json()).result.content[0].text, /finished attempt 1/);
});
