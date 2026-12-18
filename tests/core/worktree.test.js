'use strict';
// Track A: git worktrees per agent, against real git repos in temp dirs and the fake Claude.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { startCore, tempHome, rmrf, waitFor, postHook } = require('./helpers');

function sh(cwd, ...args) {
  return execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@t', ...args], { cwd, encoding: 'utf8', windowsHide: true }).trim();
}

/** A repo with one commit on main, in a folder with a space in its name. */
function makeRepo() {
  const dir = path.join(tempHome(), 'my repo');
  fs.mkdirSync(dir, { recursive: true });
  sh(dir, 'init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(dir, 'a.txt'), 'one\r\ntwo\r\n');
  sh(dir, 'add', '-A');
  sh(dir, 'commit', '-q', '-m', 'init');
  return dir;
}

async function setup(t) {
  const repo = makeRepo();
  const core = await startCore();
  t.after(async () => { await core.dispose(); rmrf(path.dirname(repo)); });
  const space = await core.client.call('spaces.add', { path: repo });
  return { repo, core, space };
}

async function mk(core, space, name) {
  const agent = await core.client.call('agents.create', { spaceId: space.id, name, worktree: true });
  await waitFor(() => fs.existsSync(agent.worktree), { what: 'worktree folder' });
  return agent;
}

test('create: worktree, branch, exclude, GitStatus on agent.status', async (t) => {
  const { repo, core, space } = await setup(t);
  const seen = core.collect('agent.status');
  const agent = await mk(core, space, 'fixer');
  assert.equal(agent.branch, 'cc/fixer');
  assert.equal(agent.cwd, path.join(repo, '.cc-dashboard', 'worktrees', 'fixer'));
  assert.equal(agent.worktree, agent.cwd);
  assert.equal(sh(repo, 'rev-parse', '--abbrev-ref', 'HEAD'), 'main');
  assert.ok(sh(repo, 'branch', '--list', 'cc/fixer').includes('cc/fixer'));
  assert.ok(fs.readFileSync(path.join(repo, '.git', 'info', 'exclude'), 'utf8').includes('.cc-dashboard/worktrees/'));
  assert.equal(sh(repo, 'status', '--porcelain'), '', 'worktrees folder does not dirty the main checkout');
  const st = await core.waitStatus(agent.id, (s) => s.git, 'git status');
  assert.deepEqual({ ...st.git, updatedAt: 0 }, { branch: 'cc/fixer', base: 'main', ahead: 0, behind: 0, dirty: 0, files: 0, updatedAt: 0 });
  assert.ok(seen.some((s) => s.git), 'agent.status carried git');
});

test('create: not a git repository is a clear error', async (t) => {
  const dir = tempHome();
  const core = await startCore();
  t.after(async () => { await core.dispose(); rmrf(dir); });
  const space = await core.client.call('spaces.add', { path: dir });
  await assert.rejects(core.client.call('agents.create', { spaceId: space.id, name: 'x', worktree: true }),
    (e) => e.code === 'bad_request' && /not a git repository/.test(e.message));
  assert.deepEqual((await core.client.call('agents.list')).length, 0);
});

test('status follows the work: dirty, then committed (ahead), refreshed on Stop', async (t) => {
  const { core, space } = await setup(t);
  const agent = await mk(core, space, 'w1');
  fs.writeFileSync(path.join(agent.worktree, 'new.txt'), 'hi\n');
  await postHook(core, agent.id, 'Stop');
  let st = await core.waitStatus(agent.id, (s) => s.git && s.git.dirty === 1 && s.git.files === 1, 'dirty');
  assert.equal(st.git.ahead, 0);
  sh(agent.worktree, 'add', '-A');
  sh(agent.worktree, 'commit', '-q', '-m', 'work');
  await postHook(core, agent.id, 'Stop');
  st = await core.waitStatus(agent.id, (s) => s.git && s.git.ahead === 1 && s.git.dirty === 0, 'ahead');
  assert.equal(st.git.files, 1);
});

test('diff: committed plus uncommitted, file filter, untracked', async (t) => {
  const { core, space } = await setup(t);
  const agent = await mk(core, space, 'd1');
  fs.writeFileSync(path.join(agent.worktree, 'a.txt'), 'one\r\ntwo\r\nthree\r\n');
  sh(agent.worktree, 'commit', '-q', '-am', 'edit a');
  fs.writeFileSync(path.join(agent.worktree, 'a.txt'), 'one\r\ntwo\r\nthree\r\nfour\r\n');
  fs.writeFileSync(path.join(agent.worktree, 'u.txt'), 'x\ny\n');
  const d = await core.client.call('worktree.diff', { agentId: agent.id });
  assert.equal(d.base, 'main');
  assert.equal(d.branch, 'cc/d1');
  assert.equal(d.truncated, false);
  const a = d.stat.find((s) => s.file === 'a.txt');
  assert.deepEqual(a, { file: 'a.txt', added: 2, removed: 0 });
  assert.deepEqual(d.stat.find((s) => s.file === 'u.txt'), { file: 'u.txt', added: 2, removed: 0 });
  assert.match(d.patch, /\+four/);
  assert.match(d.patch, /\+\+\+ b\/u\.txt/);
  const one = await core.client.call('worktree.diff', { agentId: agent.id, file: 'a.txt' });
  assert.deepEqual(one.stat.map((s) => s.file), ['a.txt']);
  assert.ok(!/u\.txt/.test(one.patch));
});

test('diff: the patch is capped at 512 KB and says so', async (t) => {
  const { core, space } = await setup(t);
  const agent = await mk(core, space, 'big');
  fs.writeFileSync(path.join(agent.worktree, 'big.txt'), 'line of text\n'.repeat(80000));
  sh(agent.worktree, 'add', '-A');
  sh(agent.worktree, 'commit', '-q', '-m', 'big');
  const d = await core.client.call('worktree.diff', { agentId: agent.id });
  assert.equal(d.truncated, true);
  assert.equal(d.patch.length, 512 * 1024);
});

test('merge --no-ff: lands on base; remove afterwards needs no discard', async (t) => {
  const { repo, core, space } = await setup(t);
  const agent = await mk(core, space, 'm1');
  fs.writeFileSync(path.join(agent.worktree, 'feature.txt'), 'f\n'); // left uncommitted on purpose
  const r = await core.client.call('worktree.merge', { agentId: agent.id });
  assert.equal(r.ok, true);
  assert.equal(r.commit, sh(repo, 'rev-parse', 'HEAD'));
  assert.ok(fs.existsSync(path.join(repo, 'feature.txt')));
  assert.equal(sh(repo, 'rev-list', '--merges', '--count', 'HEAD'), '1');
  assert.ok(fs.existsSync(agent.worktree), 'worktree stays until the agent is removed');
  await core.waitStatus(agent.id, (s) => s.git && s.git.ahead === 0 && s.git.dirty === 0, 'merged');
  assert.equal(await core.client.call('agents.remove', { id: agent.id }), true);
  await waitFor(() => !fs.existsSync(agent.worktree), { what: 'worktree gone', timeout: 70000 });
  assert.equal(sh(repo, 'branch', '--list', 'cc/m1'), '');
});

test('merge squash: one plain commit named after the agent', async (t) => {
  const { repo, core, space } = await setup(t);
  const agent = await mk(core, space, 'sq');
  fs.writeFileSync(path.join(agent.worktree, 's1.txt'), '1\n');
  sh(agent.worktree, 'add', '-A'); sh(agent.worktree, 'commit', '-q', '-m', 'c1');
  fs.writeFileSync(path.join(agent.worktree, 's2.txt'), '2\n');
  sh(agent.worktree, 'add', '-A'); sh(agent.worktree, 'commit', '-q', '-m', 'c2');
  const r = await core.client.call('worktree.merge', { agentId: agent.id, strategy: 'squash' });
  assert.equal(sh(repo, 'log', '-1', '--format=%s'), 'sq');
  assert.equal(sh(repo, 'rev-list', '--count', 'HEAD'), '2');
  assert.equal(sh(repo, 'rev-list', '--merges', '--count', 'HEAD'), '0');
  assert.equal(r.commit, sh(repo, 'rev-parse', 'HEAD'));
  assert.equal(await core.client.call('agents.remove', { id: agent.id }), true, 'squash-merged work does not ask for discard');
  await assert.rejects(core.client.call('worktree.merge', { agentId: agent.id }), (e) => e.code === 'not_found');
});

test('merge: dirty space folder is refused; conflict aborts and lists the files', async (t) => {
  const { repo, core, space } = await setup(t);
  const agent = await mk(core, space, 'c1');
  fs.writeFileSync(path.join(agent.worktree, 'a.txt'), 'agent version\n');
  sh(agent.worktree, 'commit', '-q', '-am', 'agent edit');
  fs.writeFileSync(path.join(repo, 'a.txt'), 'local edit\n');
  await assert.rejects(core.client.call('worktree.merge', { agentId: agent.id }), (e) => e.code === 'dirty' && e.message === 'The space folder has uncommitted changes (1 file). Commit or stash them first.');
  sh(repo, 'commit', '-q', '-am', 'main edit'); // now main and the branch both changed a.txt
  const before = sh(repo, 'rev-parse', 'HEAD');
  // short, readable text for the review panel: what, where, and that nothing changed
  await assert.rejects(core.client.call('worktree.merge', { agentId: agent.id }), (e) => e.code === 'conflict' && e.message === 'Merge conflict in a.txt. Nothing was merged.');
  assert.equal(sh(repo, 'rev-parse', 'HEAD'), before);
  assert.equal(sh(repo, 'status', '--porcelain'), '', 'merge was aborted cleanly');
  await assert.rejects(core.client.call('worktree.merge', { agentId: agent.id, strategy: 'squash' }), (e) => e.code === 'conflict');
  assert.equal(sh(repo, 'status', '--porcelain'), '');
  await assert.rejects(core.client.call('worktree.merge', { agentId: agent.id, strategy: 'rebase' }), (e) => e.code === 'bad_request');
});

test('remove: unmerged work needs discard; discard removes worktree and branch', async (t) => {
  const { repo, core, space } = await setup(t);
  const a = await mk(core, space, 'r1');
  fs.writeFileSync(path.join(a.worktree, 'wip.txt'), 'x\n');
  await assert.rejects(core.client.call('agents.remove', { id: a.id }), (e) => e.code === 'unmerged' && e.message === `${a.name} has 1 uncommitted file not merged yet`);
  assert.ok(fs.existsSync(a.worktree));
  assert.equal(await core.client.call('agents.remove', { id: a.id, discard: true }), true);
  await waitFor(() => !fs.existsSync(a.worktree), { what: 'worktree gone', timeout: 70000 });
  assert.equal(sh(repo, 'branch', '--list', 'cc/r1'), '');

  const b = await mk(core, space, 'r2');
  sh(b.worktree, 'commit', '-q', '--allow-empty', '-m', 'only a commit');
  await assert.rejects(core.client.call('agents.remove', { id: b.id }), (e) => e.code === 'unmerged' && /commit/.test(e.message));
  assert.equal(await core.client.call('worktree.discard', { agentId: b.id }), true);
  await waitFor(() => !fs.existsSync(b.worktree), { what: 'worktree gone', timeout: 70000 });
  assert.equal(sh(repo, 'branch', '--list', 'cc/r2'), '');
  await waitFor(async () => {
    const row = (await core.client.call('agents.list')).find((x) => x.agent.id === b.id);
    return row && !row.running && !row.status.git;
  }, { what: 'record stays, stopped, no git' });

  const c = await mk(core, space, 'r3'); // clean and untouched: removed without discard
  assert.equal(await core.client.call('agents.remove', { id: c.id }), true);
  // Just started: Windows may hold the (by now empty) folder until the pty is gone, so check git, not the folder.
  assert.equal(sh(repo, 'branch', '--list', 'cc/r3'), '');
  assert.ok(!sh(repo, 'worktree', 'list').includes('r3'));
});

test('removing a running agent with a worktree does not crash the core', async (t) => {
  // dropWorktree stops the agent, then agents.remove kills its terminal again: a second native kill corrupted the
  // heap on Windows and took the whole core (and every agent) down.
  const { core, space } = await setup(t);
  const other = await core.client.call('agents.create', { spaceId: space.id, name: 'bystander' });
  const a = await mk(core, space, 'gone');
  assert.equal(await core.client.call('agents.remove', { id: a.id, discard: true }), true);
  await waitFor(() => core.proc.exitCode !== null || !fs.existsSync(a.worktree), { what: 'worktree gone', timeout: 70000 });
  assert.equal(core.proc.exitCode, null, 'the core is still running');
  const rows = await core.client.call('agents.list');
  assert.ok(rows.find((r) => r.agent.id === other.id).running);
});

test('worktree.* on an agent without a worktree', async (t) => {
  const { core, space } = await setup(t);
  const plain = await core.client.call('agents.create', { spaceId: space.id, name: 'plain' });
  for (const m of ['worktree.diff', 'worktree.merge', 'worktree.discard']) {
    await assert.rejects(core.client.call(m, { agentId: plain.id }), (e) => e.code === 'bad_request', m);
  }
});

test('an agent named like a Windows device (NUL) gets a worktree under a safe name', async (t) => {
  const { repo, core, space } = await setup(t);
  const a = await mk(core, space, 'NUL');
  assert.equal(a.id, 'nul-agent');
  assert.equal(a.branch, 'cc/nul-agent');
  assert.ok(fs.existsSync(path.join(repo, '.cc-dashboard', 'worktrees', 'nul-agent')));
  assert.ok(sh(repo, 'branch', '--list', 'cc/nul-agent').includes('cc/nul-agent'));
});

test('diffFrom: the merge base, else the base branch; never empty (seen once with real Claude on Windows)', () => {
  const { diffFrom } = require('../../packages/core/src/orchestrate/worktree');
  assert.equal(diffFrom({ code: 0, stdout: 'd6b721dacaeae23b32e9b6e6709bf56c9fc77f9b\n' }, 'main'), 'd6b721dacaeae23b32e9b6e6709bf56c9fc77f9b');
  assert.equal(diffFrom({ code: 0, stdout: '' }, 'main'), 'main');
  assert.equal(diffFrom({ code: 0, stdout: '  \r\n' }, 'main'), 'main');
  assert.equal(diffFrom({ code: 128, stdout: '' }, 'main'), 'main');
  assert.equal(diffFrom({ code: 0, stdout: 'fatal: something' }, 'main'), 'main');
  assert.equal(diffFrom({ code: 0, stdout: '' }, ''), '');
});
