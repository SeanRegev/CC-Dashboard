#!/usr/bin/env node
// @ts-check
'use strict';
/**
 * The M4 README pictures, from the mock core (seeded subagents with models, account limits and cost totals):
 *   subagents.png  the cc-dashboard grid with subagent cards under the tiles and child cards in the sidebar
 *   usage.png      the Usage view, with the 5-hour / weekly meter in the top bar
 *
 *   Linux:   xvfb-run -a -s "-screen 0 1920x1080x24" node scripts/readme-screenshots-m4.js [outDir]
 *   Windows: node scripts/readme-screenshots-m4.js [outDir]
 * Default outDir: docs/images. No Claude is called.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { startMockCore } = require('../packages/app/src/renderer/dev/mock-core.js');
const { launchApp, sleep } = require('../packages/app/src/renderer/dev/cdp.js');

const OUT = path.resolve(process.argv[2] || path.join(__dirname, '..', 'docs', 'images'));
const FREEZE = `(() => { const s = document.createElement('style'); s.textContent = '*,*::before,*::after{animation:none!important;transition:none!important}'; document.head.append(s); })()`;

async function main() {
  fs.mkdirSync(OUT, { recursive: true });
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-shots-m4-'));
  const mock = await startMockCore({ home, static: true });
  const app = await launchApp({ env: { CC_HOME: home }, size: '1440x900' });
  try {
    await app.waitFor(`document.querySelectorAll('.agent-card').length > 0`);
    await app.evaluate(FREEZE);
    await app.press('g', { ctrl: true, shift: true, code: 'KeyG' });
    await app.waitFor(`document.querySelectorAll('.tile .sub-card').length > 0 && document.querySelectorAll('.sub-group .sub-card').length > 0 && !!document.getElementById('usage-meter')`);
    await sleep(600);
    await app.screenshot(path.join(OUT, 'subagents.png'));
    console.log(path.join(OUT, 'subagents.png'));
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
  } finally {
    await app.close();
    await mock.close();
    fs.rmSync(home, { recursive: true, force: true });
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
