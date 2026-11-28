// @ts-check
'use strict';
/**
 * Mock tasks, worktrees and space settings (contract v5) for the dev mock core (screenshots, e2e).
 * Owner: lead (M5 wave 0); the UI tracks may add seed data, keeping the shapes in protocol.js.
 *
 * Seed (cc-dashboard space, settings { testCommand: 'npm test', maxAgents: 3 }):
 *   ◆2 "Fix the typo in the CLI help"        ready   (agent docs-pass, review passed, tests exit 0)
 *   ◆3 "Retry flaky checkout tests"          running (agent fix-flaky-tests, worktree cc/fix-flaky-tests)
 *   ◆4 "Split auth middleware into modules"  review  (agent refactor-auth, reviewer refactor-auth-review)
 *   ◆3 "Add request logging"                 failed  (review: FAIL, tests exit 1)
 *   ◆1 "Bump the copyright year"             queued  (waitingFor: "the space's agent limit (3)")
 *   ◆5 "Design the plugin sandbox"           queued
 *   ◆2 "Remove the old screenshot script"    merged
 * Agents fix-flaky-tests, refactor-auth and docs-pass get AgentStatus.git (a worktree) and taskId.
 * Methods: spaces.update, tasks.*, worktree.diff / merge / discard. tasks.merge / worktree.merge on refactor-auth
 * answer `conflict`, to show that path. Without MOCK_STATIC the running task's git status grows every few ticks.
 */

const DIFF = `diff --git a/src/cart.js b/src/cart.js
--- a/src/cart.js
+++ b/src/cart.js
@@ -12,7 +12,9 @@ export async function updateCart(items) {
   const total = sum(items);
-  await sleep(200);
+  // wait for the debounced recalculation instead of a fixed sleep
+  await recalculated();
   return total;
 }
diff --git a/tests/checkout/cart.spec.js b/tests/checkout/cart.spec.js
--- a/tests/checkout/cart.spec.js
+++ b/tests/checkout/cart.spec.js
@@ -80,6 +80,7 @@ test('applies the coupon', async () => {
+  vi.useFakeTimers();
   await updateCart([item]);
   expect(total()).toBe(18);
 });
`;

/**
 * @param {{broadcast:(e:string,d:any)=>void, fail:(c:string,m:string)=>Error, ERRORS:any, state:any,
 *          setStatus:(id:string, patch:any)=>void, static?: boolean, now?: number}} ctx
 */
function taskMethods(ctx) {
  const now = ctx.now || Date.now();
  const cc = ctx.state.spaces.find((/** @type {any} */ s) => s.id === 'cc-dashboard');
  if (cc) cc.settings = { testCommand: 'npm test', maxAgents: 3 };
  /** @type {any[]} */
  const tasks = [];
  let n = 0;
  /** @param {any} t */
  const add = (t) => {
    const task = { id: `t${++n}`, spaceId: 'cc-dashboard', body: '', attempts: 1, createdAt: now - (20 - n) * 60e3, updatedAt: now - (10 - n) * 30e3, ...t };
    tasks.push(task);
    return task;
  };
  if (cc) {
    add({ title: 'Fix the typo in the CLI help', difficulty: 2, state: 'ready', agentId: 'docs-pass', summary: 'DONE: fixed "recieve" in --help and the README.',
      review: { verdict: 'pass', notes: 'The change matches the task. No other text changed.', tests: { command: 'npm test', code: 0, tail: '42 passing (3s)' } } });
    add({ title: 'Retry flaky checkout tests', difficulty: 3, state: 'running', agentId: 'fix-flaky-tests',
      body: 'The checkout tests fail about 1 in 5 runs. Find out why and fix it.' });
    add({ title: 'Split auth middleware into modules', difficulty: 4, state: 'review', agentId: 'refactor-auth', reviewerId: 'refactor-auth-review' });
    add({ title: 'Add request logging', difficulty: 3, state: 'failed', attempts: 2,
      review: { verdict: 'fail', notes: 'Logs the Authorization header in plain text (src/log.js:14). Mask it.', tests: { command: 'npm test', code: 1, tail: '1 failing\n  log › masks secrets\n  AssertionError: expected "Bearer abc" to be "Bearer ***"' } } });
    add({ title: 'Bump the copyright year', difficulty: 1, state: 'queued', waitingFor: "the space's agent limit (3)" });
    add({ title: 'Design the plugin sandbox', difficulty: 5, state: 'queued', waitingFor: "the space's agent limit (3)",
      body: 'How should plugin dashboards run untrusted code? Write a short design in docs/.' });
    add({ title: 'Remove the old screenshot script', difficulty: 2, state: 'merged', summary: 'DONE: removed scripts/old-shots.js.' });
  }
  /** @type {Record<string, any>} agentId → GitStatus */
  const git = {
    'fix-flaky-tests': { branch: 'cc/fix-flaky-tests', base: 'main', ahead: 2, behind: 0, dirty: 1, files: 2, updatedAt: now },
    'refactor-auth': { branch: 'cc/refactor-auth', base: 'main', ahead: 5, behind: 3, dirty: 0, files: 7, updatedAt: now },
    'docs-pass': { branch: 'cc/docs-pass', base: 'main', ahead: 1, behind: 0, dirty: 0, files: 2, updatedAt: now },
  };
  for (const [id, g] of Object.entries(git)) {
    const e = ctx.state.agents.get(id);
    if (!e) continue;
    e.status.git = g;
    e.agent.branch = g.branch;
    e.agent.worktree = `${e.agent.cwd}${e.agent.cwd.includes('\\') ? '\\' : '/'}.cc-dashboard${e.agent.cwd.includes('\\') ? '\\' : '/'}worktrees${e.agent.cwd.includes('\\') ? '\\' : '/'}${id}`;
    const t = tasks.find((x) => x.agentId === id && x.state !== 'merged');
    if (t) e.status.taskId = t.id;
  }

  const copy = (/** @type {any} */ t) => JSON.parse(JSON.stringify(t));
  const changed = (/** @type {any} */ t) => { t.updatedAt = Date.now(); ctx.broadcast('task.changed', { task: copy(t) }); return copy(t); };
  /** @param {any} p */
  const need = (p) => {
    const t = tasks.find((x) => x.id === (p && p.id));
    if (!t) throw ctx.fail(ctx.ERRORS.NOT_FOUND, `no task ${p && p.id}`);
    return t;
  };
  /** @param {any} p */
  const needWorktree = (p) => {
    const e = ctx.state.agents.get(p && p.agentId);
    if (!e) throw ctx.fail(ctx.ERRORS.NOT_FOUND, `no agent ${p && p.agentId}`);
    if (!git[e.agent.id]) throw ctx.fail(ctx.ERRORS.BAD_REQUEST, `${e.agent.id} has no worktree`);
    return e;
  };
  /** @param {any} e */
  const mergeAgent = (e) => {
    if (e.agent.id === 'refactor-auth') throw ctx.fail(ctx.ERRORS.CONFLICT, 'Merge conflict in src/middleware/auth.js, src/routes/login.js. Nothing was merged.');
    delete git[e.agent.id];
    delete e.status.git;
    ctx.setStatus(e.agent.id, { git: undefined });
    return { ok: true, commit: 'a1b2c3d' };
  };

  const methods = {
    'spaces.update': (/** @type {any} */ p) => {
      const s = ctx.state.spaces.find((/** @type {any} */ x) => x.id === (p && p.id));
      if (!s) throw ctx.fail(ctx.ERRORS.NOT_FOUND, `no space ${p && p.id}`);
      if (!p.settings || typeof p.settings !== 'object') throw ctx.fail(ctx.ERRORS.BAD_REQUEST, 'settings must be an object');
      const next = { ...(s.settings || {}) };
      for (const [k, v] of Object.entries(p.settings)) { if (v === null) delete next[k]; else next[k] = v; }
      s.settings = next;
      ctx.broadcast('space.changed', { spaces: ctx.state.spaces });
      return { ...s };
    },
    'tasks.list': (/** @type {any} */ p) => tasks.filter((t) => !(p && p.spaceId) || t.spaceId === p.spaceId).map(copy),
    'tasks.create': (/** @type {any} */ p) => {
      if (!p || !ctx.state.spaces.some((/** @type {any} */ s) => s.id === p.spaceId)) throw ctx.fail(ctx.ERRORS.NOT_FOUND, `no space ${p && p.spaceId}`);
      if (typeof p.title !== 'string' || !p.title.trim()) throw ctx.fail(ctx.ERRORS.BAD_REQUEST, 'title is required');
      const d = p.difficulty === undefined ? 3 : p.difficulty;
      if (![1, 2, 3, 4, 5].includes(d)) throw ctx.fail(ctx.ERRORS.BAD_REQUEST, 'difficulty must be 1..5');
      const t = add({ spaceId: p.spaceId, title: p.title.trim().slice(0, 120), body: p.body || '', difficulty: d, role: p.role, state: 'queued',
        waitingFor: "the space's agent limit (3)", createdAt: Date.now() });
      return changed(t);
    },
    'tasks.update': (/** @type {any} */ p) => {
      const t = need(p);
      if (t.state !== 'queued') throw ctx.fail(ctx.ERRORS.NOT_READY, 'only a queued task can be edited');
      for (const k of ['title', 'body', 'difficulty', 'role']) if (p[k] !== undefined) t[k] = p[k];
      return changed(t);
    },
    'tasks.cancel': (/** @type {any} */ p) => {
      const t = need(p);
      if (['merged', 'cancelled'].includes(t.state)) throw ctx.fail(ctx.ERRORS.NOT_READY, `task is ${t.state}`);
      t.state = 'cancelled';
      delete t.waitingFor;
      return changed(t);
    },
    'tasks.retry': (/** @type {any} */ p) => {
      const t = need(p);
      if (!['failed', 'ready'].includes(t.state)) throw ctx.fail(ctx.ERRORS.NOT_READY, `task is ${t.state}`);
      t.state = 'running';
      t.attempts += 1;
      return changed(t);
    },
    'tasks.merge': (/** @type {any} */ p) => {
      const t = need(p);
      if (t.state !== 'ready') throw ctx.fail(ctx.ERRORS.NOT_READY, 'only a ready task can be merged');
      const e = t.agentId && ctx.state.agents.get(t.agentId);
      if (e && git[e.agent.id]) mergeAgent(e);
      t.state = 'merged';
      return changed(t);
    },
    'worktree.diff': (/** @type {any} */ p) => {
      const e = needWorktree(p);
      const g = git[e.agent.id];
      return { base: g.base, branch: g.branch, stat: [{ file: 'src/cart.js', added: 2, removed: 1 }, { file: 'tests/checkout/cart.spec.js', added: 1, removed: 0 }], patch: DIFF, truncated: false };
    },
    'worktree.merge': (/** @type {any} */ p) => mergeAgent(needWorktree(p)),
    'worktree.discard': (/** @type {any} */ p) => {
      const e = needWorktree(p);
      delete git[e.agent.id];
      ctx.setStatus(e.agent.id, { git: undefined, state: 'stopped' });
      return true;
    },
  };

  let tick = 0;
  function step() {
    tick++;
    const g = git['fix-flaky-tests'];
    if (!g || tick % 3) return;
    g.dirty = (g.dirty % 4) + 1;
    g.updatedAt = Date.now();
    ctx.setStatus('fix-flaky-tests', { git: { ...g } });
  }

  /** Test hook (M5 E): move a task to a state and announce it, e.g. refactor-auth's task to ready to show the merge conflict. @param {string} id @param {string} state */
  const setState = (id, state) => { const t = need({ id }); t.state = state; delete t.waitingFor; return changed(t); };

  return { methods, step, tasks, git, setState };
}

module.exports = { taskMethods };
