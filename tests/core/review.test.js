'use strict';
// Track C (M5): the review gate end to end, with real git repos in temp dirs and the fake Claude
// (tests/fake-claude.js "Review gate" block: write:<file>, review:fail|failonce|hang|...).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { startCore, tempHome, rmrf, waitFor } = require('./helpers');

/** ◆1: own worktree, no reviewer (tests only). ◆2: worktree + Haiku reviewer. ◆3: no worktree. */
const ROWS = [
  { model: 'haiku', effort: 'low', worktree: true, reviewer: '' },
  { model: 'haiku', effort: 'low', worktree: true, reviewer: 'haiku' },
  { model: 'sonnet', effort: 'low', worktree: false, reviewer: 'sonnet' },
  { model: 'opus', effort: 'low', worktree: true, reviewer: 'sonnet' },
  { model: 'opus', effort: 'low', worktree: true, reviewer: 'opus' },
];

// check.js passes once fixed.txt exists; hang.js writes its pid to the file named and never ends.
const CHECK = "const fs = require('fs');\nconsole.log('line one');\nif (fs.existsSync('fixed.txt')) { console.log('all good'); process.exit(0); }\nconsole.log('boom: fixed.txt is missing');\nprocess.exit(2);\n";
const HANG = "require('fs').writeFileSync(process.argv[2], String(process.pid));\nconsole.log('hanging');\nsetInterval(() => {}, 1000);\n";

function sh(cwd, ...args) {
  return execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@t', ...args], { cwd, encoding: 'utf8', windowsHide: true }).trim();
}

function makeRepo() {
  const dir = path.join(tempHome(), 'rev repo');
  fs.mkdirSync(dir, { recursive: true });
  sh(dir, 'init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(dir, 'a.txt'), 'one\n');
  fs.writeFileSync(path.join(dir, 'check.js'), CHECK);
  fs.writeFileSync(path.join(dir, 'hang.js'), HANG);
  sh(dir, 'add', '-A');
  sh(dir, 'commit', '-q', '-m', 'init');
  return dir;
}

/** @param {any} t @param {{settings?: any, env?: Record<string,string>}} [o] */
async function setup(t, o = {}) {
  const repo = makeRepo();
  const core = await startCore({ env: o.env });
  /** @type {number[]} */
  const pids = [];
  t.after(async () => {
    await core.dispose();
    for (const p of pids) { try { process.kill(p); } catch { /* gone */ } }
    rmrf(path.dirname(repo));
  });
  const space = await core.client.call('spaces.add', { path: repo });
  await core.client.call('spaces.update', { id: space.id, settings: { difficulty: ROWS, ...(o.settings || {}) } });
  const created = core.collect('agent.created');
  return { repo, core, space, created, pids };
}

/** @param {any} core @param {string} id @param {(t: any) => boolean} pred */
function waitTask(core, id, pred, what = 'task', timeout = 45000) {
  return waitFor(async () => {
    const t = (await core.client.call('tasks.list', {})).find((/** @type {any} */ x) => x.id === id);
    return t && pred(t) ? t : null;
  }, { what: `${id} ${what}`, timeout });
}

/** @param {any} core */
async function agentIds(core) { return (await core.client.call('agents.list')).map((/** @type {any} */ r) => r.agent.id); }

/** @param {number} pid */
function alive(pid) { try { process.kill(pid, 0); return true; } catch { return false; } }

/** @param {any[]} created */
const reviewers = (created) => created.map((e) => e.agent).filter((a) => a.role && a.role.id === 'reviewer');

test('review: a change, the reviewer says PASS → ready; the reviewer ran read-only in the worktree and is gone', async (t) => {
  const { core, space, created } = await setup(t);
  const seen = core.collect('task.changed');
  const task = await core.client.call('tasks.create', { spaceId: space.id, title: 'Add a note', body: 'write:note.txt', difficulty: 2 });
  const ready = await waitTask(core, task.id, (x) => x.state === 'ready', 'ready');
  assert.equal(ready.review.verdict, 'pass');
  assert.match(ready.review.notes, /^Reviewer \(haiku\): PASS\./);
  assert.match(ready.review.notes, /small and correct/);
  assert.equal(ready.review.tests, undefined);
  assert.equal(ready.reviewerId, undefined);
  const worker = created.find((e) => e.agent.id === ready.agentId).agent;
  const [rev] = reviewers(created);
  assert.ok(rev, 'a reviewer agent was created');
  assert.equal(rev.name, `${worker.name}-review`);
  assert.equal(rev.model, 'haiku');
  assert.equal(rev.mode, 'plan');
  assert.equal(rev.cwd, worker.worktree);
  assert.match(rev.prompt, /^You are the reviewer/);
  assert.match(rev.prompt, /Task: Add a note/);
  assert.match(rev.prompt, /note\.txt \| \+1 -0/);
  assert.match(rev.prompt, /\+fake change: note\.txt/);
  assert.match(rev.prompt, /"VERDICT: PASS" or "VERDICT: FAIL"/);
  assert.ok(seen.some((e) => e.task.id === task.id && e.task.state === 'review' && e.task.reviewerId === rev.id), 'reviewerId while it reviews');
  await waitFor(async () => !(await agentIds(core)).includes(rev.id), { what: 'reviewer removed' });
  assert.ok((await agentIds(core)).includes(worker.id), 'the worker stays');
});

test('review: the reviewer says FAIL → failed with its notes', async (t) => {
  const { core, space, created } = await setup(t);
  const task = await core.client.call('tasks.create', { spaceId: space.id, title: 'Parse input', body: 'write:p.txt review:fail', difficulty: 2 });
  const failed = await waitTask(core, task.id, (x) => x.state === 'failed', 'failed');
  assert.equal(failed.error, 'the review failed');
  assert.equal(failed.review.verdict, 'fail');
  assert.match(failed.review.notes, /^Reviewer \(haiku\): FAIL\./);
  assert.match(failed.review.notes, /handle the empty input/);
  assert.match(failed.review.notes, /misses the edge case/);
  const [rev] = reviewers(created);
  await waitFor(async () => !(await agentIds(core)).includes(rev.id), { what: 'reviewer removed' });
});

test('review: reviewer PASS but the test command fails → failed, exit code and output tail kept', async (t) => {
  const { core, space } = await setup(t, { settings: { testCommand: 'node check.js' } });
  const task = await core.client.call('tasks.create', { spaceId: space.id, title: 'Change it', body: 'write:c.txt', difficulty: 2 });
  const failed = await waitTask(core, task.id, (x) => x.state === 'failed', 'failed');
  assert.equal(failed.review.verdict, 'fail');
  assert.equal(failed.review.tests.command, 'node check.js');
  assert.equal(failed.review.tests.code, 2);
  assert.match(failed.review.tests.tail, /line one\nboom: fixed\.txt is missing$/);
  assert.match(failed.review.notes, /Reviewer \(haiku\): PASS\./);
  assert.match(failed.review.notes, /Tests \(node check\.js\): failed \(exit code 2\)\./);
});

test('review: ◆1 runs the tests only (no reviewer agent); passing tests → ready', async (t) => {
  const { core, space, created } = await setup(t, { settings: { testCommand: 'node check.js' } });
  const task = await core.client.call('tasks.create', { spaceId: space.id, title: 'Fix it', body: 'write:fixed.txt', difficulty: 1 });
  const ready = await waitTask(core, task.id, (x) => x.state === 'ready', 'ready');
  assert.equal(ready.review.verdict, 'pass');
  assert.deepEqual(ready.review.tests, { command: 'node check.js', code: 0, tail: 'line one\nall good' });
  assert.equal(ready.review.notes, 'Tests (node check.js): passed.');
  assert.deepEqual(reviewers(created), []);
});

test('review: no changes in the worktree → ready with "no changes", no reviewer, no tests', async (t) => {
  const { core, space, created } = await setup(t, { settings: { testCommand: 'node check.js' } });
  const task = await core.client.call('tasks.create', { spaceId: space.id, title: 'Look around', difficulty: 2 });
  const ready = await waitTask(core, task.id, (x) => x.state === 'ready', 'ready');
  assert.deepEqual(ready.review, { verdict: 'pass', notes: 'no changes' });
  assert.deepEqual(reviewers(created), []);
  // No worktree at all (◆3 here) is the same.
  const t3 = await core.client.call('tasks.create', { spaceId: space.id, title: 'No worktree', body: 'write:x.txt', difficulty: 3 });
  const r3 = await waitTask(core, t3.id, (x) => x.state === 'ready', 'ready');
  assert.deepEqual(r3.review, { verdict: 'pass', notes: 'no changes' });
});

test('review: a reviewer that never answers fails the gate after the timeout and is removed', async (t) => {
  const { core, space, created } = await setup(t, { env: { CC_REVIEW_TIMEOUT_MS: '1500' } });
  const task = await core.client.call('tasks.create', { spaceId: space.id, title: 'Slow one', body: 'write:s.txt review:hang', difficulty: 2 });
  const failed = await waitTask(core, task.id, (x) => x.state === 'failed', 'failed');
  assert.match(failed.review.notes, /The reviewer gave no verdict within 2 s\./);
  const [rev] = reviewers(created);
  await waitFor(async () => !(await agentIds(core)).includes(rev.id), { what: 'reviewer removed' });
});

test('review: a reviewer that exits, or answers without a verdict, fails the gate', async (t) => {
  const { core, space } = await setup(t);
  const a = await core.client.call('tasks.create', { spaceId: space.id, title: 'Exit', body: 'write:e.txt review:exit', difficulty: 2 });
  const b = await core.client.call('tasks.create', { spaceId: space.id, title: 'Vague', body: 'write:v.txt review:noverdict', difficulty: 2 });
  const fa = await waitTask(core, a.id, (x) => x.state === 'failed', 'failed');
  assert.match(fa.review.notes, /The reviewer exited before giving a verdict\./);
  const fb = await waitTask(core, b.id, (x) => x.state === 'failed', 'failed');
  assert.match(fb.review.notes, /The reviewer ended without a VERDICT line\.\nI looked at it/);
});

test('review: tests that run too long are killed (whole tree) and fail the gate', async (t) => {
  const { core, space, created, pids } = await setup(t, { settings: { testCommand: 'node hang.js pid.txt' }, env: { CC_REVIEW_TESTS_TIMEOUT_MS: '1500' } });
  const task = await core.client.call('tasks.create', { spaceId: space.id, title: 'Tests hang', body: 'write:h.txt', difficulty: 1 });
  const failed = await waitTask(core, task.id, (x) => x.state === 'failed', 'failed');
  assert.equal(failed.review.tests.code, -1);
  assert.match(failed.review.tests.tail, /hanging/);
  assert.match(failed.review.notes, /Tests \(node hang\.js pid\.txt\): timed out after 2 s\./);
  const worker = created.find((e) => e.agent.id === failed.agentId).agent;
  const pid = Number(fs.readFileSync(path.join(worker.worktree, 'pid.txt'), 'utf8'));
  pids.push(pid);
  await waitFor(() => !alive(pid), { what: 'test process killed' });
});

test('review: cancelling a task mid-review stops the reviewer and kills the tests', async (t) => {
  const { core, space, created, pids } = await setup(t, { settings: { testCommand: 'node hang.js pid.txt' } });
  const task = await core.client.call('tasks.create', { spaceId: space.id, title: 'Cancel me', body: 'write:k.txt review:hang', difficulty: 2 });
  const inReview = await waitTask(core, task.id, (x) => x.state === 'review' && Boolean(x.reviewerId), 'in review');
  const worker = created.find((e) => e.agent.id === inReview.agentId).agent;
  const pidFile = path.join(worker.worktree, 'pid.txt');
  const pid = await waitFor(() => (fs.existsSync(pidFile) && Number(fs.readFileSync(pidFile, 'utf8'))) || null, { what: 'tests started' });
  pids.push(pid);
  const cancelled = await core.client.call('tasks.cancel', { id: task.id });
  assert.equal(cancelled.state, 'cancelled');
  await waitFor(async () => !(await agentIds(core)).includes(inReview.reviewerId), { what: 'reviewer removed' });
  await waitFor(() => !alive(pid), { what: 'test process killed' });
  const after = await waitTask(core, task.id, (x) => x.state === 'cancelled' && !x.reviewerId, 'cancelled, no reviewer');
  assert.equal(after.review, undefined);
});

test('review: after a core restart a task still in review gets its gate again; the old reviewer is removed', async (t) => {
  const repo = makeRepo();
  let core = await startCore();
  const home = core.home;
  t.after(async () => { await core.dispose(); rmrf(home); rmrf(path.dirname(repo)); });
  const space = await core.client.call('spaces.add', { path: repo });
  await core.client.call('spaces.update', { id: space.id, settings: { difficulty: ROWS } });
  const task = await core.client.call('tasks.create', { spaceId: space.id, title: 'Across a restart', body: 'write:r.txt review:hang', difficulty: 2 });
  const first = await waitTask(core, task.id, (x) => x.state === 'review' && Boolean(x.reviewerId), 'in review');
  assert.ok((await agentIds(core)).includes(first.reviewerId));
  await core.stop();
  core = await startCore({ home });
  // The old reviewer (stopped by the restart) goes; a new one (it may reuse the id) runs.
  const again = await waitFor(async () => {
    const x = (await core.client.call('tasks.list', {})).find((/** @type {any} */ y) => y.id === task.id);
    if (!x || x.state !== 'review' || !x.reviewerId) return null;
    const st = await core.status(x.reviewerId);
    return st && st.running ? x : null;
  }, { what: 'a running reviewer', timeout: 45000 });
  const rows = await core.client.call('agents.list');
  assert.deepEqual(rows.filter((/** @type {any} */ r) => r.agent.role.id === 'reviewer').map((/** @type {any} */ r) => r.agent.id), [again.reviewerId]);
  await core.client.call('tasks.cancel', { id: task.id });
  await waitFor(async () => !(await agentIds(core)).includes(again.reviewerId), { what: 'reviewer removed' });
});

test('tasks + review: a review fail, retry, then the review passes and the task is ready', async (t) => {
  const { core, space, created } = await setup(t);
  const task = await core.client.call('tasks.create', { spaceId: space.id, title: 'Twice', body: 'write:w.txt review:failonce', difficulty: 2 });
  const failed = await waitTask(core, task.id, (x) => x.state === 'failed', 'failed');
  assert.equal(failed.review.verdict, 'fail');
  const retried = await core.client.call('tasks.retry', { id: task.id });
  assert.equal(retried.state, 'running');
  assert.equal(retried.attempts, 2);
  const ready = await waitTask(core, task.id, (x) => x.state === 'ready', 'ready');
  assert.equal(ready.agentId, failed.agentId);
  assert.equal(ready.review.verdict, 'pass');
  assert.match(await core.replay(failed.agentId), /handle the empty input/); // the notes went back to the agent
  assert.equal(reviewers(created).length, 2, 'a fresh reviewer per attempt');
  const ids = await agentIds(core);
  for (const r of reviewers(created)) assert.ok(!ids.includes(r.id));
});

test('review: the test command does not inherit ELECTRON_RUN_AS_NODE from an installed core', async (t) => {
  const cmd = 'node -e "console.log(String(process.env.ELECTRON_RUN_AS_NODE))"';
  const { core, space } = await setup(t, { settings: { testCommand: cmd }, env: { ELECTRON_RUN_AS_NODE: '1' } });
  const task = await core.client.call('tasks.create', { spaceId: space.id, title: 'Env check', body: 'write:e.txt', difficulty: 1 });
  const ready = await waitTask(core, task.id, (x) => x.state === 'ready', 'ready');
  assert.equal(ready.review.tests.command, cmd);
  assert.equal(ready.review.tests.tail, 'undefined');
});

/** ROWS with another reviewer at ◆2. @param {string} reviewer */
const rowsWith = (reviewer) => ROWS.map((r, i) => (i === 1 ? { ...r, reviewer } : r));

test('review: reviewer "auto" is Haiku without a test command, and nobody with one', async (t) => {
  const { core, space, created } = await setup(t, { settings: { difficulty: rowsWith('auto') } });
  const a = await core.client.call('tasks.create', { spaceId: space.id, title: 'No tests', body: 'write:n.txt', difficulty: 2 });
  assert.match((await waitTask(core, a.id, (x) => x.state === 'ready', 'ready')).review.notes, /^Reviewer \(haiku\): PASS/);
  assert.equal(reviewers(created).length, 1);
  await core.client.call('spaces.update', { id: space.id, settings: { testCommand: 'node check.js' } });
  const b = await core.client.call('tasks.create', { spaceId: space.id, title: 'Tests', body: 'write:fixed.txt', difficulty: 2 });
  assert.equal((await waitTask(core, b.id, (x) => x.state === 'ready', 'ready')).review.notes, 'Tests (node check.js): passed.');
  assert.equal(reviewers(created).length, 1);
});

test('review: reviewer "human" starts no agent; the task is ready for the user to review, unless the tests fail', async (t) => {
  const { core, space, created } = await setup(t, { settings: { difficulty: rowsWith('human') } });
  const a = await core.client.call('tasks.create', { spaceId: space.id, title: 'Mine', body: 'write:n.txt', difficulty: 2 });
  const ready = await waitTask(core, a.id, (x) => x.state === 'ready', 'ready');
  assert.equal(ready.review.human, true);
  assert.match(ready.review.notes, /No AI has reviewed this/);
  await core.client.call('spaces.update', { id: space.id, settings: { testCommand: 'node check.js' } });
  const b = await core.client.call('tasks.create', { spaceId: space.id, title: 'Broken', body: 'write:n.txt', difficulty: 2 });
  const failed = await waitTask(core, b.id, (x) => x.state === 'failed', 'failed');
  assert.equal(failed.review.tests.code, 2);
  assert.equal(failed.review.human, undefined);
  assert.deepEqual(reviewers(created), []);
});
