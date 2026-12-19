'use strict';
// tools.check: which tools are on this computer and signed in (core/tools.js).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { startCore, REPO } = require('./helpers');
const { addToPath, expandVars, parseRegPath } = require('../../packages/core/src/tools');

const FAKE_CODEX = `"${process.execPath}" "${path.join(REPO, 'tests', 'fake-codex.js')}"`;

test('installed and signed in; a custom command is looked up by its program', async (t) => {
  const core = await startCore({ env: { CC_CODEX: FAKE_CODEX, CC_FAKE_CODEX: 'loggedin', CC_FAKE_AUTH: JSON.stringify({ loggedIn: true, authMethod: 'claude.ai' }) } });
  t.after(() => core.dispose());
  const r = await core.client.call('tools.check', { commands: [`"${process.execPath}" -i`, 'cc-test-no-such-tool --x'] });
  assert.deepEqual(r.claude, { installed: true, signedIn: true });
  assert.deepEqual(r.codex, { installed: true, signedIn: true });
  assert.deepEqual(r.commands, { [`"${process.execPath}" -i`]: true, 'cc-test-no-such-tool --x': false });
  assert.ok(!fs.existsSync(path.join(core.home, 'codex-args.log')), 'no Codex session was started');
});

test('not installed, not signed in, and no clear answer', async (t) => {
  const none = await startCore({ claude: 'cc-test-no-such-claude' });
  t.after(() => none.dispose());
  const a = await none.client.call('tools.check', {});
  assert.deepEqual(a, { claude: { installed: false, signedIn: null }, codex: { installed: false, signedIn: null }, commands: {} });
  const out = await startCore({ env: { CC_CODEX: FAKE_CODEX, ANTHROPIC_API_KEY: '', ANTHROPIC_AUTH_TOKEN: '', ANTHROPIC_BASE_URL: '' } });
  t.after(() => out.dispose());
  const b = await out.client.call('tools.check', {});
  assert.deepEqual([b.claude.signedIn, b.codex.signedIn], [false, false]);
  const odd = await startCore({ env: { CC_FAKE_AUTH: 'error', ANTHROPIC_API_KEY: '', ANTHROPIC_AUTH_TOKEN: '', ANTHROPIC_BASE_URL: '' } });
  t.after(() => odd.dispose());
  assert.deepEqual((await odd.client.call('tools.check', {})).claude, { installed: true, signedIn: null });
});

test('"Check again" on Windows: folders added to PATH after the start are found', () => {
  const reg = '\r\nHKEY_CURRENT_USER\\Environment\r\n    Path    REG_EXPAND_SZ    %APPDATA%\\npm;C:\\New Tool\r\n\r\n';
  const env = { Path: 'C:\\Windows;C:\\Roam\\npm', appdata: 'C:\\Roam' };
  assert.equal(parseRegPath(reg), '%APPDATA%\\npm;C:\\New Tool');
  assert.equal(parseRegPath('ERROR'), '');
  assert.equal(expandVars('%APPDATA%\\npm;%NOPE%\\x', env), 'C:\\Roam\\npm;%NOPE%\\x');
  addToPath(env, expandVars(parseRegPath(reg), env));
  assert.equal(env.Path, 'C:\\Windows;C:\\Roam\\npm;C:\\New Tool');
  assert.equal(/** @type {any} */ (env).PATH, undefined);
});
