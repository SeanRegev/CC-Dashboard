'use strict';
// Loadout UI helpers: the codegraph entry and the spaces.update patch.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { pathToFileURL } = require('url');

const load = () => import(pathToFileURL(path.join(__dirname, '..', '..', 'packages', 'app', 'src', 'renderer', 'components', 'loadout-logic.js')).href);

test('codegraphEntry: pinned version, telemetry off, the space folder, marked as the Library\'s', async () => {
  const L = await load();
  const e = L.codegraphEntry('/work/my app');
  assert.equal(e.libraryId, 'codegraph');
  assert.ok(e.args.includes('--no-telemetry'));
  assert.ok(e.args.includes('@colbymchenry/codegraph@1.6.5'), 'pinned, never "latest"');
  assert.equal(e.args[e.args.indexOf('--path') + 1], '/work/my app');
  assert.equal(e.env.CODEGRAPH_TELEMETRY, '0');
});

test('codegraphPatch / hasCodegraph: add and remove, other servers stay, empty becomes null', async () => {
  const L = await load();
  const space = { id: 's', path: '/p' };
  assert.equal(L.hasCodegraph(space), false);
  const on = L.codegraphPatch(space, true);
  assert.deepEqual(Object.keys(on.mcp), ['codegraph']);
  const withIdx = { ...space, settings: { mcp: { ...on.mcp, other: { command: 'x' } } } };
  assert.equal(L.hasCodegraph(withIdx), true);
  assert.deepEqual(L.codegraphPatch(withIdx, false), { mcp: { other: { command: 'x' } } });
  assert.deepEqual(L.codegraphPatch({ ...space, settings: { mcp: on.mcp } }, false), { mcp: null }, 'null removes the setting');
  // a server the user named "codegraph" without our marker is not ours
  assert.equal(L.hasCodegraph({ settings: { mcp: { codegraph: { command: 'mine' } } } }), false);
});
