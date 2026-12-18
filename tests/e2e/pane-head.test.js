// @ts-check
'use strict';
/** The header of a terminal pane with a permission prompt: its buttons never overlap, also in a narrow split. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { startMockCore } = require('../../packages/app/src/renderer/dev/mock-core.js');
const { launchApp, sleep } = require('../../packages/app/src/renderer/dev/cdp.js');

for (const size of ['1024x768', '1100x700', '1440x900']) {
  test(`pane header: nothing overlaps or is cut, one pane and split, ${size}`, async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-e2e-ph-'));
    const mock = await startMockCore({ home, static: true });
    const app = await launchApp({ env: { CC_HOME: home }, size });
    try {
      await app.waitFor(`document.querySelector('.agent-card[data-agent="refactor-auth"]')`);
      await app.click('.agent-card[data-agent="refactor-auth"]');
      for (const split of [false, true]) {
        if (split) await app.press('\\', { ctrl: true });
        await app.waitFor(`document.querySelectorAll('.pane').length === ${split ? 2 : 1} && document.querySelector('.pane-head .appr-deny')`);
        await sleep(300);
        const bad = await app.evaluate(`(() => {
          const head = document.querySelector('.pane-head .appr-deny').closest('.pane-head');
          const right = head.getBoundingClientRect().right;
          const items = [...head.querySelectorAll('button, .pane-title, .appr-what, .role-badge')].filter((e) => e.offsetWidth)
            .map((e) => ({ n: e.className, r: e.getBoundingClientRect(), e }));
          const bad = items.filter((x) => x.r.right > right + 1).map((x) => 'cut: ' + x.n);
          items.forEach((a, i) => items.slice(i + 1).forEach((b) => {
            if (a.e.contains(b.e) || b.e.contains(a.e)) return;
            if (a.r.right > b.r.left + 1 && b.r.right > a.r.left + 1 && a.r.bottom > b.r.top + 1 && b.r.bottom > a.r.top + 1) bad.push(a.n + ' over ' + b.n);
          }));
          return bad;
        })()`);
        assert.deepEqual(bad, [], split ? 'split' : 'one pane');
      }
    } finally {
      await app.close();
      await mock.close();
      fs.rmSync(home, { recursive: true, force: true });
    }
  });
}
