// @ts-check
'use strict';
// Agents started by agents: how the app names them and Helmio's own tools.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { pathToFileURL } = require('url');
const load = () => import(pathToFileURL(path.join(__dirname, '..', '..', 'packages', 'app', 'src', 'renderer', 'logic.js')).href);

test('tool names: Helmio\'s own tools in words, other MCP tools as server · tool', async () => {
  const { toolLabel, describeActivity } = await load();
  assert.equal(toolLabel('mcp__helmio__create_agent'), 'Start an agent');
  assert.equal(toolLabel('mcp__github__create_issue'), 'github · create_issue');
  assert.equal(toolLabel('Bash'), 'Bash');
  assert.equal(toolLabel(''), 'Tool');
  assert.equal(describeActivity({ state: 'working', tool: 'mcp__helmio__get_result' }), 'Waiting for its agent');
  assert.equal(describeActivity({ state: 'working', tool: 'Bash', detail: 'ls' }), 'Bash · ls');
});

test('creatorOf: only an agent that is still there', async () => {
  const { creatorOf } = await load();
  const entries = new Map([['boss', { agent: { id: 'boss', name: 'Boss' } }]]);
  assert.equal(creatorOf(entries, { createdBy: 'boss' }).name, 'Boss');
  for (const a of [{}, { createdBy: '' }, { createdBy: 'gone' }]) assert.equal(creatorOf(entries, a), null);
});
