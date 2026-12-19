#!/usr/bin/env node
// @ts-check
'use strict';
/**
 * The M4 README pictures, from the mock core (seeded subagents with models, account limits and cost totals):
 *   subagents.png      the cc-dashboard grid with subagent tiles after their parents, and subagent cards in the sidebar
 *   subagent-view.png  a subagent opened in its own tab: its read-only conversation
 *   codeburn.png       the CodeBurn suggestions card, with made-up tips
 *   library.png, dashboards.png   the Library's Plugins tab and the Dashboards view, with example plugins
 *   activity.png   the activity drawer: a session and its subagents
 *   claude-or-codex.png, agents-start-agents.png   the difficulty table with both tools; a Claude agent and the Codex agent it started
 *   usage.png      the Usage view, with the 5-hour / weekly meter in the top bar
 *
 *   Linux:   xvfb-run -a -s "-screen 0 1920x1080x24" node scripts/readme-screenshots-m4.js [outDir]
 *   Windows: node scripts/readme-screenshots-m4.js [outDir]
 * Default outDir: docs/images. No Claude is called.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
// The demo projects are under the home folder: show a neutral one, not yours.
if (process.platform === 'win32') process.env.USERPROFILE = 'C:\\Users\\demo';
const { version } = require('../package.json');
const { startMockCore } = require('../packages/app/src/renderer/dev/mock-core.js');
const { launchApp, sleep } = require('../packages/app/src/renderer/dev/cdp.js');

const OUT = path.resolve(process.argv[2] || path.join(__dirname, '..', 'docs', 'images'));
const FREEZE = `(() => { const s = document.createElement('style'); s.textContent = '*,*::before,*::after{animation:none!important;transition:none!important}'; document.head.append(s); })()`;

const TIPS = [
  { id: 'read-first', title: 'Ask Claude to read a file before editing it', explanation: 'Many edits started without reading the file first, which causes retries. A short rule in CLAUDE.md helps.', severity: 'high', savings: { tokens: 991000, usd: 2.34 }, fixLabel: 'Add to CLAUDE.md:', fixText: 'Read a file before you edit it.' },
  { id: 'mcp', title: 'Remove MCP servers you never use', explanation: 'Three servers load in every session and were almost never called.', severity: 'medium', savings: { tokens: 597000, usd: 0.84 }, fixLabel: 'Run:', fixText: 'claude mcp remove <name>' },
  { id: 'output', title: 'Keep long command output short', explanation: 'A few commands printed thousands of lines into the conversation.', severity: 'low', savings: { tokens: 120000, usd: 0.21 }, fixLabel: 'Add to CLAUDE.md:', fixText: 'Pipe long output through tail.' },
];

async function main() {
  fs.mkdirSync(OUT, { recursive: true });
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-shots-m4-'));
  const mock = await startMockCore({ home, static: true, version, codeburn: TIPS });
  const app = await launchApp({ env: { CC_HOME: home }, size: '1440x900' });
  try {
    await app.waitFor(`document.querySelectorAll('.agent-card').length > 0`);
    await app.evaluate(FREEZE);
    await app.click('.agent-card[data-agent="docs-pass"]');
    await app.waitFor(`document.querySelectorAll('.cb-item').length === 3`);
    await sleep(600);
    await app.screenshot(path.join(OUT, 'codeburn.png'));
    console.log(path.join(OUT, 'codeburn.png'));
    await app.evaluate(`[...document.querySelectorAll('.codeburn-popup button, [data-testid="codeburn-popup"] button')].find((b) => /close|not now/i.test(b.getAttribute('aria-label') || b.title || '') || b.textContent.trim() === '\\u2715').click()`);
    await app.waitFor(`!document.querySelector('[data-testid="codeburn-popup"]')`);
    await app.press('g', { ctrl: true, shift: true, code: 'KeyG' });
    // M6: subagents as full tiles after their parent (with live lines) and as cards in the sidebar
    await app.waitFor(`document.querySelectorAll('.tile.sub-tile .sub-tile-body li').length > 0 && document.querySelectorAll('.sub-group .sub-card').length > 0 && !!document.getElementById('usage-meter')`);
    await sleep(600);
    await app.screenshot(path.join(OUT, 'subagents.png'));
    console.log(path.join(OUT, 'subagents.png'));
    // M6: a subagent opened like an agent, in its own tab with its read-only conversation
    await app.evaluate(`window.__cc.openSubagent('refactor-auth', 'a1f0c2e9d1b7a0001')`);
    await app.waitFor(`document.querySelectorAll('.subagent-view .sv-line').length > 4`);
    await sleep(600);
    await app.screenshot(path.join(OUT, 'subagent-view.png'));
    console.log(path.join(OUT, 'subagent-view.png'));
    await app.press('w', { ctrl: true, code: 'KeyW' });
    await app.press('u', { ctrl: true, shift: true, code: 'KeyU' });
    await app.waitFor(`document.querySelectorAll('.usage-table tr').length > 3`);
    await sleep(600);
    await app.screenshot(path.join(OUT, 'usage.png'));
    console.log(path.join(OUT, 'usage.png'));
    // M5: the Tasks view, then the review panel of the ready task (verdict, test result, diff)
    await app.press('k', { ctrl: true, shift: true, code: 'KeyK' });
    await app.waitFor(`document.querySelectorAll('.tasks-view [data-act="review"]').length > 0`);
    await sleep(600);
    await app.screenshot(path.join(OUT, 'tasks.png'));
    console.log(path.join(OUT, 'tasks.png'));
    await app.evaluate(`[...document.querySelectorAll('.tasks-view [data-act="review"]')].find((b) => /merge/i.test(b.textContent)).click()`);
    await app.waitFor(`!!document.querySelector('.review-modal') && document.querySelector('.review-modal').textContent.includes('cart.js')`);
    await sleep(600);
    await app.screenshot(path.join(OUT, 'review.png'));
    console.log(path.join(OUT, 'review.png'));
    await app.press('Escape');
    await app.click('#page-library');
    await app.click('.lib-tab[data-tab="plugins"]');
    await app.waitFor(`document.querySelectorAll('.view-library [data-plugin]').length > 0`);
    await sleep(600);
    await app.screenshot(path.join(OUT, 'library.png'));
    console.log(path.join(OUT, 'library.png'));
  } finally {
    await app.close();
    await mock.close();
    fs.rmSync(home, { recursive: true, force: true });
  }
  await bothTools();
}

/** 0.9: with Claude and Codex marked in Tools. */
async function bothTools() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-shots-m4-'));
  fs.writeFileSync(path.join(home, 'ui-settings.json'), JSON.stringify({ tools: { claude: true, codex: true, custom: false } }));
  const mock = await startMockCore({ home, static: true, version });
  const agent = (/** @type {string} */ id) => { const e = /** @type {any} */ (mock.state.agents.get(id)); return e.agent || e; };
  Object.assign(agent('api-client'), { provider: 'codex', model: 'gpt-6.2-sol', createdBy: 'fix-flaky-tests', picked: { difficulty: 3, why: 'Codex: score 3.1, Claude 5.0' } });
  const app = await launchApp({ env: { CC_HOME: home }, size: '1440x900' });
  try {
    await app.waitFor(`document.querySelectorAll('.agent-card').length > 0`);
    await app.evaluate(FREEZE);
    await app.view('dashboards');
    await app.waitFor(`document.querySelectorAll('.dash-grid .dash-name').length > 0`);
    await app.evaluate(`document.querySelector('.dash-grid').closest('.dash-main').querySelector('.dash-head').scrollIntoView()`);
    await sleep(600);
    await app.screenshot(path.join(OUT, 'dashboards.png'));
    console.log(path.join(OUT, 'dashboards.png'));
    await app.view('grid');
    await app.evaluate(`window.__cc.openActivity('refactor-auth')`);
    await app.waitFor(`!!document.querySelector('#activity-drawer:not([hidden])')`);
    await sleep(900);
    await app.screenshot(path.join(OUT, 'activity.png'));
    console.log(path.join(OUT, 'activity.png'));
    await app.press('Escape');
    await app.view('board');
    await app.waitFor(`document.querySelectorAll('.view-board .board-card').length > 3`);
    await sleep(600);
    await app.screenshot(path.join(OUT, 'agents-start-agents.png'));
    console.log(path.join(OUT, 'agents-start-agents.png'));
    await app.view('tasks');
    await app.click('#tasks-settings');
    await app.waitFor(`!!document.querySelector('.ss-math')`);
    await app.evaluate(`document.querySelector('.ss-math').open = true`);
    await sleep(600);
    await app.screenshot(path.join(OUT, 'claude-or-codex.png'));
    console.log(path.join(OUT, 'claude-or-codex.png'));
  } finally {
    await app.close();
    await mock.close();
    fs.rmSync(home, { recursive: true, force: true });
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
