'use strict';
// The claude.ai login check (core/login.js): the parser, what the check runs with, one check at a time,
// timeouts and errors. The spawn is injected, so no process starts.
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('events');
const { LoginCheck, parseAuthStatus, gatewayInUse, hasLoginKeys, LOGIN_KEYS } = require('../../packages/core/src/login');

/** A spawn stand-in: each child stays open until the test ends it (emit or kill). */
function fakeSpawn() {
  /** @type {any[]} */
  const calls = [];
  const spawn = (/** @type {string} */ file, /** @type {any} */ args, /** @type {any} */ opts) => {
    const child = /** @type {any} */ (new EventEmitter());
    child.stdout = new EventEmitter();
    child.killed = false;
    child.kill = () => { child.killed = true; return true; };
    calls.push({ file, args, opts, child });
    return child;
  };
  return { spawn, calls };
}

/** Ends a fake child the way a finished `claude auth status` does. */
function finish(child, stdout, code = 0) {
  if (stdout) child.stdout.emit('data', Buffer.from(stdout));
  child.emit('close', code);
}

const LOGGED_IN = JSON.stringify({ loggedIn: true, authMethod: 'claude.ai', email: 'x@example.com' });

test('parseAuthStatus: only loggedIn true with the claude.ai method counts', () => {
  assert.equal(parseAuthStatus(LOGGED_IN), true);
  assert.equal(parseAuthStatus(JSON.stringify({ loggedIn: true, authMethod: 'api_key' })), false);
  assert.equal(parseAuthStatus(JSON.stringify({ loggedIn: false, authMethod: 'claude.ai' })), false);
  assert.equal(parseAuthStatus(JSON.stringify({ loggedIn: 'true', authMethod: 'claude.ai' })), false);
  assert.equal(parseAuthStatus('not json'), false);
  assert.equal(parseAuthStatus(''), false);
  assert.equal(parseAuthStatus('null'), false);
});

test('gateway and key helpers: empty values do not count as set', () => {
  assert.deepEqual(LOGIN_KEYS, ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN']);
  assert.equal(hasLoginKeys({ ANTHROPIC_API_KEY: 'sk' }), true);
  assert.equal(hasLoginKeys({ ANTHROPIC_AUTH_TOKEN: 'tok' }), true);
  assert.equal(hasLoginKeys({ ANTHROPIC_API_KEY: '' }), false);
  assert.equal(hasLoginKeys({}), false);
  assert.equal(gatewayInUse({ ANTHROPIC_BASE_URL: 'https://gw.example' }), true);
  assert.equal(gatewayInUse({ CLAUDE_CODE_USE_BEDROCK: '1' }), true);
  assert.equal(gatewayInUse({ CLAUDE_CODE_USE_VERTEX: '1' }), true);
  assert.equal(gatewayInUse({ ANTHROPIC_BASE_URL: '' }), false);
  assert.equal(gatewayInUse({ ANTHROPIC_API_KEY: 'sk' }), false);
});

test('the check runs `auth status` without the two keys in its env, hidden and in the background', async () => {
  const { spawn, calls } = fakeSpawn();
  const env = { PATH: process.env.PATH, ANTHROPIC_API_KEY: 'sk-test', ANTHROPIC_AUTH_TOKEN: 'tok', KEEP: '1' };
  const check = new LoginCheck({ env, command: () => [process.execPath], spawn, timeoutMs: 15000 });
  assert.equal(check.loggedIn, null, 'unknown until the check ends');
  check.refresh();
  assert.equal(calls.length, 1, 'refresh starts the process right away and does not wait for it');
  const { file, args, opts } = calls[0];
  assert.equal(file, process.execPath);
  assert.match([].concat(args).join(' '), /auth status/);
  assert.equal(opts.windowsHide, true);
  assert.equal('ANTHROPIC_API_KEY' in opts.env, false);
  assert.equal('ANTHROPIC_AUTH_TOKEN' in opts.env, false);
  assert.equal(opts.env.KEEP, '1');
  finish(calls[0].child, LOGGED_IN);
  await check.settled();
  assert.equal(check.loggedIn, true);
  assert.equal(env.ANTHROPIC_API_KEY, 'sk-test', 'the caller env is not changed');
});

test('a finished check that says no login, a non-zero exit, a spawn error or garbage all mean no login', async () => {
  const cases = [
    [JSON.stringify({ loggedIn: false }), 0],
    [LOGGED_IN, 1],
    ['garbage', 0],
  ];
  for (const [out, code] of cases) {
    const { spawn, calls } = fakeSpawn();
    const check = new LoginCheck({ env: { PATH: process.env.PATH }, command: () => [process.execPath], spawn });
    check.refresh();
    finish(calls[0].child, out, code);
    await check.settled();
    assert.equal(check.loggedIn, false, `${out} exit ${code}`);
  }
  const { spawn } = fakeSpawn();
  const broken = new LoginCheck({ env: {}, command: () => [], spawn });
  broken.refresh();
  await broken.settled();
  assert.equal(broken.loggedIn, false, 'no claude command at all');
  const throwing = new LoginCheck({ env: {}, command: () => [process.execPath], spawn: () => { throw new Error('boom'); } });
  throwing.refresh();
  await throwing.settled();
  assert.equal(throwing.loggedIn, false);
});

test('a check that takes longer than its timeout is killed and means no login', async (t) => {
  // The check's timer is unref'd and the fake child holds nothing open: Node 22 would end the test before it fires.
  const alive = setInterval(() => {}, 1000);
  t.after(() => clearInterval(alive));
  const { spawn, calls } = fakeSpawn();
  const check = new LoginCheck({ env: { PATH: process.env.PATH }, command: () => [process.execPath], spawn, timeoutMs: 30 });
  check.refresh();
  await check.settled();
  assert.equal(calls[0].child.killed, true);
  assert.equal(check.loggedIn, false);
});

test('one check at a time; no login known means a later refresh checks again; a known login is not checked again', async () => {
  const { spawn, calls } = fakeSpawn();
  const check = new LoginCheck({ env: { PATH: process.env.PATH }, command: () => [process.execPath], spawn });
  check.refresh();
  check.refresh();
  assert.equal(calls.length, 1, 'a second refresh while one runs starts nothing');
  finish(calls[0].child, JSON.stringify({ loggedIn: false }));
  await check.settled();
  check.refresh();
  assert.equal(calls.length, 2, 'unknown or no-login: the next refresh looks again');
  finish(calls[1].child, LOGGED_IN);
  await check.settled();
  check.refresh();
  assert.equal(calls.length, 2, 'a known login is not checked again');
  assert.equal(check.loggedIn, true);
});
