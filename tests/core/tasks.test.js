'use strict';
// Track B (M5): tasks end to end with a real core and fake Claude (tests/fake-claude.js "Tasks" block).
const test = require('node:test');
const assert = require('node:assert/strict');
const { startCore, waitFor } = require('./helpers');

/** Rows without worktrees, so these tests do not depend on track A. */
const ROWS = [1, 2, 3, 4, 5].map((i) => ({ model: i < 3 ? 'haiku' : i < 4 ? 'sonnet' : 'opus', effort: 'low', worktree: false, reviewer: '' }));

/** @param {any} core */
async function setupSpace(core, settings = {}) {
  const space = await core.space();
  await core.client.call('spaces.update', { id: space.id, settings: { difficulty: ROWS, ...settings } });
  return space;
}

/** @param {any} core @param {string} id @param {(t: any) => boolean} pred */
function waitTask(core, id, pred, what = 'task', timeout = 15000) {
  return waitFor(async () => {
    const t = (await core.client.call('tasks.list', {})).find((/** @type {any} */ x) => x.id === id);
    return t && pred(t) ? t : null;
  }, { what: `${id} ${what}`, timeout });
}

test('a task runs on a new Worker, says DONE, passes the gate (stub) and is ready', async (t) => {
  const core = await startCore();
  t.after(() => core.dispose());
  const seen = core.collect('task.changed');
  const space = await setupSpace(core);
  const task = await core.client.call('tasks.create', { spaceId: space.id, title: 'Rename the helper', body: 'In utils.js.', difficulty: 2 });
  assert.equal(task.state, 'queued');
  const ready = await waitTask(core, task.id, (x) => x.state === 'ready', 'ready');
  assert.equal(ready.summary, 'finished attempt 1');
  assert.equal(ready.review.verdict, 'pass');
  const rows = await core.client.call('agents.list');
  const row = rows.find((/** @type {any} */ r) => r.agent.id === ready.agentId);
  assert.equal(row.agent.model, 'haiku');
  assert.equal(row.agent.role.id, 'worker');
  assert.match(row.agent.prompt, /^Task: Rename the helper/);
  assert.equal(row.status.taskId, task.id);
  const states = seen.filter((e) => e.task.id === task.id).map((e) => e.task.state).filter((s, i, a) => s !== a[i - 1]);
  assert.deepEqual(states, ['queued', 'running', 'review', 'ready']);
});

test('an idle agent of the space gets the task typed in; cancel a running task stops its agent', async (t) => {
  const core = await startCore();
  t.after(() => core.dispose());
  const space = await setupSpace(core);
  const agent = await core.client.call('agents.create', { spaceId: space.id, name: 'helper', model: 'sonnet' });
  await core.waitStatus(agent.id, (s) => s.state === 'idle', 'idle');
  const task = await core.client.call('tasks.create', { spaceId: space.id, title: 'Tidy imports', difficulty: 3 });
  const ready = await waitTask(core, task.id, (x) => x.state === 'ready', 'ready');
  assert.equal(ready.agentId, agent.id);
  assert.match(await core.replay(agent.id), /GOT: Task: Tidy imports/);
  // A task that never ends its turn, then cancelled.
  const hang = await core.client.call('tasks.create', { spaceId: space.id, title: 'Hang task:hang', difficulty: 1 });
  const running = await waitTask(core, hang.id, (x) => x.state === 'running', 'running');
  assert.notEqual(running.agentId, agent.id); // the helper holds the ready task
  await core.waitStatus(running.agentId, (s) => s.state === 'working', 'working');
  const cancelled = await core.client.call('tasks.cancel', { id: hang.id });
  assert.equal(cancelled.state, 'cancelled');
  await core.waitStatus(running.agentId, (s) => s.state === 'stopped' && !s.running, 'stopped');
  const after = await waitTask(core, hang.id, (x) => x.state === 'cancelled');
  assert.equal(after.error, undefined);
  assert.equal((await core.status(running.agentId)).taskId, undefined);
  await assert.rejects(core.client.call('tasks.update', { id: hang.id, title: 'x' }), (e) => e.code === 'not_ready');
  await assert.rejects(core.client.call('tasks.merge', { id: hang.id }), (e) => e.code === 'not_ready');
});

test('an agent that exits fails its task; retry resumes it, sends the notes, and the task gets ready', async (t) => {
  const core = await startCore();
  t.after(() => core.dispose());
  const space = await setupSpace(core);
  const task = await core.client.call('tasks.create', { spaceId: space.id, title: 'Crash', body: 'task:exit', difficulty: 1 });
  const failed = await waitTask(core, task.id, (x) => x.state === 'failed', 'failed');
  assert.equal(failed.error, 'its agent exited');
  const retried = await core.client.call('tasks.retry', { id: task.id, notes: 'Try again, carefully.' });
  assert.equal(retried.state, 'running');
  assert.equal(retried.attempts, 2);
  const ready = await waitTask(core, task.id, (x) => x.state === 'ready', 'ready');
  assert.equal(ready.agentId, failed.agentId);
  assert.match(await core.replay(failed.agentId), /GOT: .*Try again, carefully\./);
});

test('tasks persist across a core restart; a running task keeps its agent', async (t) => {
  let core = await startCore();
  const home = core.home;
  t.after(() => core.dispose());
  const space = await setupSpace(core, { maxAgents: 1 });
  const a = await core.client.call('tasks.create', { spaceId: space.id, title: 'Long task:hang', difficulty: 1 });
  const b = await core.client.call('tasks.create', { spaceId: space.id, title: 'Next', difficulty: 1 });
  const running = await waitTask(core, a.id, (x) => x.state === 'running', 'running');
  await waitTask(core, b.id, (x) => x.waitingFor === "the space's agent limit (1)", 'waiting');
  await core.stop();
  core = await startCore({ home });
  const list = await core.client.call('tasks.list', { spaceId: space.id });
  assert.deepEqual(list.map((/** @type {any} */ x) => x.id), [a.id, b.id]);
  assert.equal(list[0].state, 'running');
  assert.equal(list[0].agentId, running.agentId);
  assert.equal(list[1].state, 'queued');
});
