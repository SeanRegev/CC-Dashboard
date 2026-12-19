// @ts-check
'use strict';
/**
 * M5 against the REAL core (the other M5 e2e files use the mock core): a temp git repo (its path has a space) is the
 * space, fake Claude does the work (tests/fake-claude.js markers write:<file>, review:failonce, statusline:<pct>
 * limit:<pct>) and the Electron app is on top. Temp CC_HOME and CLAUDE_CONFIG_DIR, never the real claude or ~/.claude.
 * Linux CI: xvfb-run -a npm run test:e2e
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const h = require('./helpers');
const { launchApp } = require('../../packages/app/src/renderer/dev/cdp.js');

const skip = h.missingPieces();
const q = (/** @type {string} */ s) => JSON.stringify(s);

/** @param {string} cwd @param {string[]} args */
function git(cwd, args) {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', windowsHide: true });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
}

test('real core: two tasks in two worktrees, merge one, retry the other, a third waits for the usage limit', { skip: skip || false, timeout: 240000 }, async (t) => {
  const ccHome = h.makeCcHome();
  const repo = path.join(ccHome, 'my repo');
  fs.mkdirSync(repo, { recursive: true });
  git(repo, ['init', '-q', '-b', 'main']);
  git(repo, ['config', 'user.name', 'QA']);
  git(repo, ['config', 'user.email', 'qa@example.com']);
  git(repo, ['config', 'core.autocrlf', 'false']);
  fs.writeFileSync(path.join(repo, 'README.md'), 'hello\n');
  git(repo, ['add', '-A']);
  git(repo, ['commit', '-q', '-m', 'first']);
  const limiterDir = path.join(ccHome, 'limiter');
  fs.mkdirSync(limiterDir, { recursive: true });

  /** @type {any[]} */ const closers = [];
  t.after(async () => {
    for (const c of closers.reverse()) { try { await c(); } catch { /* best effort */ } }
    h.removeCcHome(ccHome);
  });
  const env = { CC_EXTERNAL_POLL_MS: '200' };
  const core = await h.startCore({ ccHome, env, name: 'm5-real' });
  closers.push(() => core.stop());
  const rpc = await h.connectRpc(core.info);
  closers.push(() => rpc.close());
  await rpc.call('hello', { clientName: 'e2e-m5' });
  const space = await rpc.call('spaces.add', { path: repo, name: 'Real Repo' });
  // a quick test command with quotes: runs through cmd /s /c on Windows
  await rpc.call('spaces.update', { id: space.id, settings: { testCommand: 'node -e "console.log(\'tests ok\')"' } });
  // the usage meter is driven by an agent in ANOTHER space (an idle agent here could take a task)
  const limiterSpace = await rpc.call('spaces.add', { path: limiterDir, name: 'Limiter' });
  const app = await launchApp({ env: h.testEnv({ ccHome, env }), size: '1280x800' });
  closers.push(() => app.close());
  await app.waitFor(`document.querySelector('.space[data-space=${q(space.id)}]')`, 20000);
  await app.click(`.space[data-space=${q(space.id)}]`);

  // two tasks, ◆2 and ◆3, with a worktree each
  const a = await rpc.call('tasks.create', { spaceId: space.id, title: 'Add the alpha file', body: 'write:alpha.txt', difficulty: 2 });
  const b = await rpc.call('tasks.create', { spaceId: space.id, title: 'Add the beta file', body: 'write:beta.txt review:failonce', difficulty: 3 });
  const A = q(a.id);
  const B = q(b.id);

  // the Tasks page, and the cards show their ◆
  await app.view('tasks');
  await app.waitFor(`window.__cc.snapshot().view === 'tasks' && document.querySelector('.task-card[data-task=${A}]') && document.querySelector('.task-card[data-task=${B}]')`, 15000);
  assert.equal(await app.evaluate(`document.querySelector('.task-card[data-task=${A}] .diamond').textContent`), '◆2');
  assert.equal(await app.evaluate(`document.querySelector('.task-card[data-task=${B}] .diamond').textContent`), '◆3');

  // both start at once, each on its own branch (branch badges)
  await app.waitFor(`document.querySelector('.task-card[data-task=${A}] .git-badge') && document.querySelector('.task-card[data-task=${B}] .git-badge')`, 30000);
  const branches = await app.evaluate(`[${A}, ${B}].map((id) => document.querySelector('.task-card[data-task=' + JSON.stringify(id) + '] .git-badge').dataset.branch)`);
  assert.match(branches[0], /^cc\//);
  assert.match(branches[1], /^cc\//);
  assert.notEqual(branches[0], branches[1]);
  const list0 = await rpc.call('tasks.list', {});
  const ta0 = list0.find((/** @type {any} */ x) => x.id === a.id);
  const tb0 = list0.find((/** @type {any} */ x) => x.id === b.id);
  assert.ok(ta0.agentId && tb0.agentId && ta0.agentId !== tb0.agentId, 'two agents');
  assert.ok(fs.existsSync(path.join(repo, '.cc-dashboard', 'worktrees', ta0.agentId)));
  assert.ok(fs.existsSync(path.join(repo, '.cc-dashboard', 'worktrees', tb0.agentId)));

  // A passes review; B fails it (review:failonce)
  await app.waitFor(`document.querySelector('.task-card[data-task=${A}]').dataset.state === 'ready'`, 90000);
  await app.waitFor(`document.querySelector('.task-card[data-task=${B}]').dataset.state === 'failed'`, 90000);

  // merge A from the review panel
  await app.click(`.task-card[data-task=${A}] [data-act="review"]`);
  await app.waitFor(`document.querySelector('[data-modal="task-review"] .diff-file') && !document.querySelector('#tr-merge').disabled`, 15000);
  assert.equal(await app.evaluate(`document.querySelector('.review-modal [data-verdict]').textContent`), 'Review: pass');
  assert.match(await app.evaluate(`document.querySelector('.review-modal [data-part="tests"]').textContent`), /Tests passed.*tests ok/s);
  assert.match(await app.evaluate(`document.querySelector('.review-modal .diff-file').dataset.file`), /alpha\.txt/);
  await app.click('#tr-merge');
  await app.waitFor(`!document.querySelector('[data-modal]') && document.querySelector('.task-card[data-task=${A}]').dataset.state === 'merged'`, 30000);
  assert.ok(fs.existsSync(path.join(repo, 'alpha.txt')), 'alpha.txt is on the base branch');
  assert.match(git(repo, ['log', '--format=%s', '-3']), /Add the alpha file/);
  assert.equal(git(repo, ['branch', '--show-current']), 'main');
  assert.ok(!fs.existsSync(path.join(repo, 'beta.txt')), 'the failed task is not merged');

  // B: the panel shows the failed review, Retry brings it to ready
  await app.click(`.task-card[data-task=${B}] [data-act="review"]`);
  await app.waitFor(`document.querySelector('[data-modal="task-review"] [data-verdict="fail"]')`, 15000);
  assert.equal(await app.evaluate(`document.querySelector('#tr-merge').disabled`), true);
  assert.match(await app.evaluate(`document.querySelector('.review-modal [data-part="notes"]').textContent`), /handle the empty input/);
  await app.click('#tr-retry');
  await app.waitFor(`!document.querySelector('.tr-retry-notes').hidden`);
  await app.click('#tr-retry');
  await app.waitFor(`!document.querySelector('[data-modal]')`, 15000);
  await app.waitFor(`document.querySelector('.task-card[data-task=${B}]').dataset.state === 'ready'`, 90000);
  assert.match(await app.evaluate(`document.querySelector('.task-card[data-task=${B}] .tc-attempts').textContent`), /attempt 2/);

  // the usage limit: a status line reports 5h at 95%, a third task waits; the limit drops, it starts
  const meter = await rpc.call('agents.create', { spaceId: limiterSpace.id, name: 'meter', prompt: 'statusline:10 limit:95' });
  await h.waitUntil(async () => {
    const u = await rpc.call('usage.get', {});
    return u.limits && u.limits.fiveHour && u.limits.fiveHour.usedPct === 95;
  }, '5-hour limit at 95%', 30000);
  const c = await rpc.call('tasks.create', { spaceId: space.id, title: 'Add the gamma file', body: 'write:gamma.txt', difficulty: 2 });
  const C = q(c.id);
  await app.waitFor(`document.querySelector('.task-card[data-task=${C}]')`, 15000);
  await app.waitFor(`/usage limit/.test((document.querySelector('.task-card[data-task=${C}] .tc-state') || {}).textContent || '')`, 20000);
  assert.equal(await app.evaluate(`document.querySelector('.task-card[data-task=${C}]').dataset.state`), 'queued');
  await h.sleep(1500);
  assert.equal((await rpc.call('tasks.list', {})).find((/** @type {any} */ x) => x.id === c.id).state, 'queued', 'still waiting');
  await rpc.call('agents.send', { id: meter.id, text: 'statusline:11 limit:40' });
  await app.waitFor(`['running', 'review', 'ready'].includes(document.querySelector('.task-card[data-task=${C}]').dataset.state)`, 40000);
  await app.waitFor(`document.querySelector('.task-card[data-task=${C}]').dataset.state === 'ready'`, 90000);

  // Ctrl+Shift+U opens Dashboards at the Usage section
  await app.press('u', { ctrl: true, shift: true });
  await app.waitFor(`window.__cc.snapshot().view === 'dashboards' && document.querySelector('.usage-section')`, 15000);
  assert.match(await app.evaluate(`document.querySelector('.page-btn.on').textContent`), /Dashboards/);
});
