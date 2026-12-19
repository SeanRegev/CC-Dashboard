'use strict';
// Track B (M5): the task queue and state machine (orchestrate/tasks.js) on a stand-in core: no processes.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { EventEmitter } = require('events');
const { Tasks, lastAssistantText } = require('../../packages/core/src/orchestrate/tasks');
const { RpcError } = require('../../packages/core/src/errors');
const { tempHome, rmrf } = require('./helpers');

const tick = () => new Promise((r) => setImmediate(r));
const settle = async () => { for (let i = 0; i < 5; i++) await tick(); };

/** The parts of Core that Tasks uses. */
class FakeCore extends EventEmitter {
  constructor(home) {
    super();
    this.home = home;
    this.spaces = new Map([['s', { id: 's', path: home, name: 's' }]]);
    /** @type {Map<string, any>} */ this.agents = new Map();
    /** @type {Map<string, any>} */ this.status = new Map();
    /** @type {Map<string, any>} */ this.terms = new Map();
    this.restartPending = new Set();
    this.usage = { limits: { updatedAt: 0 } };
    this.statusline = { usageGet: () => this.usage };
    /** @type {any[]} */ this.reviews = [];
    this.review = { review: (t, done) => this.reviews.push({ task: t, done }) };
    /** @type {any} */ this.mergeError = null;
    this.worktrees = { merge: async (p) => { if (this.mergeError) throw this.mergeError; return { ok: true, commit: 'abc', p }; } };
    /** @type {any[]} */ this.created = [];
    /** @type {any[]} */ this.sent = [];
    /** @type {string[]} */ this.stopped = [];
    /** @type {string[]} */ this.resumed = [];
    /** @type {any[]} */ this.events = [];
    this.n = 0;
  }
  broadcast(event, data) { this.events.push([event, data]); this.emit('broadcast', event, data); }
  update(id, fn) {
    const before = this.status.get(id);
    if (!before) return null;
    const out = fn(before, {});
    if (!out) return before;
    this.status.set(id, out.status);
    this.broadcast('agent.status', out.status);
    return out.status;
  }
  addAgent(id, { model = '', role = 'worker', state = 'idle', live = true, ...more } = {}) {
    this.agents.set(id, { id, spaceId: 's', model, role: { id: role }, ...more });
    this.status.set(id, { agentId: id, state });
    this.terms.set(id, { running: live });
  }
  setState(id, state) { this.update(id, (s) => ({ status: { ...s, state } })); }
  agentsCreate(p) {
    if (p.worktree && this.noWorktrees) throw new RpcError('not_implemented', 'worktrees are not built yet');
    const id = `w${++this.n}`;
    this.created.push(p);
    this.addAgent(id, { model: p.model, role: p.role.id, state: 'starting', ...(p.provider ? { provider: p.provider } : {}) });
    return this.agents.get(id);
  }
  agentsSend(p) { this.sent.push(p); }
  agentsStop(p) { this.stopped.push(p.id); this.terms.get(p.id).running = false; this.setState(p.id, 'stopped'); }
  agentsResume(p) { this.resumed.push(p.id); this.terms.get(p.id).running = true; this.setState(p.id, 'starting'); }
  /** The agent ends a turn: Stop hook (as core.handleHook calls it), then idle. */
  turn(id, text) {
    this.tasksRef.onHook(id, 'Stop', { last_assistant_message: text });
    this.setState(id, 'idle');
  }
  taskEvents() { return this.events.filter((e) => e[0] === 'task.changed').map((e) => e[1].task); }
}

/** @param {import('node:test').TestContext} t */
function setup(t, prep) {
  const home = tempHome();
  const core = new FakeCore(home);
  if (prep) prep(core);
  const tasks = new Tasks(/** @type {any} */ (core), { tickMs: 60_000 });
  core.tasksRef = tasks;
  tasks.start();
  t.after(() => { tasks.shutdown(); rmrf(home); });
  return { core, tasks, home };
}

const rowsNoWorktree = [1, 2, 3, 4, 5].map((i) => ({ model: i < 3 ? 'haiku' : i < 4 ? 'sonnet' : 'opus', effort: 'low', worktree: false, reviewer: '' }));

test('create validates; a task starts a Worker on the row model with the prompt; DONE + idle → review → ready', async (t) => {
  const { core, tasks } = setup(t);
  assert.throws(() => tasks.create({ spaceId: 'nope', title: 'x' }), (e) => e.code === 'not_found');
  for (const bad of [{ title: '' }, { title: 3 }, { title: 'x'.repeat(121) }, { title: 'x', difficulty: 0 }, { title: 'x', difficulty: 2.5 },
    { title: 'x', role: 'boss' }, { title: 'x', body: 5 }]) {
    assert.throws(() => tasks.create({ spaceId: 's', ...bad }), (e) => e.code === 'bad_request', JSON.stringify(bad));
  }
  const made = tasks.create({ spaceId: 's', title: '  Fix   the login ', body: 'Use OAuth.', difficulty: 4 });
  assert.equal(made.title, 'Fix the login');
  assert.equal(made.state, 'queued');
  assert.equal(made.attempts, 1);
  await settle();
  assert.equal(core.created.length, 1);
  const c = core.created[0];
  assert.equal(c.model, 'opus');
  assert.equal(c.effort, 'medium');
  assert.equal(c.worktree, true);
  assert.deepEqual(c.role, { id: 'worker' });
  assert.match(c.prompt, /^Task: Fix the login\n\nUse OAuth\.\n\nWhen you are done, reply with a line starting DONE:/);
  let task = tasks.list({})[0];
  assert.equal(task.state, 'running');
  assert.equal(task.agentId, 'w1');
  assert.equal(core.status.get('w1').taskId, task.id);
  // A turn without DONE: still running.
  core.turn('w1', 'Which OAuth provider?');
  assert.equal(tasks.list({})[0].state, 'running');
  // DONE, but background subagents still run (working): not yet; then idle.
  tasks.onHook('w1', 'Stop', { last_assistant_message: 'All good.\nDONE: switched to OAuth' });
  core.setState('w1', 'working');
  assert.equal(tasks.list({})[0].state, 'running');
  tasks.onHook('w1', 'UserPromptSubmit', { prompt: '<task-notification>\n<task-id>a1</task-id>' });
  tasks.onHook('w1', 'UserPromptSubmit', { prompt: 'Another Claude session sent a message:\n<agent-message from="a1">\n[Subagent hand-back] The text below is the final report of a subagent.\n  all good\n</agent-message>' });
  core.setState('w1', 'idle');
  task = tasks.list({})[0];
  assert.equal(task.state, 'review');
  assert.equal(task.summary, 'switched to OAuth');
  assert.equal(core.reviews.length, 1);
  core.reviews[0].done({ verdict: 'pass', notes: 'fine', tests: { command: 'npm test', code: 0, tail: 'ok' } });
  task = tasks.list({})[0];
  assert.equal(task.state, 'ready');
  assert.deepEqual(task.review, { verdict: 'pass', notes: 'fine', tests: { command: 'npm test', code: 0, tail: 'ok' } });
  assert.deepEqual(core.taskEvents().map((x) => x.state).filter((s, i, a) => s !== a[i - 1]), ['queued', 'running', 'review', 'ready']);
  // A late second answer of the gate changes nothing.
  core.reviews[0].done({ verdict: 'fail', notes: 'late' });
  assert.equal(tasks.list({})[0].state, 'ready');
});

test('a review left to the user: ready, and the task says so', async (t) => {
  const { core, tasks } = setup(t, (c) => c.spaces.get('s').settings = { difficulty: rowsNoWorktree });
  tasks.create({ spaceId: 's', title: 'A' });
  await settle();
  core.turn('w1', 'DONE: a');
  core.reviews[0].done({ verdict: 'pass', notes: 'n', human: true });
  assert.equal(tasks.list({})[0].state, 'ready');
  assert.deepEqual(tasks.list({})[0].review, { verdict: 'pass', notes: 'n', human: true });
});

test('a user prompt clears an earlier DONE line', async (t) => {
  const { core, tasks } = setup(t, (c) => c.spaces.get('s').settings = { difficulty: rowsNoWorktree });
  tasks.create({ spaceId: 's', title: 'A' });
  await settle();
  tasks.onHook('w1', 'Stop', { last_assistant_message: 'DONE: x' });
  core.setState('w1', 'working');
  tasks.onHook('w1', 'UserPromptSubmit', { prompt: 'actually, also do y' });
  core.setState('w1', 'idle');
  assert.equal(tasks.list({})[0].state, 'running');
});

test('queue: oldest first, maxAgents room, waitingFor; a finished task makes room', async (t) => {
  const { core, tasks } = setup(t, (c) => c.spaces.get('s').settings = { maxAgents: 2, difficulty: rowsNoWorktree });
  const a = tasks.create({ spaceId: 's', title: 'A', difficulty: 1 });
  const b = tasks.create({ spaceId: 's', title: 'B', difficulty: 1 });
  const c = tasks.create({ spaceId: 's', title: 'C', difficulty: 1 });
  await settle();
  const by = () => Object.fromEntries(tasks.list({}).map((x) => [x.title, x]));
  assert.equal(by().A.state, 'running');
  assert.equal(by().B.state, 'running');
  assert.equal(by().C.state, 'queued');
  assert.equal(by().C.waitingFor, "the space's agent limit (2)");
  assert.deepEqual(core.created.map((x) => x.name), ['A', 'B']);
  // A finishes and passes: C starts. A's agent is parked on a ready task, so C gets a new agent.
  core.turn(by().A.agentId, 'DONE: a');
  core.reviews[0].done({ verdict: 'pass', notes: '' });
  await settle();
  assert.equal(by().C.state, 'running');
  assert.equal(by().C.waitingFor, undefined);
  assert.equal(by().C.agentId, 'w3');
  void a; void b; void c;
});

test('reuse: an idle agent of the space takes the task by agents.send; a merged task frees its agent', async (t) => {
  const { core, tasks } = setup(t, (c) => c.addAgent('main', { model: 'sonnet', role: 'main' }));
  const x = tasks.create({ spaceId: 's', title: 'X', difficulty: 3 });
  await settle();
  assert.equal(core.created.length, 0);
  assert.equal(core.sent.length, 1);
  assert.equal(core.sent[0].id, 'main');
  assert.match(core.sent[0].text, /^Task: X/);
  core.turn('main', 'DONE: x');
  core.reviews[0].done({ verdict: 'pass', notes: '' });
  assert.equal(core.status.get('main').taskId, x.id);
  // The next task can't reuse it while it holds X (ready): a new Worker.
  tasks.create({ spaceId: 's', title: 'Y', difficulty: 3 });
  await settle();
  assert.equal(core.created.length, 1);
  const merged = await tasks.merge({ id: x.id, strategy: 'squash' });
  assert.equal(merged.state, 'merged');
  assert.equal(core.status.get('main').taskId, undefined);
  tasks.create({ spaceId: 's', title: 'Z', difficulty: 2 });
  await settle();
  // Z (haiku row) could reuse main (sonnet) only if no new agent could start: it can, so a new one.
  assert.equal(core.created.length, 2);
  assert.equal(core.created[1].model, 'haiku');
});

test('a stronger idle agent takes an easier task when reviews fill the space', async (t) => {
  const { core, tasks } = setup(t, (c) => {
    c.spaces.get('s').settings = { maxAgents: 1, difficulty: rowsNoWorktree };
  });
  tasks.create({ spaceId: 's', title: 'A', difficulty: 1 });
  await settle();
  core.turn('w1', 'DONE: a'); // A in review: the space is full
  core.addAgent('big', { model: 'opus' });
  tasks.create({ spaceId: 's', title: 'B', difficulty: 1 });
  await settle();
  const b = tasks.list({}).find((x) => x.title === 'B');
  assert.equal(b.state, 'running');
  assert.equal(b.agentId, 'big');
});

test('usage pause: no task starts at 90% of the 5-hour limit; it starts when usage drops', async (t) => {
  const { core, tasks } = setup(t, (c) => {
    c.spaces.get('s').settings = { difficulty: rowsNoWorktree };
    c.usage = { limits: { fiveHour: { usedPct: 93, resetsAt: Date.now() + 3600_000 }, updatedAt: Date.now() } };
  });
  tasks.create({ spaceId: 's', title: 'A' });
  tasks.create({ spaceId: 's', title: 'B' });
  await settle();
  assert.deepEqual(tasks.list({}).map((x) => [x.state, x.waitingFor]), [['queued', 'the usage limit (5h 93%)'], ['queued', 'the usage limit (5h 93%)']]);
  assert.equal(core.created.length, 0);
  core.usage = { limits: { fiveHour: { usedPct: 40, resetsAt: Date.now() + 3600_000 }, updatedAt: Date.now() } };
  core.broadcast('usage.changed', { usage: core.usage });
  await settle();
  assert.deepEqual(tasks.list({}).map((x) => x.state), ['running', 'running']);
});

const READY = { claude: { ok: true, why: '' }, codex: { ok: true, why: '' } };
const limits = (pct) => ({ fiveHour: { usedPct: pct, resetsAt: Date.now() + 3600_000 }, updatedAt: Date.now() });

test('Codex in the table: the cheaper tool gets the task, the task says why, and each checked attempt is recorded', async (t) => {
  const { core, tasks, home } = setup(t, (c) => { c.toolState = { get: () => READY }; c.usage = { limits: limits(30), codexLimits: limits(20) }; });
  tasks.create({ spaceId: 's', title: 'A' });
  await settle();
  const c = core.created[0];
  assert.deepEqual([c.provider, c.model, c.effort, c.mode, c.worktree], ['codex', 'gpt-6.2-sol', 'medium', 'acceptEdits', true]);
  assert.equal(tasks.list({})[0].picked.why, 'Codex: score 3.1, Claude 5.0');
  core.usage = { limits: limits(30), codexLimits: limits(23) };
  core.turn('w1', 'DONE: ok');
  core.reviews[0].done({ verdict: 'fail', notes: 'no', tests: { command: 'x', code: 1, tail: '' } });
  const row = JSON.parse(fs.readFileSync(path.join(home, 'results.jsonl'), 'utf8'));
  assert.deepEqual([row.difficulty, row.tool, row.model, row.attempt, row.passed, row.usedPct], [3, 'codex', 'gpt-6.2-sol', 1, false, [20, 23]]);
  // Nobody checked this one: it counts neither way.
  tasks.create({ spaceId: 's', title: 'B', difficulty: 5 });
  await settle();
  assert.deepEqual([core.created[1].provider, core.created[1].model], [undefined, 'opus']);
  core.turn('w2', 'DONE: ok');
  core.reviews[1].done({ verdict: 'pass', notes: '', human: true });
  assert.equal(JSON.parse(fs.readFileSync(path.join(home, 'results.jsonl'), 'utf8').trim().split('\n')[1]).passed, null);
});

test('a full Claude plan holds only the tasks that need Claude; an idle Codex agent takes a task for its own model', async (t) => {
  const { core, tasks } = setup(t, (c) => {
    c.toolState = { get: () => READY };
    c.usage = { limits: limits(95), codexLimits: limits(20) };
    c.addAgent('sol', { provider: 'codex', model: 'gpt-6.2-sol' });
    c.addAgent('helper', { provider: 'codex', model: 'gpt-6-luna', createdBy: 'boss' });
  });
  tasks.create({ spaceId: 's', title: 'Hard', difficulty: 5 });
  tasks.create({ spaceId: 's', title: 'Normal', difficulty: 3 });
  tasks.create({ spaceId: 's', title: 'Small', difficulty: 2 });
  await settle();
  assert.deepEqual(tasks.list({}).map((x) => [x.state, x.waitingFor, x.agentId]), [
    ['queued', 'the usage limit (5h 95%)', undefined], ['running', undefined, 'sol'], ['running', undefined, 'w1']], "another agent's helper is left alone");
  assert.equal(core.created[0].model, 'gpt-6-luna');
});

test('the tools are still being checked: the task waits for it', async (t) => {
  let state = null;
  const { core, tasks } = setup(t, (c) => { c.toolState = { get: () => state }; });
  tasks.create({ spaceId: 's', title: 'A' });
  await settle();
  assert.deepEqual(tasks.list({}).map((x) => [x.state, x.waitingFor]), [['queued', 'a check of your tools']]);
  state = READY;
  tasks.scheduleSoon();
  await settle();
  assert.equal(core.created.length, 1);
});

test('failures: agent exits, is stopped, is removed, or cannot start; a restart is not a failure', async (t) => {
  const { core, tasks } = setup(t, (c) => { c.spaces.get('s').settings = { maxAgents: 9, difficulty: rowsNoWorktree }; });
  for (const title of ['exit', 'stop', 'remove', 'restart']) tasks.create({ spaceId: 's', title });
  await settle();
  const by = () => Object.fromEntries(tasks.list({}).map((x) => [x.title, x]));
  core.setState(by().exit.agentId, 'exited');
  core.setState(by().stop.agentId, 'stopped');
  tasks.onAgentRemoved(by().remove.agentId);
  core.restartPending.add(by().restart.agentId);
  core.setState(by().restart.agentId, 'stopped');
  assert.equal(by().exit.state, 'failed');
  assert.equal(by().exit.error, 'its agent exited');
  assert.equal(by().stop.error, 'its agent was stopped');
  assert.equal(by().remove.state, 'failed');
  assert.equal(by().remove.agentId, undefined);
  assert.equal(by().restart.state, 'running');
  core.noWorktrees = true;
  tasks.create({ spaceId: 's', title: 'wt', difficulty: 4 }); // default table: worktree true → not built yet
  core.spaces.get('s').settings = { maxAgents: 9 };
  await settle();
  assert.equal(by().wt.state, 'failed');
  assert.match(by().wt.error, /could not start an agent: worktrees are not built yet/);
});

test('update only while queued; cancel queued and running (its agent is stopped, not failed)', async (t) => {
  const { core, tasks } = setup(t, (c) => {
    c.spaces.get('s').settings = { maxAgents: 1, difficulty: rowsNoWorktree };
  });
  const a = tasks.create({ spaceId: 's', title: 'A' });
  const b = tasks.create({ spaceId: 's', title: 'B' });
  await settle();
  assert.throws(() => tasks.update({ id: a.id, title: 'A2' }), (e) => e.code === 'not_ready');
  assert.throws(() => tasks.update({ id: 'nope' }), (e) => e.code === 'not_found');
  const b2 = tasks.update({ id: b.id, title: 'B2', body: 'more', difficulty: 2, role: 'docs' });
  assert.deepEqual([b2.title, b2.body, b2.difficulty, b2.role], ['B2', 'more', 2, 'docs']);
  assert.equal(tasks.update({ id: b.id, role: null }).role, undefined);
  assert.throws(() => tasks.update({ id: b.id, title: '' }), (e) => e.code === 'bad_request');
  const agentId = tasks.list({})[0].agentId;
  const ca = tasks.cancel({ id: a.id });
  assert.equal(ca.state, 'cancelled');
  assert.deepEqual(core.stopped, [agentId]);
  assert.equal(core.status.get(agentId).taskId, undefined);
  assert.throws(() => tasks.cancel({ id: a.id }), (e) => e.code === 'not_ready');
  await settle();
  // B starts in the room A left.
  assert.equal(tasks.list({}).find((x) => x.id === b.id).state, 'running');
});

test('retry: notes (default: the review notes) to the same agent; resumed first when its process is gone', async (t) => {
  const { core, tasks } = setup(t, (c) => { c.spaces.get('s').settings = { difficulty: rowsNoWorktree }; });
  const a = tasks.create({ spaceId: 's', title: 'A' });
  await settle();
  assert.throws(() => tasks.retry({ id: a.id }), (e) => e.code === 'not_ready');
  core.turn('w1', 'DONE: a');
  core.reviews[0].done({ verdict: 'fail', notes: 'add a test' });
  let task = tasks.list({})[0];
  assert.equal(task.state, 'failed');
  assert.equal(task.error, 'the review failed');
  task = tasks.retry({ id: a.id });
  assert.equal(task.state, 'running');
  assert.equal(task.attempts, 2);
  assert.equal(task.review, undefined);
  assert.match(core.sent.at(-1).text, /"A" needs another pass\.\n\nadd a test\n\nWhen you are done/);
  core.turn('w1', 'DONE: with a test');
  assert.equal(tasks.list({})[0].state, 'review');
  assert.equal(core.reviews.length, 2);
  // Agent exits during the next attempt: retry resumes it and sends once it is idle.
  core.reviews[1].done({ verdict: 'fail', notes: 'still no test' });
  tasks.retry({ id: a.id, notes: 'really add it' });
  core.terms.get('w1').running = false;
  core.setState('w1', 'exited');
  assert.equal(tasks.list({})[0].state, 'failed');
  const sentBefore = core.sent.length;
  tasks.retry({ id: a.id });
  assert.deepEqual(core.resumed, ['w1']);
  assert.equal(core.sent.length, sentBefore);
  core.setState('w1', 'idle'); // SessionStart after the resume
  assert.equal(core.sent.length, sentBefore + 1);
  assert.match(core.sent.at(-1).text, /its agent exited/);
  assert.equal(tasks.list({})[0].attempts, 4);
  // No agent any more: back to the queue, the notes go into the new agent's first prompt.
  tasks.onAgentRemoved('w1');
  tasks.retry({ id: a.id, notes: 'start over' });
  await settle();
  task = tasks.list({})[0];
  assert.equal(task.state, 'running');
  assert.equal(task.agentId, 'w2');
  assert.match(core.created.at(-1).prompt, /Notes from the last attempt:\nstart over/);
});

test('merge: ready only; errors leave it ready with error', async (t) => {
  const { core, tasks } = setup(t, (c) => { c.spaces.get('s').settings = { difficulty: rowsNoWorktree }; });
  const a = tasks.create({ spaceId: 's', title: 'A' });
  await assert.rejects(tasks.merge({ id: a.id }), (e) => e.code === 'not_ready');
  await settle();
  core.turn('w1', 'DONE: a');
  core.reviews[0].done({ verdict: 'pass', notes: '' });
  core.mergeError = new RpcError('conflict', 'merge conflict in app.js');
  await assert.rejects(tasks.merge({ id: a.id }), (e) => e.code === 'conflict');
  let task = tasks.list({})[0];
  assert.equal(task.state, 'ready');
  assert.equal(task.error, 'merge conflict in app.js');
  core.mergeError = null;
  task = await tasks.merge({ id: a.id });
  assert.equal(task.state, 'merged');
  assert.equal(task.error, undefined);
});

test('persistence: tasks.json; on start a running task without its agent is queued again, review re-runs the gate', async (t) => {
  const home = tempHome();
  t.after(() => rmrf(home));
  const file = path.join(home, 'tasks.json');
  const now = Date.now();
  const saved = { version: 1, tasks: [
    { id: 't1', spaceId: 's', title: 'gone', body: '', difficulty: 1, state: 'running', agentId: 'ghost', attempts: 1, createdAt: now, updatedAt: now },
    { id: 't2', spaceId: 's', title: 'kept', body: '', difficulty: 1, state: 'running', agentId: 'here', attempts: 1, createdAt: now + 1, updatedAt: now },
    { id: 't3', spaceId: 's', title: 'rev', body: '', difficulty: 1, state: 'review', agentId: 'here2', attempts: 1, createdAt: now + 2, updatedAt: now },
    { id: 'bad', spaceId: 's', state: 'weird' },
  ], notes: { t1: 'old notes' } };
  fs.writeFileSync(file, JSON.stringify(saved));
  const core = new FakeCore(home);
  core.spaces.get('s').settings = { maxAgents: 1, difficulty: rowsNoWorktree };
  core.addAgent('here', { state: 'stopped', live: false });
  core.addAgent('here2', { state: 'idle' });
  core.usage = { limits: { fiveHour: { usedPct: 95, resetsAt: 0 }, updatedAt: 1 } }; // hold the queue
  const tasks = new Tasks(/** @type {any} */ (core), { tickMs: 60_000 });
  core.tasksRef = tasks;
  tasks.start();
  t.after(() => tasks.shutdown());
  await settle();
  const by = Object.fromEntries(tasks.list({}).map((x) => [x.id, x]));
  assert.deepEqual(Object.keys(by), ['t1', 't2', 't3']);
  assert.equal(by.t1.state, 'queued');
  assert.equal(by.t1.agentId, undefined);
  assert.equal(by.t2.state, 'running');
  assert.equal(core.reviews.length, 1);
  assert.equal(core.reviews[0].task.id, 't3');
  const disk = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(disk.tasks.find((x) => x.id === 't1').state, 'queued');
  assert.equal(disk.notes.t1, 'old notes');
  // An edit is saved (debounced) and flushed on shutdown.
  tasks.update({ id: 't1', title: 'renamed' });
  tasks.shutdown();
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).tasks.find((x) => x.id === 't1').title, 'renamed');
});

test('lastAssistantText reads the transcript tail (fallback when Stop has no last_assistant_message)', async (t) => {
  const home = tempHome();
  t.after(() => rmrf(home));
  const file = path.join(home, 't.jsonl');
  fs.writeFileSync(file, [
    { type: 'assistant', message: { content: [{ type: 'text', text: 'old' }] } },
    { type: 'user', message: { content: 'hi' } },
    { type: 'assistant', message: { content: [{ type: 'text', text: 'Fixed.' }, { type: 'tool_use', name: 'Edit' }, { type: 'text', text: 'DONE: fixed' }] } },
    { type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Bash' }] } },
  ].map((x) => JSON.stringify(x)).join('\n') + '\n{torn');
  assert.equal(lastAssistantText(file), 'Fixed.\nDONE: fixed');
  assert.equal(lastAssistantText(path.join(home, 'missing.jsonl')), '');
  const { core, tasks } = setup(t, (c) => { c.spaces.get('s').settings = { difficulty: rowsNoWorktree }; });
  tasks.create({ spaceId: 's', title: 'A' });
  await settle();
  tasks.onHook('w1', 'Stop', { transcript_path: file });
  core.setState('w1', 'idle');
  assert.equal(tasks.list({})[0].summary, 'fixed');
});
