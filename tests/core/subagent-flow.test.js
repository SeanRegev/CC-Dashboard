'use strict';
// End to end: a real core and server, agents run tests/fake-claude.js in its subagent mode
// ("subagents:<n>", "bg", "nopre"), hooks go through the real launcher. Checks subagents.list,
// activity.list, the events, the session status rules, restart, resume and remove.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { startCore, postHook, waitFor } = require('./helpers');

/** Every event of these kinds, in the order they arrived. */
function timeline(core, kinds) {
  const seen = [];
  for (const k of kinds) core.client.on(k, (d) => seen.push({ event: k, data: d }));
  return seen;
}

const subs = (core, agentId) => core.client.call('subagents.list', { agentId });
const log = (core, agentId, params = {}) => core.client.call('activity.list', { agentId, ...params });

test('foreground subagents: titles, types, done, counts; the session keeps its own tools', async (t) => {
  const core = await startCore();
  t.after(() => core.dispose());
  const space = await core.space();
  const seen = timeline(core, ['activity', 'subagent.updated']);
  const agent = await core.client.call('agents.create', { spaceId: space.id, name: 'fg', prompt: 'subagents:2' });
  const s = await core.waitStatus(agent.id, (x) => x.state === 'idle' && x.counts.turns === 1, 'turn done', 20000);
  assert.deepEqual(s.subagents, { running: 0, total: 2 });
  assert.equal(s.counts.tools, 2, 'only the two Agent calls are the session\'s own tools');
  assert.equal(s.counts.subagents, 2);
  assert.equal(s.lastPrompt, 'subagents:2');

  const list = await subs(core, agent.id);
  assert.deepEqual(list.map((x) => [x.title, x.type, x.state, x.background, x.counts.tools]), [
    ['Count files here', 'general-purpose', 'done', false, 2],
    ['Find token call sites', 'Explore', 'done', false, 2],
  ]);
  assert.ok(list.every((x) => x.agentId === agent.id && /^a[0-9a-f]{16}$/.test(x.id) && x.summary.startsWith('Done: ')));

  const { entries, more } = await log(core, agent.id);
  assert.equal(more, false);
  const kinds = entries.map((e) => e.kind);
  assert.equal(kinds[0], 'session_start');
  assert.equal(kinds[1], 'prompt');
  assert.equal(kinds.filter((k) => k === 'subagent_start').length, 2);
  assert.equal(kinds.filter((k) => k === 'subagent_end').length, 2);
  assert.equal(kinds[kinds.length - 1], 'turn_end');
  const first = list[0].id;
  const own = await log(core, agent.id, { subagentId: first });
  assert.deepEqual(own.entries.map((e) => [e.kind, e.tool || '']), [
    ['subagent_start', ''], ['tool', 'Bash'], ['tool_done', 'Bash'], ['tool', 'Read'], ['tool_done', 'Read'], ['subagent_end', ''],
  ]);
  assert.equal(own.entries[2].ms, 40);

  // The same lines arrived as events, in seq order, and every subagent change was sent.
  await waitFor(() => seen.filter((e) => e.event === 'activity').flatMap((e) => e.data.entries).length >= entries.length, { what: 'activity events' });
  const sent = seen.filter((e) => e.event === 'activity').flatMap((e) => e.data.entries).map((e) => e.seq);
  assert.deepEqual(sent.slice(0, entries.length), entries.map((e) => e.seq));
  const lastUpdate = new Map();
  for (const e of seen) if (e.event === 'subagent.updated') lastUpdate.set(e.data.subagent.id, e.data.subagent);
  assert.deepEqual([...lastUpdate.values()].map((x) => x.state), ['done', 'done']);
});

test('background subagents: working "N subagents running" after Stop, idle when the last ends; done notification waits', async (t) => {
  const core = await startCore({ env: { CC_FAKE_SUBAGENT_MS: '1500', CC_LONG_TURN_MS: '1' } });
  t.after(() => core.dispose());
  const space = await core.space();
  const seen = timeline(core, ['notify', 'subagent.updated', 'agent.status']);
  const agent = await core.client.call('agents.create', { spaceId: space.id, name: 'bg', prompt: 'subagents:2 bg' });
  const mid = await core.waitStatus(agent.id, (x) => x.counts.turns === 1, 'first Stop', 20000);
  assert.equal(mid.state, 'working');
  assert.equal(mid.detail, '2 subagents running');
  assert.deepEqual(mid.subagents, { running: 2, total: 2 });
  assert.ok((await subs(core, agent.id)).every((x) => x.state === 'running' && x.background));

  const end = await core.waitStatus(agent.id, (x) => x.state === 'idle' && x.counts.turns === 3, 'both notifications handled', 20000);
  assert.deepEqual(end.subagents, { running: 0, total: 2 });
  assert.equal(end.lastPrompt, 'subagents:2 bg', 'task notifications are not the user\'s prompt');
  const list = await subs(core, agent.id);
  assert.deepEqual(list.map((x) => [x.title, x.state, x.background]), [['Count files here', 'done', true], ['Find token call sites', 'done', true]]);
  const { entries } = await log(core, agent.id);
  assert.deepEqual(entries.filter((e) => e.kind === 'notice').map((e) => e.text),
    ['Subagent finished: Count files here', 'Subagent finished: Find token call sites']);

  // No "done" notification while subagents still ran; the first comes after both ended.
  await waitFor(() => seen.some((e) => e.event === 'notify' && e.data.kind === 'done'), { what: 'done notification' });
  const firstDone = seen.findIndex((e) => e.event === 'notify' && e.data.kind === 'done');
  // Each subagent's FIRST "done" must come before the notification. (Since v6 a finished subagent may send more
  // subagent.updated events later, when its usage or last reply is read from its transcript.)
  /** @type {Map<string, number>} */
  const firstDoneOf = new Map();
  seen.forEach((e, i) => {
    if (e.event === 'subagent.updated' && e.data.subagent.state === 'done' && !firstDoneOf.has(e.data.subagent.id)) firstDoneOf.set(e.data.subagent.id, i);
  });
  assert.ok(firstDoneOf.size >= 2 && [...firstDoneOf.values()].every((i) => i < firstDone), 'done notification after the subagents ended');
  const before = seen.slice(0, firstDone).filter((e) => e.event === 'agent.status').map((e) => e.data);
  assert.ok(before.some((x) => x.state === 'working' && x.detail === '2 subagents running'));
});

test('titles from meta.json when Claude sent no Agent call', async (t) => {
  const core = await startCore();
  t.after(() => core.dispose());
  const space = await core.space();
  const agent = await core.client.call('agents.create', { spaceId: space.id, name: 'np', prompt: 'subagents:1 nopre' });
  await core.waitStatus(agent.id, (x) => x.state === 'idle' && x.counts.turns === 1, 'turn done', 20000);
  const [sub] = await subs(core, agent.id);
  assert.equal(sub.title, 'Count files here');
  assert.equal(sub.state, 'done');
  assert.equal(sub.model, 'claude-haiku-4-5-20251001', 'M4: the model fake-claude wrote into meta.json');
  assert.ok(fs.existsSync(path.join(core.home, agent.sessionId, 'subagents', `agent-${sub.id}.meta.json`)));
});

test('a permission prompt from a subagent: askedBy + needsYou, cleared by approve and deny', async (t) => {
  const core = await startCore();
  t.after(() => core.dispose());
  const space = await core.space();
  const agent = await core.client.call('agents.create', { spaceId: space.id, name: 'ask', prompt: 'hello' });
  await core.waitStatus(agent.id, (x) => x.state === 'idle' && x.counts.turns === 1);
  const hook = (event, payload) => postHook(core, agent.id, event, payload);
  await hook('UserPromptSubmit', { prompt: 'go' });
  await hook('PreToolUse', { tool_name: 'Agent', tool_use_id: 't1', tool_input: { description: 'Delete temp files', subagent_type: 'general-purpose' } });
  await hook('SubagentStart', { agent_id: 's1', agent_type: 'general-purpose' });
  assert.equal(await hook('PermissionRequest', { agent_id: 's1', agent_type: 'general-purpose', tool_name: 'Bash', tool_input: { command: 'rm -rf tmp' } }), 200);
  let s = await core.waitStatus(agent.id, (x) => x.state === 'needs_you');
  assert.equal(s.askedBy, 's1');
  assert.equal(s.permission, true);
  assert.equal(s.message, 'Wants to use Bash: rm -rf tmp');
  let [sub] = await subs(core, agent.id);
  assert.deepEqual([sub.title, sub.needsYou, sub.tool, sub.detail], ['Delete temp files', true, 'Bash', 'rm -rf tmp']);

  await core.client.call('agents.approve', { id: agent.id });
  s = await core.status(agent.id);
  assert.equal(s.state, 'working');
  assert.equal(s.askedBy, undefined);
  [sub] = await subs(core, agent.id);
  assert.equal(sub.needsYou, false);
  assert.equal(sub.state, 'running');

  // Deny: the turn ends, and with it the foreground subagent.
  await hook('PermissionRequest', { agent_id: 's1', tool_name: 'Bash', tool_input: { command: 'rm -rf tmp' } });
  await core.waitStatus(agent.id, (x) => x.state === 'needs_you' && x.askedBy === 's1');
  await core.client.call('agents.deny', { id: agent.id });
  s = await core.status(agent.id);
  assert.equal(s.state, 'idle');
  [sub] = await subs(core, agent.id);
  assert.deepEqual([sub.state, sub.needsYou], ['stopped', false]);

  // A background subagent asks and is denied: the session stays working while it runs.
  await hook('UserPromptSubmit', { prompt: 'again' });
  await hook('SubagentStart', { agent_id: 's2', agent_type: 'Explore' });
  await hook('Stop', { background_tasks: [{ id: 's2', type: 'subagent', status: 'running', description: 'Scan the repo', agent_type: 'Explore' }] });
  s = await core.waitStatus(agent.id, (x) => x.detail === '1 subagent running');
  assert.equal(s.state, 'working');
  await hook('PermissionRequest', { agent_id: 's2', tool_name: 'WebFetch', tool_input: { url: 'https://example.com' } });
  await core.waitStatus(agent.id, (x) => x.state === 'needs_you' && x.askedBy === 's2');
  await core.client.call('agents.deny', { id: agent.id });
  s = await core.status(agent.id);
  assert.deepEqual([s.state, s.detail, s.subagents], ['working', '1 subagent running', { running: 1, total: 2 }]);
  const s2 = (await subs(core, agent.id)).find((x) => x.id === 's2');
  assert.deepEqual([s2.title, s2.state, s2.background, s2.needsYou], ['Scan the repo', 'running', true, false]);
  await hook('SubagentStop', { agent_id: 's2', last_assistant_message: 'Scanned.' });
  s = await core.waitStatus(agent.id, (x) => x.state === 'idle');
  assert.deepEqual(s.subagents, { running: 0, total: 2 });
});

test('restart, resume, remove: subagents survive (running -> stopped), seq continues, files go', async (t) => {
  const core = await startCore({ env: { CC_FAKE_SUBAGENT_MS: '60000' } });
  t.after(() => core.dispose());
  const space = await core.space();
  const agent = await core.client.call('agents.create', { spaceId: space.id, name: 'rs', prompt: 'subagents:2 bg' });
  await core.waitStatus(agent.id, (x) => x.detail === '2 subagents running', 'background subagents running', 20000);
  const beforeSeq = (await log(core, agent.id)).entries.slice(-1)[0].seq;
  // Windows stops the core with a hard kill: nothing may depend on shutdown() running.
  await core.stop('SIGKILL');

  const again = await startCore({ home: core.home, env: { CC_FAKE_SUBAGENT_MS: '60000' } });
  t.after(() => again.stop());
  let s = await again.status(agent.id);
  assert.equal(s.state, 'stopped');
  assert.deepEqual(s.subagents, { running: 0, total: 2 });
  const list = await subs(again, agent.id);
  assert.deepEqual(list.map((x) => [x.title, x.state]), [['Count files here', 'stopped'], ['Find token call sites', 'stopped']]);
  const kept = (await log(again, agent.id)).entries;
  assert.equal(kept[kept.length - 1].seq, beforeSeq, 'every line written before the kill is there');

  await again.client.call('agents.resume', { id: agent.id });
  await waitFor(async () => (await log(again, agent.id)).entries.some((e) => e.kind === 'session_start' && e.text === 'resume'), { what: 'resume line' });
  const after = (await log(again, agent.id)).entries;
  const resumed = after.find((e) => e.kind === 'session_start' && e.text === 'resume');
  assert.equal(resumed.seq, beforeSeq + 1, 'the same log goes on');
  s = await again.waitStatus(agent.id, (x) => x.state === 'idle');

  const dir = path.join(core.home, 'activity');
  assert.ok(fs.readdirSync(dir).some((f) => f.startsWith(agent.id)));
  await again.client.call('agents.remove', { id: agent.id });
  assert.deepEqual(fs.readdirSync(dir).filter((f) => f.startsWith(agent.id)), []);
  await assert.rejects(again.client.call('subagents.list', { agentId: agent.id }), (e) => e.code === 'not_found');
  await assert.rejects(again.client.call('activity.list', { agentId: agent.id }), (e) => e.code === 'not_found');
});

test('typed subagent lines work too, and activity.list pages with before', async (t) => {
  const core = await startCore();
  t.after(() => core.dispose());
  const space = await core.space();
  const agent = await core.client.call('agents.create', { spaceId: space.id, name: 'typed' });
  await core.waitStatus(agent.id, (x) => x.state === 'idle');
  await core.client.call('agents.send', { id: agent.id, text: 'subagents:3' });
  await core.waitStatus(agent.id, (x) => x.state === 'idle' && x.subagents && x.subagents.total === 3 && x.counts.turns === 1, 'three subagents', 20000);
  assert.deepEqual((await subs(core, agent.id)).map((x) => x.title), ['Count files here', 'Find token call sites', 'Plan the retry fix']);
  const all = (await log(core, agent.id, { limit: 1000 })).entries;
  const page = await log(core, agent.id, { limit: 5 });
  assert.deepEqual(page.entries, all.slice(-5));
  assert.equal(page.more, true);
  const older = await log(core, agent.id, { before: page.entries[0].seq, limit: 5 });
  assert.deepEqual(older.entries, all.slice(-10, -5));
});

/** A session with two running subagents, s1 and s2, whose screen shows a prompt without its header. */
async function twoAsking(t) {
  const core = await startCore();
  t.after(() => core.dispose());
  const space = await core.space();
  const agent = await core.client.call('agents.create', { spaceId: space.id, name: 'two', prompt: 'layout:bash-headerless' });
  await core.waitStatus(agent.id, (x) => x.state === 'needs_you' && x.prompt, 'the prompt is read');
  const hook = (event, payload) => postHook(core, agent.id, event, payload);
  await hook('PostToolUse', { tool_name: 'Bash', tool_input: { command: 'npm test' } });
  const ask = { s1: { agent_id: 's1', tool_name: 'Bash', tool_input: { command: 'node one.js' } }, s2: { agent_id: 's2', tool_name: 'Bash', tool_input: { command: 'node two.js' } } };
  await hook('SubagentStart', { agent_id: 's1', agent_type: 'cc-worker-1' });
  await hook('SubagentStart', { agent_id: 's2', agent_type: 'cc-docs' });
  await hook('PermissionRequest', ask.s1);
  return { core, id: agent.id, hook, ask };
}
const needs = async (core, id) => (await subs(core, id)).filter((x) => x.needsYou).map((x) => x.id);

test('two subagents ask at once: no guessed command, and the first one asked is the one shown', async (t) => {
  const { core, id, hook, ask } = await twoAsking(t);
  let s = await core.status(id);
  assert.equal(s.prompt && s.prompt.detail, 'node one.js', 'one waiting: the hook says what is asked');
  await hook('PermissionRequest', ask.s2);
  await core.waitStatus(id, (x) => !x.prompt, 'two waiting: the app must not guess which one is on screen');
  s = await core.status(id);
  assert.deepEqual([s.state, s.askedBy, s.message], ['needs_you', 's1', 'Wants to use Bash: node one.js']);
  assert.deepEqual(await needs(core, id), ['s1']);

  // The first is answered and its tool ran: the second is on screen now.
  await hook('PostToolUse', ask.s1);
  s = await core.waitStatus(id, (x) => x.state === 'needs_you' && x.askedBy === 's2');
  assert.equal(s.message, 'Wants to use Bash: node two.js');
  assert.equal(s.prompt && s.prompt.detail, 'node two.js');
  assert.deepEqual(await needs(core, id), ['s2']);
  await hook('PostToolUse', ask.s2);
  await core.waitStatus(id, (x) => x.state === 'working');
});

test('the first of two prompts is allowed in the app: Claude\'s notice brings up the second', async (t) => {
  const { core, id, hook, ask } = await twoAsking(t);
  await hook('PermissionRequest', ask.s2);
  await core.client.call('agents.approve', { id });
  assert.equal((await core.status(id)).state, 'working');
  await hook('Notification', { message: 'Claude needs your permission' });
  const s = await core.waitStatus(id, (x) => x.state === 'needs_you');
  assert.deepEqual([s.askedBy, s.message], ['s2', 'Wants to use Bash: node two.js']);
});

test('the first of two prompts is allowed in the app: the second comes up as soon as the first tool ran', async (t) => {
  const { core, id, hook, ask } = await twoAsking(t);
  await hook('PermissionRequest', ask.s2);
  await core.client.call('agents.approve', { id });
  await hook('PostToolUse', ask.s1);
  const s = await core.status(id);
  assert.deepEqual([s.state, s.askedBy, s.message], ['needs_you', 's2', 'Wants to use Bash: node two.js']);
});

test('a tool that ran beside a waiting prompt: Claude\'s notice brings the prompt back', async (t) => {
  const { core, id, hook, ask } = await twoAsking(t);
  await hook('PostToolUse', ask.s1);
  const read = (/** @type {string} */ file_path) => ({ tool_name: 'Read', tool_input: { file_path } });
  await hook('PermissionRequest', read('/outside/a.md'));
  await hook('PostToolUse', read('README.md'));
  await hook('Notification', { message: 'Claude needs your permission' });
  const s = await core.waitStatus(id, (x) => x.state === 'needs_you');
  assert.equal(s.message, 'Wants to use Read: /outside/a.md');
  // Answered: a late notice changes nothing.
  await hook('PostToolUse', read('/outside/a.md'));
  await hook('Notification', { message: 'Claude needs your permission' });
  assert.equal((await core.status(id)).state, 'working');
});
