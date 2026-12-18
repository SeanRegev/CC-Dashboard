'use strict';
// CodeBurn suggestions (packages/core/src/codeburn.js): parsing, odd fix shapes, once a day, dismiss, failures, the setting.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { tempHome, rmrf, startCore } = require('./helpers');
const { CodeBurn, parseFindings, rankSeverity } = require('../../packages/core/src/codeburn');

const FAKE = path.join(__dirname, 'fixtures', 'fake-codeburn.js');
const DAY = 24 * 3600 * 1000;

const F = (id, over = {}) => ({
  id, title: `Title ${id}`, explanation: `Why ${id}`, severity: 'medium', class: 'fix', tokensSaved: 1000, estimatedSavingsUSD: 1,
  fix: { type: 'paste', label: 'Add to CLAUDE.md:', text: `do ${id}`, destination: 'claude-md' }, ...over,
});

/** A CodeBurn on a temp home with the fake command. */
function setup(t, findings, o = {}) {
  const home = tempHome();
  t.after(() => rmrf(home));
  const json = path.join(home, 'out.json');
  const log = path.join(home, 'calls.log');
  fs.writeFileSync(json, JSON.stringify(findings && !Array.isArray(findings) ? findings : { findings: findings || [] }));
  let now = 1_700_000_000_000;
  const settings = { ...(o.settings || {}) };
  const cb = new CodeBurn({
    home, now: () => now, timeoutMs: o.timeoutMs, maxBytes: o.maxBytes,
    uiSettings: () => settings,
    env: { ...process.env, CC_CODEBURN: `"${process.execPath}" "${FAKE}"`, FAKE_CB_JSON: json, FAKE_CB_LOG: log, ...(o.env || {}) },
  });
  return { cb, home, log, settings, json, advance: (ms) => { now += ms; }, calls: () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []) };
}

test('parses findings into a small validated list, sorted by severity then savings', async (t) => {
  const s = setup(t, [
    F('low-big', { severity: 'low', estimatedSavingsUSD: 50 }),
    F('med-small', { estimatedSavingsUSD: 1 }),
    F('high-small', { severity: 'high', estimatedSavingsUSD: 0.5 }),
    F('med-big', { estimatedSavingsUSD: 9 }),
    F('high-big', { severity: 'high', estimatedSavingsUSD: 5 }),
  ]);
  const r = await s.cb.suggestions();
  assert.deepEqual(r.map((x) => x.id), ['high-big', 'high-small', 'med-big', 'med-small', 'low-big']);
  assert.deepEqual(Object.keys(r[0]).sort(), ['explanation', 'fixLabel', 'fixText', 'id', 'savings', 'severity', 'title']);
  assert.deepEqual(r[0].savings, { tokens: 1000, usd: 5 });
  assert.equal(r[0].fixText, 'do high-big');
  assert.deepEqual(s.calls(), [['optimize', '--json', '-p', '30days']]);
});

test('odd shapes: missing fix, other fix shapes, junk entries, huge text, unknown severity', async (t) => {
  const s = setup(t, [
    F('nofix', { fix: undefined }),
    F('strfix', { fix: 'run this' }),
    F('arrfix', { fix: { text: ['one', 'two', 3] } }),
    F('cmdfix', { fix: { type: 'command', command: 'echo hi' } }),
    F('numfix', { fix: { text: 5, label: {} } }),
    null, 7, 'x', { title: 'no id' }, { id: '', title: 'empty' }, { id: 'notitle' }, { id: 5, title: 'num id' },
    F('dup'), F('dup'),
    F('huge', { title: 'T'.repeat(5000), explanation: 'E'.repeat(50000), fix: { text: 'X'.repeat(90000) } }),
    F('weird-sev', { severity: 'catastrophic', tokensSaved: 'lots', estimatedSavingsUSD: NaN }),
  ]);
  const r = await s.cb.suggestions();
  const by = Object.fromEntries(r.map((x) => [x.id, x]));
  assert.equal(by.nofix.fixText, '');
  assert.equal(by.strfix.fixText, 'run this');
  assert.equal(by.arrfix.fixText, 'one\ntwo');
  assert.equal(by.cmdfix.fixText, 'echo hi');
  assert.equal(by.numfix.fixText, '');
  assert.equal(by.numfix.fixLabel, '');
  assert.equal(r.filter((x) => x.id === 'dup').length, 1);
  assert.ok(by.huge.title.length <= 200 && by.huge.explanation.length <= 1000 && by.huge.fixText.length <= 4000);
  assert.deepEqual(by['weird-sev'].savings, { tokens: 0, usd: 0 });
  assert.equal(by['weird-sev'].severity, 'low');
  assert.ok(!by.notitle && !by[''] && !by['5']);
  assert.equal(r.length, 8);
});

test('accepts a bare array and a {suggestions} wrapper; no findings gives an empty list', async (t) => {
  const a = setup(t, { findings: [] });
  assert.deepEqual(await a.cb.suggestions(), []);
  assert.deepEqual(parseFindings([F('a')]).map((x) => x.id), ['a']);
  assert.deepEqual(parseFindings({ suggestions: [F('b')] }).map((x) => x.id), ['b']);
  assert.deepEqual(parseFindings(null), []);
  assert.deepEqual(parseFindings('x'), []);
  assert.equal(rankSeverity('high') > rankSeverity('medium'), true);
});

test('runs at most once a day: the saved result answers, one run after 24 hours', async (t) => {
  const s = setup(t, [F('a')]);
  assert.equal((await s.cb.suggestions()).length, 1);
  assert.equal((await s.cb.suggestions()).length, 1);
  s.advance(DAY - 1000);
  assert.equal((await s.cb.suggestions()).length, 1);
  assert.equal(s.calls().length, 1);
  s.advance(2000);
  fs.writeFileSync(s.json, JSON.stringify({ findings: [F('a'), F('b')] }));
  assert.equal((await s.cb.suggestions()).length, 2);
  assert.equal(s.calls().length, 2);
  // A new instance (the core restarted) reads the saved file and does not run again.
  const again = new CodeBurn({ home: s.home, now: () => 1_700_000_000_000 + DAY + 3000, uiSettings: () => ({}), env: { ...process.env, CC_CODEBURN: `"${process.execPath}" "${FAKE}"`, FAKE_CB_LOG: s.log } });
  assert.equal((await again.suggestions()).length, 2);
  assert.equal(s.calls().length, 2);
  const saved = JSON.parse(fs.readFileSync(path.join(s.home, 'codeburn.json'), 'utf8'));
  assert.equal(typeof saved.lastRun, 'number');
});

test('only one run at a time: parallel calls share it', async (t) => {
  const s = setup(t, [F('a')]);
  const [x, y, z] = await Promise.all([s.cb.suggestions(), s.cb.suggestions(), s.cb.suggestions()]);
  assert.equal(x.length, 1); assert.equal(y.length, 1); assert.equal(z.length, 1);
  assert.equal(s.calls().length, 1);
});

test('a choice made while the daily run is going is kept', async (t) => {
  const s = setup(t, [F('a'), F('b')]);
  const list = s.cb.suggestions(); // the run has started and takes a moment
  await s.cb.dismiss({ id: 'a', forever: true });
  assert.deepEqual((await list).map((x) => x.id), ['b']);
});

test('"Not now" hides until the next daily run; "Don\'t show again" for good', async (t) => {
  const s = setup(t, [F('a'), F('b'), F('c')]);
  assert.equal((await s.cb.suggestions()).length, 3);
  assert.equal(await s.cb.dismiss({ id: 'a', forever: false }), true);
  assert.equal(await s.cb.dismiss({ id: 'b', forever: true }), true);
  assert.deepEqual((await s.cb.suggestions()).map((x) => x.id), ['c']);
  s.advance(DAY / 2);
  assert.deepEqual((await s.cb.suggestions()).map((x) => x.id), ['c']);
  s.advance(DAY);
  assert.deepEqual((await s.cb.suggestions()).map((x) => x.id).sort(), ['a', 'c']);
  // Survives a restart.
  const again = new CodeBurn({ home: s.home, now: () => 1_700_000_000_000 + 2 * DAY, uiSettings: () => ({}), env: { ...process.env, CC_CODEBURN: 'cc-nope-no-such' } });
  assert.deepEqual((await again.suggestions()).map((x) => x.id).sort(), ['a', 'c']);
  await assert.rejects(() => s.cb.dismiss({ id: '', forever: true }), /id/);
  await assert.rejects(() => s.cb.dismiss(null), /id/);
});

test('not installed: an empty list, quietly, and not asked again for a day', async (t) => {
  const s = setup(t, [F('a')], { env: { CC_CODEBURN: 'cc-no-such-codeburn-xyz' } });
  assert.deepEqual(await s.cb.suggestions(), []);
  assert.deepEqual(await s.cb.suggestions(), []);
});

test('no override and no codeburn on PATH: empty, and npx is never used', async (t) => {
  const empty = tempHome();
  t.after(() => rmrf(empty));
  const s = setup(t, [F('a')], { env: { CC_CODEBURN: '', PATH: empty, Path: empty } });
  assert.deepEqual(await s.cb.suggestions(), []);
  assert.equal(s.calls().length, 0);
});

test('a failing command, bad JSON and output over the limit: empty list; the failed day is not retried', async (t) => {
  for (const mode of ['fail', 'bad', 'big']) {
    const s = setup(t, [F('a')], { env: { FAKE_CB_MODE: mode }, maxBytes: 200_000 });
    assert.deepEqual(await s.cb.suggestions(), [], mode);
    assert.deepEqual(await s.cb.suggestions(), [], mode);
    assert.equal(s.calls().length, 1, `${mode}: once`);
    s.advance(DAY + 1);
    await s.cb.suggestions();
    assert.equal(s.calls().length, 2, `${mode}: next day`);
  }
});

test('a failed run keeps what the last good run found', async (t) => {
  const s = setup(t, [F('a')]);
  assert.equal((await s.cb.suggestions()).length, 1);
  s.advance(DAY + 1);
  s.cb.env.FAKE_CB_MODE = 'fail';
  assert.equal((await s.cb.suggestions()).length, 1);
  assert.equal(s.calls().length, 2);
});

test('timeout: the run is killed and the answer is empty', async (t) => {
  const s = setup(t, [F('a')], { env: { FAKE_CB_MODE: 'hang' }, timeoutMs: 400 });
  const t0 = Date.now();
  assert.deepEqual(await s.cb.suggestions(), []);
  assert.ok(Date.now() - t0 < 5000);
});

test('setting off: codeburn is not run at all', async (t) => {
  const s = setup(t, [F('a')], { settings: { showCodeburnSuggestions: false } });
  assert.deepEqual(await s.cb.suggestions(), []);
  assert.equal(s.calls().length, 0);
  s.settings.showCodeburnSuggestions = true;
  assert.equal((await s.cb.suggestions()).length, 1);
});

test('a damaged codeburn.json is ignored', async (t) => {
  const s = setup(t, [F('a')]);
  fs.writeFileSync(path.join(s.home, 'codeburn.json'), '{"lastRun": "x", "dismissed": 5, "snoozed": {"a":1}}');
  assert.equal((await s.cb.suggestions()).length, 1);
});

test('RPC codeburn.suggestions / codeburn.dismiss through a real core', async (t) => {
  const home = tempHome();
  const json = path.join(home, 'out.json');
  fs.writeFileSync(json, JSON.stringify({ findings: [F('a'), F('b')] }));
  const core = await startCore({ home, env: { CC_CODEBURN: `"${process.execPath}" "${FAKE}"`, FAKE_CB_JSON: json, FAKE_CB_LOG: path.join(home, 'calls.log') } });
  t.after(async () => { await core.dispose(); rmrf(home); });
  const r = await core.client.call('codeburn.suggestions', {}, 90000);
  assert.deepEqual(r.map((x) => x.id).sort(), ['a', 'b']);
  assert.equal(await core.client.call('codeburn.dismiss', { id: 'a', forever: true }), true);
  assert.deepEqual((await core.client.call('codeburn.suggestions', {})).map((x) => x.id), ['b']);
  await assert.rejects(() => core.client.call('codeburn.dismiss', {}), /id/);
});
