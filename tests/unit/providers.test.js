'use strict';
// The app's list of tools matches the contract's.
const test = require('node:test');
const assert = require('node:assert/strict');
const protocol = require('../../packages/shared/protocol.js');

test('renderer providers match protocol.js; a missing provider is Claude', async () => {
  const { PROVIDERS, providerOf } = await import('../../packages/app/src/renderer/providers.js');
  assert.deepEqual(PROVIDERS.map(({ id, label, short }) => ({ id, label, short })), protocol.PROVIDERS.map((p) => ({ ...p })));
  assert.equal(providerOf({}).id, 'claude');
  assert.equal(providerOf({ provider: 'codex' }).id, 'codex');
});
