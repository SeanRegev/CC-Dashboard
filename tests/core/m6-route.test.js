'use strict';
// Contract v6 groundwork (lead): subagents.transcript is routed (track A fills it in and extends this test).
const test = require('node:test');
const assert = require('node:assert/strict');
const { startCore, tempHome, rmrf } = require('./helpers');

test('subagents.transcript: unknown agent or subagent → not_found', async (t) => {
  const dir = tempHome();
  const core = await startCore();
  t.after(async () => { await core.dispose(); rmrf(dir); });
  await assert.rejects(core.client.call('subagents.transcript', { agentId: 'nobody', subagentId: 'x' }), (e) => e.code === 'not_found');
  await assert.rejects(core.client.call('subagents.transcript', { agentId: 'ext:nope', subagentId: 'x' }), (e) => e.code === 'not_found');
  const space = await core.client.call('spaces.add', { path: dir });
  const agent = await core.client.call('agents.create', { spaceId: space.id, name: 'a' });
  await assert.rejects(core.client.call('subagents.transcript', { agentId: agent.id, subagentId: 'x' }), (e) => e.code === 'not_found');
});

test('subagents.transcript: a known subagent with no file yet answers an empty page; bad params are bad_request', async (t) => {
  const core = await startCore();
  t.after(() => core.dispose());
  const space = await core.space();
  const agent = await core.client.call('agents.create', { spaceId: space.id, name: 'r', prompt: 'subagents:1' });
  await core.waitStatus(agent.id, (x) => x.state === 'idle' && x.counts.turns === 1, 'turn done', 20000);
  const [sub] = await core.client.call('subagents.list', { agentId: agent.id });
  const page = await core.client.call('subagents.transcript', { agentId: agent.id, subagentId: sub.id, before: 1 });
  assert.deepEqual(page, { lines: [], more: false });
  await assert.rejects(core.client.call('subagents.transcript', { agentId: agent.id, subagentId: sub.id, limit: 1.5 }), (e) => e.code === 'bad_request');
});
