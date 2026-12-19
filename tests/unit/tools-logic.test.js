// @ts-check
'use strict';
// Which tools the New agent dialog and the top bar offer, and what each row of the tools list says.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { pathToFileURL } = require('url');
const load = () => import(pathToFileURL(path.join(__dirname, '..', '..', 'packages', 'app', 'src', 'renderer', 'components', 'tools-logic.js')).href);
const check = (/** @type {any} */ claude, /** @type {any} */ codex, commands = {}) => ({ claude: { installed: !!claude, signedIn: claude === 'in' }, codex: { installed: !!codex, signedIn: codex === 'in' }, commands });

test('marks: the user\'s choice, else what is installed; Claude when nothing is', async () => {
  const L = await load();
  assert.deepEqual(L.marksOf(null, check('in', null)), { claude: true, codex: false, custom: false });
  assert.deepEqual(L.marksOf(null, check(null, 'in')), { claude: false, codex: true, custom: false });
  assert.deepEqual(L.marksOf(null, check(null, null)), { claude: true, codex: false, custom: false });
  assert.deepEqual(L.marksOf({ claude: false, codex: true, custom: true }, check('in', null)), { claude: false, codex: true, custom: true });
  assert.equal(L.marksOf(null, null), null);
});

test('choices: only marked tools and the user\'s own; everything while nothing is known or marked', async () => {
  const L = await load();
  const own = [{ id: 'g1', name: 'Gemini', command: 'gemini' }];
  const ids = (/** @type {any} */ saved, /** @type {any[]} */ custom, /** @type {any} */ c) => L.toolChoices(saved, custom, c).map((/** @type {any} */ x) => x.id);
  assert.deepEqual(ids(null, [], null), ['claude', 'codex', 'custom']);
  assert.deepEqual(ids({ claude: true, codex: false, custom: false }, [], null), ['claude']);
  assert.deepEqual(ids({ claude: false, codex: false, custom: false }, [], null), ['claude', 'codex', 'custom']);
  assert.deepEqual(ids({ claude: false, codex: true, custom: false }, own, null), ['codex', 'custom:g1']);
  const g = L.toolChoices({ claude: true, codex: false, custom: false }, own, check('in', null, { gemini: false }))[1];
  assert.deepEqual(g, { id: 'custom:g1', provider: 'custom', label: 'Gemini', command: 'gemini' });
});

test('status: installed, not signed in, not installed, checking, unknown', async () => {
  const L = await load();
  assert.deepEqual(L.toolStatus('claude', check('in', null)), { text: 'Ready', level: 'ok' });
  const out = L.toolStatus('codex', check('in', 'out'));
  assert.equal(out.text, 'Not signed in');
  assert.equal(out.help?.command, 'codex login');
  const missing = L.toolStatus('codex', check('in', null));
  assert.equal(missing.text, 'Not installed');
  assert.equal(missing.help?.command, 'npm install -g @openai/codex');
  assert.match(String(L.toolStatus('claude', check(null, null), { platform: 'win32' }).help?.command), /install\.ps1/);
  assert.match(String(L.toolStatus('claude', check(null, null), { platform: 'darwin' }).help?.command), /install\.sh/);
  assert.equal(L.toolStatus('claude', { ...check('in', null), claude: { installed: true, signedIn: null } }).text, 'Installed');
  assert.equal(L.toolStatus('claude', null, { checking: true }).text, 'Checking…');
  assert.equal(L.toolStatus('claude', null).text, '');
  assert.equal(L.toolStatus('gemini --x', check('in', null, { 'gemini --x': false }), { custom: true }).text, 'Not found');
  assert.equal(L.toolStatus('gemini --x', check('in', null, { 'gemini --x': true }), { custom: true }).text, 'Installed');
});

test('adding a tool: name and command are needed, names are unique', async () => {
  const L = await load();
  assert.match(String(L.addTool([], ' ', 'gemini').error), /name/i);
  assert.match(String(L.addTool([], 'Gemini', ' ').error), /command/i);
  const one = L.addTool([], ' Gemini ', ' gemini --yolo ');
  assert.equal(one.list?.length, 1);
  assert.equal(one.list?.[0].name, 'Gemini');
  assert.equal(one.list?.[0].command, 'gemini --yolo');
  assert.match(String(L.addTool(one.list || [], 'gemini', 'x').error), /already/);
  assert.match(String(L.addTool([], 'Codex', 'x').error), /already/);
});
