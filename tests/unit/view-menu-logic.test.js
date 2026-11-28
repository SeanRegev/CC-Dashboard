// @ts-check
'use strict';
// Pure helpers of the top bar's View menu.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { pathToFileURL } = require('url');

const load = () => import(pathToFileURL(path.join(__dirname, '..', '..', 'packages', 'app', 'src', 'renderer', 'components', 'view-menu-logic.js')).href);
const LABELS = { terminals: ['Terminals', 'T'], grid: ['Grid', 'G'], inbox: ['Inbox', 'A'], dashboards: ['Dashboards', 'D'] };

test('viewMenuItems: every view in order, current checked, needs count on the Inbox only', async () => {
  const { viewMenuItems } = await load();
  const items = viewMenuItems(['terminals', 'grid', 'inbox', 'dashboards'], LABELS, 'grid', 3);
  assert.deepEqual(items.map((i) => [i.name, i.label, i.key, i.checked, i.count]), [
    ['terminals', 'Terminals', 'T', false, 0], ['grid', 'Grid', 'G', true, 0], ['inbox', 'Inbox', 'A', false, 3], ['dashboards', 'Dashboards', 'D', false, 0],
  ]);
});

test('viewMenuItems: a view added later appears; a stale "usage" or unlabelled name is skipped', async () => {
  const { viewMenuItems } = await load();
  const names = viewMenuItems(['grid', 'usage', 'mystery', 'tasks'], { ...LABELS, tasks: ['Tasks', 'K'] }, 'tasks', 0).map((i) => i.name);
  assert.deepEqual(names, ['grid', 'tasks']);
});

test('viewButtonLabel: the current view name, "View" for an unknown one', async () => {
  const { viewButtonLabel } = await load();
  assert.equal(viewButtonLabel(LABELS, 'grid'), 'Grid');
  assert.equal(viewButtonLabel(LABELS, 'nope'), 'View');
});

test('menuIndexForKey: arrows wrap, Home/End jump, other keys do not move', async () => {
  const { menuIndexForKey } = await load();
  assert.equal(menuIndexForKey(-1, 'ArrowDown', 5), 0);
  assert.equal(menuIndexForKey(4, 'ArrowDown', 5), 0);
  assert.equal(menuIndexForKey(-1, 'ArrowUp', 5), 4);
  assert.equal(menuIndexForKey(0, 'ArrowUp', 5), 4);
  assert.equal(menuIndexForKey(2, 'Home', 5), 0);
  assert.equal(menuIndexForKey(2, 'End', 5), 4);
  assert.equal(menuIndexForKey(2, 'a', 5), -1);
  assert.equal(menuIndexForKey(0, 'ArrowDown', 0), -1);
});
