// @ts-check
'use strict';
/** End-to-end (M5 D): the top-bar meter shows "5h reset" by itself when the window's reset time passes. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { startMockCore } = require('../../packages/app/src/renderer/dev/mock-core.js');
const { launchApp } = require('../../packages/app/src/renderer/dev/cdp.js');

test('the meter redraws as "reset" when the reset time passes, with no other event to trigger it', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-e2e-meter-'));
  const mock = await startMockCore({ home, static: true, usage: 'normal' });
  const app = await launchApp({ env: { CC_HOME: home }, size: '1280x800' });
  try {
    await app.waitFor(`document.getElementById('usage-meter')`);
    const now = Date.now();
    mock.usage.setLimits({ fiveHour: { usedPct: 62, resetsAt: now + 2500 }, sevenDay: { usedPct: 31, resetsAt: now + 3 * 86400e3 }, updatedAt: now });
    await app.waitFor(`/5h 62%/.test(document.getElementById('usage-meter').innerText)`);
    assert.doesNotMatch(await app.evaluate(`document.getElementById('usage-meter').innerText`), /5h reset/);
    // nothing else happens: no event, no click. The timer alone must flip it.
    await app.waitFor(`/5h reset/.test(document.getElementById('usage-meter').innerText)`, 8000);
    assert.match(await app.evaluate(`document.getElementById('usage-meter').innerText`), /wk 31%|week 31%/i);
  } finally {
    await app.close();
    await mock.close();
    fs.rmSync(home, { recursive: true, force: true });
  }
});
