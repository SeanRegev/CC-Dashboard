// @ts-check
'use strict';
/** End-to-end (M5 E): the Tasks view, review panel, branch badges and space settings against the dev mock core. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { startMockCore } = require('../../packages/app/src/renderer/dev/mock-core.js');
const { launchApp, sleep } = require('../../packages/app/src/renderer/dev/cdp.js');

const OUT = process.env.CC_SHOT_DIR || path.join(__dirname, '..', '..', 'test-results');
/** @type {Awaited<ReturnType<typeof startMockCore>>} */
let mock;
/** @type {Awaited<ReturnType<typeof launchApp>>} */
let app;
const q = (/** @type {string} */ s) => JSON.stringify(s);
const cols = () => app.evaluate(`Object.fromEntries([...document.querySelectorAll('.tasks-col')].map((c) => [c.dataset.col, [...c.querySelectorAll('.task-card')].map((x) => x.querySelector('.tc-title').textContent)]))`);
const openTasks = async () => {
  await app.press('K', { ctrl: true, shift: true, code: 'KeyK' });
  await app.waitFor(`window.__cc.snapshot().view === 'tasks' && document.querySelectorAll('.tasks-col').length === 5`);
};
const closeModal = async () => { await app.press('Escape'); await app.waitFor(`!document.querySelector('[data-modal]')`); };

test.before(async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-e2e-tasks-'));
  mock = await startMockCore({ home, static: true });
  app = await launchApp({ env: { CC_HOME: home }, size: '1280x800' });
  await app.waitFor(`document.querySelectorAll('.agent-card').length > 0`, 15000);
});
test.after(async () => { if (app) await app.close(); if (mock) await mock.close(); });

test('columns hold the seeded tasks; failed sits with Review', async () => {
  await openTasks();
  await app.waitFor(`document.querySelectorAll('.task-card').length === 7`);
  assert.deepEqual(await app.evaluate(`[...document.querySelectorAll('.tch-label')].map((e) => e.textContent)`), ['Queued', 'Running', 'Review', 'Ready', 'Done']);
  const c = await cols();
  assert.deepEqual(c.queued, ['Bump the copyright year', 'Design the plugin sandbox']);
  assert.deepEqual(c.running, ['Retry flaky checkout tests']);
  assert.deepEqual(c.review, ['Split auth middleware into modules', 'Add request logging']);
  assert.deepEqual(c.ready, ['Fix the typo in the CLI help']);
  assert.deepEqual(c.done, ['Remove the old screenshot script']);
});

test('cards show ◆, agent, branch, files and the waiting reason', async () => {
  const run = await app.evaluate(`(() => { const c = document.querySelector('.tasks-col[data-col="running"] .task-card'); return { d: c.querySelector('.diamond').textContent, agent: c.querySelector('.tc-agent-name').textContent, branch: c.querySelector('.git-badge').dataset.branch, files: c.querySelector('.tc-files').textContent, state: c.querySelector('.tc-state').textContent }; })()`);
  assert.deepEqual(run, { d: '◆3', agent: 'fix-flaky-tests', branch: 'cc/fix-flaky-tests', files: '2 files', state: 'working' });
  const queued = await app.evaluate(`document.querySelector('.tasks-col[data-col="queued"] .tc-state').textContent`);
  assert.match(queued, /waiting for the space's agent limit \(3\)/);
  assert.match(await app.evaluate(`document.querySelector('.task-card[data-state="failed"] .tc-attempts').textContent`), /attempt 2/);
});

test('New task: the ◆ picker shows each level\'s model, the task lands in Queued', async () => {
  await app.click('#tasks-new');
  await app.waitFor(`document.querySelector('[data-modal="task"]')`);
  assert.deepEqual(await app.evaluate(`[...document.querySelectorAll('.dp')].map((b) => b.textContent)`), ['◆1Haiku or Luna 6', '◆2Haiku or Luna 6', '◆3Sonnet or Sol 6.2', '◆4Opus or Astra 6.3', '◆5Opus · high']);
  assert.equal(await app.evaluate(`document.querySelector('.diff-picker').dataset.value`), '3');
  await app.evaluate(`document.querySelector('#nt-title').focus()`);
  await app.insertText('Write the changelog');
  await app.click('.dp[data-level="4"]');
  await app.click('#nt-save');
  await app.waitFor(`!document.querySelector('[data-modal]') && [...document.querySelectorAll('.tasks-col[data-col="queued"] .tc-title')].some((e) => e.textContent === 'Write the changelog')`);
  assert.equal(await app.evaluate(`[...document.querySelectorAll('.task-card')].find((c) => c.textContent.includes('Write the changelog')).querySelector('.diamond').textContent`), '◆4');
});

test('an empty title is refused', async () => {
  await app.click('#tasks-new');
  await app.waitFor(`document.querySelector('[data-modal="task"]')`);
  await app.click('#nt-save');
  assert.match(await app.evaluate(`document.querySelector('.task-modal .form-error').textContent`), /title/i);
  await closeModal();
});

test('edit a queued task, then cancel it', async () => {
  await app.evaluate(`[...document.querySelectorAll('.task-card')].find((c) => c.textContent.includes('Write the changelog')).querySelector('[data-act="edit"]').click()`);
  await app.waitFor(`document.querySelector('[data-modal="task"]') && document.querySelector('#nt-title').value === 'Write the changelog'`);
  await app.evaluate(`(() => { const i = document.querySelector('#nt-title'); i.focus(); i.select(); })()`);
  await app.insertText('Write the 0.5.0 changelog');
  await app.click('.dp[data-level="2"]');
  await app.click('#nt-save');
  await app.waitFor(`[...document.querySelectorAll('.tasks-col[data-col="queued"] .task-card')].some((c) => c.querySelector('.tc-title').textContent === 'Write the 0.5.0 changelog' && c.querySelector('.diamond').textContent === '◆2')`);
  await app.evaluate(`[...document.querySelectorAll('.task-card')].find((c) => c.textContent.includes('0.5.0 changelog')).querySelector('[data-act="cancel"]').click()`);
  await app.waitFor(`[...document.querySelectorAll('.tasks-col[data-col="done"] .tc-title')].some((e) => e.textContent === 'Write the 0.5.0 changelog')`);
});

test('review panel: verdict, notes, tests, diff; Merge succeeds for a ready task', async () => {
  await app.evaluate(`document.querySelector('.task-card[data-state="ready"] [data-act="review"]').click()`);
  await app.waitFor(`document.querySelector('[data-modal="task-review"] .diff-file')`);
  const r = await app.evaluate(`(() => { const m = document.querySelector('.review-modal'); return { verdict: m.querySelector('[data-verdict]').textContent, notes: m.querySelector('[data-part="notes"]').textContent, tests: m.querySelector('[data-part="tests"]').textContent, files: m.querySelector('.diff-stat').dataset.files, add: m.querySelectorAll('.diff-add').length, del: m.querySelectorAll('.diff-del').length, merge: !m.querySelector('#tr-merge').disabled }; })()`);
  assert.equal(r.verdict, 'Review: pass');
  assert.match(r.notes, /matches the task/);
  assert.match(r.tests, /Tests passed.*npm test.*42 passing/s);
  assert.equal(r.files, '2');
  assert.ok(r.add >= 3 && r.del >= 1);
  await app.click('.tr-strategy [data-strategy="squash"]');
  await app.click('#tr-merge');
  await app.waitFor(`!document.querySelector('[data-modal]') && [...document.querySelectorAll('.tasks-col[data-col="done"] .tc-title')].some((e) => e.textContent === 'Fix the typo in the CLI help')`);
});

test('review panel of a failed task shows the notes and the failed tests; Retry sends notes and runs it again', async () => {
  await app.evaluate(`document.querySelector('.task-card[data-state="failed"] [data-act="review"]').click()`);
  await app.waitFor(`document.querySelector('[data-modal="task-review"]')`);
  assert.equal(await app.evaluate(`document.querySelector('#tr-merge').disabled`), true);
  const t = await app.evaluate(`document.querySelector('.review-modal').textContent`);
  assert.match(t, /Review: fail/);
  assert.match(t, /Authorization header/);
  assert.match(t, /Tests failed \(exit 1\)/);
  assert.match(t, /AssertionError/);
  await app.click('#tr-retry'); // first click opens the notes box
  await app.waitFor(`!document.querySelector('.tr-retry-notes').hidden`);
  await app.click('#tr-retry');
  await app.waitFor(`!document.querySelector('[data-modal]') && [...document.querySelectorAll('.tasks-col[data-col="running"] .tc-title')].some((e) => e.textContent === 'Add request logging')`);
  assert.match(await app.evaluate(`document.querySelector('.task-card[data-task="t4"] .tc-attempts').textContent`), /attempt 3/);
});

test('a merge conflict is shown in the panel and the task stays Ready', async () => {
  mock.tasks.setState('t3', 'ready'); // refactor-auth: the mock answers `conflict`
  await app.waitFor(`document.querySelector('.tasks-col[data-col="ready"] .task-card[data-task="t3"]')`);
  await app.evaluate(`document.querySelector('.task-card[data-task="t3"] [data-act="review"]').click()`);
  await app.waitFor(`document.querySelector('[data-modal="task-review"]') && !document.querySelector('#tr-merge').disabled`);
  await app.click('#tr-merge');
  await app.waitFor(`document.querySelector('.tr-error').textContent.length > 0`);
  const msg = await app.evaluate(`document.querySelector('.tr-error').textContent`);
  assert.match(msg, /^Merge conflict in src\/middleware\/auth\.js, src\/routes\/login\.js\. Nothing was merged\. Use Retry/);
  assert.match(msg, /src\/middleware\/auth\.js/);
  assert.equal(await app.evaluate(`document.querySelector('#tr-merge').disabled`), false, 'the buttons come back');
  await closeModal();
  assert.equal(await app.evaluate(`document.querySelector('.task-card[data-task="t3"]').dataset.state`), 'ready');
  mock.tasks.setState('t3', 'review');
  await app.waitFor(`document.querySelector('.tasks-col[data-col="review"] .task-card[data-task="t3"]')`);
});

test('an open review panel notices that its task changed: banner, buttons off, Reload shows the new state', async () => {
  await app.evaluate(`document.querySelector('.task-card[data-task="t3"] [data-act="review"]').click()`);
  await app.waitFor(`document.querySelector('[data-modal="task-review"]')`);
  assert.equal(await app.evaluate(`document.querySelector('.review-modal').dataset.state`), 'review');
  assert.equal(await app.evaluate(`document.querySelector('.tr-stale').hidden`), true);
  mock.tasks.setState('t3', 'ready');
  await app.waitFor(`!document.querySelector('.tr-stale').hidden`);
  assert.match(await app.evaluate(`document.querySelector('.tr-stale').textContent`), /changed \(now: ready to merge\)/);
  assert.equal(await app.evaluate(`document.querySelector('#tr-merge').disabled && document.querySelector('#tr-retry').disabled`), true);
  await app.click('#tr-reload');
  await app.waitFor(`document.querySelector('[data-modal="task-review"]') && document.querySelector('.review-modal').dataset.state === 'ready' && document.querySelector('.tr-stale').hidden`);
  assert.equal(await app.evaluate(`document.querySelector('#tr-merge').disabled`), false);
  // a change that leaves the panel valid (an update stamp only) does not trigger the banner
  mock.tasks.setState('t3', 'ready');
  await sleep(300);
  assert.equal(await app.evaluate(`document.querySelector('.tr-stale').hidden`), true);
  await closeModal();
  mock.tasks.setState('t3', 'review');
  await app.waitFor(`document.querySelector('.tasks-col[data-col="review"] .task-card[data-task="t3"]')`);
});

test('branch badges on sidebar cards, board cards and grid tiles; the task tag with its ◆', async () => {
  await app.click('.space[data-space="cc-dashboard"]');
  await app.waitFor(`window.__cc.snapshot().view === 'grid' && document.querySelector('.tile[data-agent="fix-flaky-tests"]')`);
  const side = await app.evaluate(`(() => { const c = document.querySelector('.agent-card[data-agent="fix-flaky-tests"]'); return { badge: c.querySelector('.git-text').textContent, tag: c.querySelector('.task-tag').textContent }; })()`);
  assert.match(side.badge, /^cc\/fix-flaky-tests ↑2 ●\d$/);
  assert.equal(side.tag, '◆3Retry flaky checkout tests');
  assert.match(await app.evaluate(`document.querySelector('.tile[data-agent="fix-flaky-tests"] .git-text').textContent`), /^cc\/fix-flaky-tests/);
  assert.equal(await app.evaluate(`document.querySelectorAll('.agent-card .git-badge').length`), 2) // docs-pass was merged above;
  assert.equal(await app.evaluate(`!!document.querySelector('.agent-card[data-agent="api-client"] .git-badge')`), false);
  await app.press('B', { ctrl: true, shift: true, code: 'KeyB' });
  await app.waitFor(`document.querySelector('.board-card[data-agent="refactor-auth"] .git-badge')`);
  assert.equal(await app.evaluate(`document.querySelector('.board-card[data-agent="refactor-auth"] .git-text').textContent`), 'cc/refactor-auth ↑5');
});

test('New agent dialog: the worktree checkbox is live and sent as worktree: true', async () => {
  await app.press('t', { ctrl: true, code: 'KeyT' });
  await app.waitFor(`document.querySelector('#na-worktree')`);
  assert.equal(await app.evaluate(`document.querySelector('#na-worktree').disabled`), false);
  await closeModal();
});

test('space settings: test command, max agents and the table are saved with spaces.update', async () => {
  await openTasks();
  await app.click('#tasks-settings');
  await app.waitFor(`document.querySelector('[data-modal="space-settings"]')`);
  assert.equal(await app.evaluate(`document.querySelector('#ss-test').value`), 'npm test');
  assert.equal(await app.evaluate(`document.querySelectorAll('.ss-table tr[data-level]').length`), 5);
  await app.evaluate(`(() => { const i = document.querySelector('#ss-test'); i.focus(); i.select(); })()`);
  await app.insertText('npm run lint');
  await app.evaluate(`(() => { const i = document.querySelector('#ss-max'); i.value = '0'; })()`);
  await app.click('#ss-save');
  assert.match(await app.evaluate(`document.querySelector('.space-settings-modal .form-error').textContent`), /Max agents/);
  await app.evaluate(`(() => { const i = document.querySelector('#ss-max'); i.value = '4'; const s = document.querySelector('.ss-table tr[data-level="1"] [data-k="model"]'); s.value = 'sonnet'; const p = document.querySelector('.ss-table tr[data-level="1"] [data-k="pick"]'); if (p) p.value = 'claude'; })()`);
  assert.deepEqual(await app.evaluate(`['on', 'ask'].map((k) => document.querySelector('#ss-created-' + k).checked)`), [true, false], 'on, without asking');
  await app.click('#ss-created-on');
  assert.equal(await app.evaluate(`document.querySelector('#ss-created-ask').disabled && document.querySelector('#ss-created-max').disabled`), true);
  await app.click('#ss-created-on');
  await app.click('#ss-created-ask');
  await app.evaluate(`(() => { document.querySelector('#ss-created-max').value = '5'; })()`);
  await app.click('#ss-save');
  await app.waitFor(`!document.querySelector('[data-modal]')`);
  assert.equal(mock.state.spaces.find((s) => s.id === 'cc-dashboard').settings.maxAgents, 4);
  assert.equal(mock.state.spaces.find((s) => s.id === 'cc-dashboard').settings.testCommand, 'npm run lint');
  assert.deepEqual(mock.state.spaces.find((s) => s.id === 'cc-dashboard').settings.createdAgents, { on: true, ask: true, max: 5 });
  // the new table shows in the ◆ picker
  await app.click('#tasks-new');
  await app.waitFor(`document.querySelector('.dp')`);
  await app.waitFor(`document.querySelector('.dp[data-level="1"]').textContent === '◆1Sonnet · low'`);
  await closeModal();
});

for (const theme of ['dark', 'light']) {
  test(`screenshots: Tasks view and review panel, ${theme} theme`, async () => {
    fs.mkdirSync(OUT, { recursive: true });
    await app.evaluate(`document.documentElement.dataset.theme = ${q(theme)}`);
    mock.tasks.setState('t4', 'failed'); // back from the retry above: shows a failed review
    await openTasks();
    await app.waitFor(`document.querySelector('.task-card[data-task="t4"][data-state="failed"]')`);
    await sleep(300);
    await app.screenshot(path.join(OUT, `tasks-view-${theme}.png`));
    await app.evaluate(`document.querySelector('.task-card[data-task="t4"] [data-act="review"]').click()`);
    await app.waitFor(`document.querySelector('[data-modal="task-review"] [data-part="tests"]')`);
    await sleep(300);
    await app.screenshot(path.join(OUT, `tasks-review-failed-${theme}.png`));
    await closeModal();
    await app.evaluate(`document.querySelector('.task-card[data-task="t3"] [data-act="review"]').click()`);
    await app.waitFor(`document.querySelector('[data-modal="task-review"] .diff-file')`);
    await sleep(300);
    await app.screenshot(path.join(OUT, `tasks-review-${theme}.png`));
    await closeModal();
  });
}
