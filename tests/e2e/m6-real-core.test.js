// @ts-check
'use strict';
/**
 * M6 against the REAL core: fake Claude writes each subagent's own transcript (agent-<id>.jsonl) and the app shows
 * subagents like agents: sidebar card with tokens and a context bar, a grid tile with live lines, a tab with the
 * conversation, "Open <parent>", fold into "✓ N done" with "Show finished", Ctrl+K. A second test covers an outside
 * session's subagent (read-only, from the transcript files the core tails). Temp CC_HOME and CLAUDE_CONFIG_DIR.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const h = require('./helpers');
const { launchApp } = require('../../packages/app/src/renderer/dev/cdp.js');
const { projectDirName } = require('../../packages/core/src/transcript.js');

const skip = h.missingPieces();
const REGISTRY = path.join(h.REPO, 'tests', 'fake-claude-registry', 'claude.js');
const q = (/** @type {string} */ s) => JSON.stringify(s);

/** Core + app + rpc on one temp home; cleaned up by t.after. */
async function setup(/** @type {import('node:test').TestContext} */ t, /** @type {Record<string,string>} */ env = {}) {
  const ccHome = h.makeCcHome();
  const folder = path.join(ccHome, 'space-folder');
  fs.mkdirSync(folder, { recursive: true });
  const fullEnv = { CC_EXTERNAL_POLL_MS: '200', CC_EXTERNAL_TAIL_MS: '200', ...env };
  /** @type {any[]} */ const closers = [];
  t.after(async () => {
    for (const c of closers.reverse()) { try { await c(); } catch { /* best effort */ } }
    h.removeCcHome(ccHome);
  });
  const core = await h.startCore({ ccHome, env: fullEnv, name: 'm6-real' });
  closers.push(() => core.stop());
  const rpc = await h.connectRpc(core.info);
  closers.push(() => rpc.close());
  await rpc.call('hello', { clientName: 'e2e-m6' });
  const space = await rpc.call('spaces.add', { path: folder, name: 'Real Space' });
  const app = await launchApp({ env: h.testEnv({ ccHome, env: fullEnv }), size: '1280x800' });
  closers.push(() => app.close());
  await app.waitFor(`document.querySelector('.space[data-space=${q(space.id)}]')`, 20000);
  return { ccHome, folder, core, rpc, space, app, closers, configDir: path.join(ccHome, 'claude-config') };
}

test('real core: subagents are cards, tiles with live lines and a conversation tab; they fold away when done', { skip: skip || false, timeout: 180000 }, async (t) => {
  // background subagents stay up 9 s, long enough to look at them while they run
  const { rpc, space, app } = await setup(t, { CC_FAKE_SUBAGENT_MS: '9000' });
  await app.click(`.space[data-space=${q(space.id)}]`);
  await app.waitFor(`window.__cc.snapshot().view === 'grid'`);
  const agent = await rpc.call('agents.create', { spaceId: space.id, name: 'boss', prompt: 'please run subagents:2 bg' });
  const A = q(agent.id);
  const T1 = 'Count files here';

  // sidebar card: title, model, tokens, a context bar
  const group = `.sub-group[data-agent=${A}]`;
  await app.waitFor(`document.querySelectorAll('${group} .sub-card').length === 2`, 20000);
  const card = `${group} .sub-card[aria-label*="${T1}"]`;
  await app.waitFor(`document.querySelector(${q(`${card} .sub-tokens`)})`, 15000);
  assert.match(await app.evaluate(`document.querySelector(${q(card)}).textContent`), /Count files here/);
  assert.match(await app.evaluate(`document.querySelector(${q(`${card} .sub-card-model`)}).textContent`), /Haiku/);
  assert.match(await app.evaluate(`document.querySelector(${q(`${card} .sub-tokens`)}).textContent`), /\d.* tok/);
  assert.equal(await app.evaluate(`document.querySelectorAll(${q(`${card} .gauge-bar`)}).length`), 1, 'a context bar');

  // grid: a running subagent is a tile right after its parent, with live transcript lines
  await app.waitFor(`document.querySelectorAll('.tile.sub-tile.st-running[data-sub-agent=${A}]').length === 2`, 15000);
  assert.equal(await app.evaluate(`document.querySelector('.tile[data-agent=${A}]').nextElementSibling.dataset.subAgent`), agent.id, 'right after its parent');
  const tileSel = `.tile.sub-tile[data-sub-agent=${A}]`;
  await app.waitFor(`[...document.querySelectorAll(${q(`${tileSel} .sub-line`)})].some((n) => /ls/.test(n.textContent))`, 15000);

  // click: the subagent's tab with the whole conversation
  await app.evaluate(`[...document.querySelectorAll(${q(tileSel)})].find((n) => /Count files here/.test(n.textContent)).click()`);
  await app.waitFor(`document.querySelector('.tab.sub-tab.active') && document.querySelector('.subagent-view .sv-line')`, 10000);
  assert.equal(await app.evaluate(`window.__cc.snapshot().view`), 'terminals');
  assert.match(await app.evaluate(`document.querySelector('.pane-head .pane-title').textContent`), /Count files here/);
  await app.waitFor(`/Do this: Count files here/.test(document.querySelector('.subagent-view .sv-conv').textContent)`, 10000);
  await app.waitFor(`document.querySelectorAll('.subagent-view .sv-tool').length >= 1`, 10000);
  assert.equal(await app.evaluate(`document.querySelectorAll('.subagent-view .sv-text.final').length`), 0, 'no final answer while it runs');
  // new lines arrive live: the Read, its result and the final answer
  await app.waitFor(`document.querySelector('.subagent-view .sv-text.final')`, 30000);
  assert.match(await app.evaluate(`document.querySelector('.subagent-view .sv-text.final').textContent`), /Done: Count files here/);
  assert.ok(await app.evaluate(`document.querySelectorAll('.subagent-view .sv-tool').length`) >= 2, 'the Read arrived live');
  assert.ok(await app.evaluate(`document.querySelectorAll('.subagent-view .sv-tool_result').length`) >= 1);

  // "Open boss" focuses the parent
  await app.click('.subagent-view .sv-input .btn');
  await app.waitFor(`document.querySelector('.tab[data-agent=${A}].active')`, 10000);
  assert.equal(await app.evaluate(`window.__cc.snapshot().layout.panes[window.__cc.snapshot().layout.focused]`), agent.id);

  // both finish: they fold into "✓ 2 done"; "Show finished" brings them back
  await app.press('G', { ctrl: true, shift: true, code: 'KeyG' });
  await app.waitFor(`window.__cc.snapshot().view === 'grid'`);
  await app.waitFor(`document.querySelectorAll('.tile.sub-tile[data-sub-agent=${A}]').length === 0 && /2 done/.test((document.querySelector('.tile[data-agent=${A}] .tile-subs .sub-pill.done') || {}).textContent || '')`, 40000);
  assert.match(await app.evaluate(`document.querySelector('.sub-group[data-agent=${A}] .sub-done-toggle').textContent`), /✓ 2 done/);
  await app.click(`.tile[data-agent=${A}] .sub-show-finished`);
  await app.waitFor(`document.querySelectorAll('.tile.sub-tile.st-done[data-sub-agent=${A}]').length === 2`, 10000);
  await app.click(`.tile[data-agent=${A}] .sub-show-finished`);
  await app.waitFor(`document.querySelectorAll('.tile.sub-tile[data-sub-agent=${A}]').length === 0`, 10000);

  // Ctrl+K lists it, and picking it opens its tab
  await app.press('k', { ctrl: true });
  await app.waitFor(`document.querySelector('.quick-switcher')`);
  await app.evaluate(`(() => { const i = document.getElementById('qs-input'); i.value = 'token call'; i.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  await app.waitFor(`document.querySelectorAll('.qs-sub').length === 1`, 5000);
  assert.match(await app.evaluate(`document.querySelector('.qs-sub').textContent`), /Find token call sites.*subagent of boss/);
  await app.press('Enter');
  await app.waitFor(`document.querySelector('.tab.sub-tab.active') && /Find token call sites/.test(document.querySelector('.pane-head .pane-title').textContent)`, 10000);
  await app.waitFor(`document.querySelector('.subagent-view .sv-text.final')`, 10000);
});

test('real core: an outside session\'s subagent opens read-only (conversation, live lines, Open goes to its activity)', { skip: skip || false, timeout: 120000 }, async (t) => {
  const { folder, space, app, closers, configDir } = await setup(t);
  const sessionId = 'bbbbbbbb-1111-4222-8333-444444444444';
  const ext = `ext:${sessionId}`;
  const dir = path.join(configDir, 'projects', projectDirName(folder));
  const subDir = path.join(dir, sessionId, 'subagents');
  fs.mkdirSync(subDir, { recursive: true });
  const now = () => new Date().toISOString();
  const row = (/** @type {string} */ type, /** @type {any} */ content, /** @type {any} */ extra = {}) => JSON.stringify({ type, isSidechain: true, timestamp: now(), message: { role: type, content, ...extra } }) + '\n';
  fs.writeFileSync(path.join(dir, `${sessionId}.jsonl`), JSON.stringify({ type: 'user', timestamp: now(), message: { role: 'user', content: 'review the threads' } }) + '\n');
  const SID = 'ab12cd34';
  const file = path.join(subDir, `agent-${SID}.jsonl`);
  fs.writeFileSync(path.join(subDir, `agent-${SID}.meta.json`), JSON.stringify({ agentType: 'Explore', description: 'Collect review threads', requestShape: 'background', model: 'claude-haiku-4-5' }));
  fs.writeFileSync(file, row('user', 'Collect the open review threads')
    + row('assistant', [{ type: 'tool_use', id: 'tg1', name: 'Grep', input: { pattern: 'TODO' } }], { id: 'm1', model: 'claude-haiku-4-5', usage: { input_tokens: 2, output_tokens: 8, cache_creation_input_tokens: 40, cache_read_input_tokens: 100 } })
    + row('user', [{ type: 'tool_result', tool_use_id: 'tg1', content: 'src/a.js:1: TODO', is_error: false }]));
  const proc = spawn(process.execPath, [REGISTRY, '--session', sessionId, '--cwd', folder, '--name', 'Outside work', '--entrypoint', 'vscode', '--status', 'busy'], {
    env: { ...process.env, CLAUDE_CONFIG_DIR: configDir }, stdio: ['pipe', 'pipe', 'ignore'],
  });
  closers.push(() => { try { proc.kill('SIGKILL'); } catch { /* gone */ } });
  await new Promise((resolve, reject) => {
    proc.once('error', reject);
    proc.stdout.on('data', (d) => { if (String(d).includes('READY')) resolve(undefined); });
    proc.once('exit', () => reject(new Error('fake outside session exited early')));
  });

  await app.click(`.space[data-space=${q(space.id)}]`);
  const sub = `.ext-block .sub-group .sub-card[data-sub=${q(SID)}]`;
  await app.waitFor(`document.querySelector(${q(sub)})`, 20000);
  assert.match(await app.evaluate(`document.querySelector(${q(sub)}).textContent`), /Collect review threads/);
  await app.waitFor(`document.querySelector(${q(`${sub} .sub-tokens`)})`, 10000);
  await app.click(sub);
  const tab = `sub:${ext}/${SID}`;
  await app.waitFor(`document.querySelector('.tab.sub-tab[data-agent=${q(tab)}].active') && document.querySelector('.subagent-view .sv-line')`, 10000);
  assert.match(await app.evaluate(`document.querySelector('.pane-head .sv-parent-link').textContent`), /subagent of Outside work/);
  await app.waitFor(`/Collect the open review threads/.test(document.querySelector('.subagent-view .sv-conv').textContent) && /TODO/.test(document.querySelector('.subagent-view .sv-conv').textContent)`, 10000);
  assert.match(await app.evaluate(`document.querySelector('.subagent-view .sv-input').textContent`), /Run by Outside work/);
  assert.equal(await app.evaluate(`document.querySelectorAll('.subagent-view textarea, .subagent-view input').length`), 0, 'read-only: nothing to type into');
  // a new line shows up live
  fs.appendFileSync(file, row('assistant', [{ type: 'text', text: 'Three threads are open' }], { id: 'm2', model: 'claude-haiku-4-5', usage: { input_tokens: 2, output_tokens: 12, cache_creation_input_tokens: 0, cache_read_input_tokens: 150 } }));
  await app.waitFor(`/Three threads are open/.test(document.querySelector('.subagent-view .sv-conv').textContent)`, 15000);
  // "Open <parent>" for an outside session opens its activity drawer
  await app.click('.subagent-view .sv-input .btn');
  await app.waitFor(`!document.getElementById('activity-drawer').hidden`, 10000);
  assert.deepEqual(await app.evaluate('window.__cc.activityFor()'), { agentId: ext });
});
