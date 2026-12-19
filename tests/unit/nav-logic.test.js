// @ts-check
const { test, before } = require('node:test');
const assert = require('node:assert/strict');

const R = '../../packages/app/src/renderer/';
/** @type {any} */ let N;
/** @type {any} */ let dom;
/** @type {any} */ let roles;
before(async () => { N = await import(`${R}components/nav-logic.js`); dom = await import(`${R}dom.js`); roles = await import(`${R}roles.js`); });

const NAMES = ['terminals', 'grid', 'board', 'inbox', 'tasks', 'dashboards'];
const LABELS = { terminals: ['Terminals', 'T'], grid: ['Grid', 'G'], board: ['Board', 'B'], inbox: ['Inbox', 'I'], tasks: ['Tasks', 'K'], dashboards: ['Dashboards', 'D'] };

test('pageItems: Agents stands for the three layouts and opens the one used last', () => {
  const p = N.pageItems(NAMES, LABELS, 'grid', 0, 'grid');
  assert.deepEqual(p.map((/** @type {any} */ x) => x.id), ['agents', 'inbox', 'tasks', 'dashboards']);
  assert.deepEqual(p[0], { id: 'agents', view: 'grid', label: 'Agents', key: 'G', on: true, count: 0 });
  const q = N.pageItems(NAMES, LABELS, 'tasks', 0, 'board');
  assert.equal(q[0].view, 'board');
  assert.deepEqual(q.filter((/** @type {any} */ x) => x.on).map((/** @type {any} */ x) => x.id), ['tasks']);
});

test('pageItems: only the Inbox carries how many agents need you', () => {
  assert.deepEqual(N.pageItems(NAMES, LABELS, 'grid', 3, 'grid').map((/** @type {any} */ x) => x.count), [0, 3, 0, 0]);
});

test('every page, layout, role, subagent type and custom choice has an icon that exists', () => {
  const known = (/** @type {string} */ n) => assert.ok(dom.ICONS[n], `icon ${n}`);
  Object.values(N.VIEW_ICONS).forEach((n) => known(/** @type {string} */ (n)));
  for (const r of roles.ROLES) known(roles.roleIcon(r));
  for (const n of roles.CUSTOM_ICONS) { known(n); assert.ok(n.length <= 8, `${n}: the core keeps 8 letters`); }
  for (const t of ['Explore', 'Plan', 'cc-tests', 'cc-worker-3', 'cc-advisor', 'anything', '', undefined]) known(roles.typeIcon(t));
});

test('roleIcon and typeIcon: one icon per role, our subagents look like the role, an old custom emoji gets the star', () => {
  assert.equal(new Set(roles.ROLES.map((/** @type {any} */ r) => roles.roleIcon(r))).size, roles.ROLES.length);
  assert.equal(roles.typeIcon('cc-tests'), roles.roleIcon({ id: 'tests' }));
  assert.equal(roles.typeIcon('cc-worker-3'), roles.roleIcon({ id: 'worker' }));
  assert.equal(roles.roleIcon({ id: 'custom', emoji: 'rocket' }), 'rocket');
  assert.equal(roles.roleIcon({ id: 'custom', emoji: '🚀' }), 'star');
});
