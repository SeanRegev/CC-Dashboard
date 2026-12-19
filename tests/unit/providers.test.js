'use strict';
// The app's list of tools matches the contract's.
const test = require('node:test');
const assert = require('node:assert/strict');
const protocol = require('../../packages/shared/protocol.js');

test('renderer providers match protocol.js; a missing provider is Claude', async () => {
  const { PROVIDERS, providerOf, hasContext } = await import('../../packages/app/src/renderer/providers.js');
  assert.deepEqual(PROVIDERS.map(({ id, label }) => ({ id, label })), protocol.PROVIDERS.map((p) => ({ ...p })));
  assert.equal(new Set(PROVIDERS.map((p) => p.svg)).size, PROVIDERS.length, 'every tool has its own icon');
  assert.ok(PROVIDERS.every((p) => /^<svg [^>]*viewBox=.*<\/svg>$/.test(p.svg)));
  assert.equal(providerOf({}).id, 'claude');
  assert.equal(providerOf({ provider: 'codex' }).id, 'codex');
  assert.equal(hasContext({}, undefined), true);
  assert.equal(hasContext({ provider: 'codex' }, {}), false);
  assert.equal(hasContext({ provider: 'codex' }, { contextWindow: 258400 }), true);
});
