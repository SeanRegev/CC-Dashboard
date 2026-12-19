'use strict';
// Track C (M5): the review gate's pure parts.
const test = require('node:test');
const assert = require('node:assert/strict');
const { parseVerdict, reviewPrompt, VERDICT_ASK } = require('../../packages/core/src/orchestrate/review');

test('parseVerdict: the last VERDICT line wins; markdown around it is fine; notes are the rest', () => {
  assert.deepEqual(parseVerdict('Looks fine.\nVERDICT: PASS'), { verdict: 'pass', notes: 'Looks fine.' });
  assert.deepEqual(parseVerdict('**VERDICT: FAIL** missing test\nAdd one for the empty case.'),
    { verdict: 'fail', notes: 'missing test\nAdd one for the empty case.' });
  assert.deepEqual(parseVerdict('VERDICT: PASS at first\nbut then\n- **Verdict**: fail — the loop is off by one'),
    { verdict: 'fail', notes: 'VERDICT: PASS at first\nbut then\nthe loop is off by one' });
  assert.equal(parseVerdict('No verdict here. PASS.'), null);
  assert.equal(parseVerdict('VERDICT: maybe'), null);
  assert.equal(parseVerdict(''), null);
});

test('reviewPrompt: task, stat and patch, the verdict ask; a long patch is cut and says so', () => {
  const task = { title: 'Fix the loop', body: 'In utils.js.' };
  const d = { base: 'main', branch: 'cc/w', stat: [{ file: 'utils.js', added: 2, removed: 1 }], patch: 'diff --git a/utils.js b/utils.js\n+x\n', truncated: false };
  const p = reviewPrompt(task, d);
  assert.match(p, /Task: Fix the loop\nIn utils\.js\./);
  assert.match(p, /git diff main\.\.\.cc\/w --stat/);
  assert.match(p, / utils\.js \| \+2 -1\n 1 file changed, \+2 -1/);
  assert.match(p, /Patch:\ndiff --git a\/utils\.js/);
  assert.ok(p.endsWith(VERDICT_ASK));
  assert.doesNotMatch(p, /truncated/);
  assert.doesNotMatch(p, /permission/i, 'the fake Claude treats that word as a permission prompt');
  const long = reviewPrompt(task, { ...d, patch: 'x'.repeat(50000) });
  assert.ok(long.length < 20000, `prompt stays short enough for a command line (${long.length})`);
  assert.match(long, /\[The patch was truncated\. Run "git diff main" in this folder to see all of it\.\]/);
  assert.match(reviewPrompt(task, { ...d, truncated: true }), /The patch was truncated/);
});

test('a gate that cannot start is tried once more before it fails (M5 real-Claude check)', async (t) => {
  // The retry timer is unref'd (right for the core); here nothing else keeps Node alive while it waits.
  const keepAlive = setInterval(() => {}, 1000);
  t.after(() => clearInterval(keepAlive));
  const { Review } = require('../../packages/core/src/orchestrate/review');
  const { EventEmitter } = require('events');
  /** @param {number} failures */
  const coreWith = (failures) => {
    const core = Object.assign(new EventEmitter(), {
      env: { CC_REVIEW_RETRY_MS: '20' },
      agents: new Map([['w', { id: 'w', worktree: 'x', branch: 'cc/w' }]]),
      spaces: new Map(),
      worktrees: { hasWorktree: () => true, diff: async () => { if (failures-- > 0) throw new Error('git diff failed'); return { stat: [], patch: '' }; } },
      tasks: { changed() {} },
    });
    return core;
  };
  const run = (/** @type {any} */ core) => new Promise((resolve) => new Review(core).review({ id: 't', agentId: 'w', attempts: 1, spaceId: 's' }, resolve));
  assert.deepEqual(await run(coreWith(1)), { verdict: 'pass', notes: 'no changes' }, 'one hiccup: the retry runs the gate');
  const twice = /** @type {any} */ (await run(coreWith(2)));
  assert.equal(twice.verdict, 'fail');
  assert.match(twice.notes, /^The review could not run: git diff failed/);
});

test('a reviewer needs Claude: at its limit, or without Claude, the user reviews', () => {
  const { Review } = require('../../packages/core/src/orchestrate/review');
  const soon = Date.now() + 1e6;
  const free = (claude, codexOk, five, week) => Review.prototype.claudeFree.call({ core: {
    toolState: { get: () => ({ claude: { ok: claude }, codex: { ok: codexOk } }) },
    statusline: { usageGet: () => ({ limits: { fiveHour: { usedPct: five, resetsAt: soon }, sevenDay: { usedPct: week, resetsAt: soon } } }) } } });
  assert.deepEqual([free(true, true, 50, 50), free(true, true, 91, 0), free(true, true, 0, 91), free(true, false, 0, 91), free(false, true, 0, 0)], [true, false, false, true, false]);
});
