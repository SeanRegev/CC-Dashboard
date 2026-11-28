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
