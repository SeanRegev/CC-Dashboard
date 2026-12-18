'use strict';
// The agent env with a claude.ai login (core.js agentEnv + login.js): the API key and auth token are left out
// only when the setting is on, a login is known, and no gateway is configured. The fake answers `auth status`
// from CC_FAKE_AUTH and records (in auth.log) which login keys its check was started with.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { startCore, tempHome, rmrf, waitFor, claudeCmd, FIXTURES } = require('./helpers');

// The wrapped fake logs each agent launch's env to env.log (auth status runs are not logged there).
const WRAPPED = claudeCmd(path.join(FIXTURES, 'wrapped-claude.js'));
const LOGGED_IN = JSON.stringify({ loggedIn: true, authMethod: 'claude.ai' });
const LOGGED_OUT = JSON.stringify({ loggedIn: false });

/** The env the last agent was launched with (the fake logs it at start). */
function lastEnv(home) {
  const lines = fs.readFileSync(path.join(home, 'env.log'), 'utf8').trim().split('\n');
  return JSON.parse(lines[lines.length - 1]);
}

async function launchAgent(core, space, name) {
  const agent = await core.client.call('agents.create', { spaceId: space.id, name, prompt: 'hi' });
  await core.waitStatus(agent.id, (x) => x.state === 'idle' && x.counts.turns === 1);
  return agent;
}

/** Start a core with a home that may already hold ui-settings.json. */
async function coreWith(t, { settings, env }) {
  const home = tempHome();
  t.after(() => rmrf(home));
  if (settings) {
    fs.mkdirSync(home, { recursive: true });
    fs.writeFileSync(path.join(home, 'ui-settings.json'), JSON.stringify(settings));
  }
  const core = await startCore({ home, env, claude: WRAPPED });
  t.after(() => core.dispose());
  return core;
}

test('a claude.ai login: the API key and auth token are left out of the agent env once the check has answered', async (t) => {
  const core = await coreWith(t, { env: {
    ANTHROPIC_API_KEY: 'sk-test', ANTHROPIC_AUTH_TOKEN: 'tok-test', CC_FAKE_AUTH: LOGGED_IN,
  } });
  const space = await core.space();
  let n = 0;
  // Launches before the check answers keep the key; a later one drops it.
  await waitFor(async () => {
    const a = await launchAgent(core, space, `probe-${++n}`);
    assert.ok(a.id);
    return lastEnv(core.home).ANTHROPIC_API_KEY === null;
  }, { what: 'the key dropped after the login check', timeout: 15000 });
  const env = lastEnv(core.home);
  assert.equal(env.ANTHROPIC_AUTH_TOKEN, null);
  // the check itself ran without the keys
  const auth = fs.readFileSync(path.join(core.home, 'auth.log'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.ok(auth.length >= 1);
  for (const row of auth) assert.deepEqual(row.keys, [], 'auth status ran without the login keys');
  assert.deepEqual(auth[0].args, ['auth', 'status']);
});

test('setting off (ui-settings.json useSubscription false): the key stays even with a login', async (t) => {
  const core = await coreWith(t, { settings: { useSubscription: false }, env: {
    ANTHROPIC_API_KEY: 'sk-test', CC_FAKE_AUTH: LOGGED_IN,
  } });
  const space = await core.space();
  await waitFor(() => fs.existsSync(path.join(core.home, 'auth.log')), { what: 'the login check ran' });
  const a = await launchAgent(core, space, 'off');
  assert.ok(a.id);
  assert.equal(lastEnv(core.home).ANTHROPIC_API_KEY, 'sk-test');
});

test('setting on by default (no ui-settings.json key): the same login drops the key', async (t) => {
  const core = await coreWith(t, { settings: { theme: 'dark' }, env: {
    ANTHROPIC_API_KEY: 'sk-test', CC_FAKE_AUTH: LOGGED_IN,
  } });
  const space = await core.space();
  await waitFor(async () => {
    await launchAgent(core, space, `default-${Math.random().toString(36).slice(2, 7)}`);
    return lastEnv(core.home).ANTHROPIC_API_KEY === null;
  }, { what: 'the key dropped by default', timeout: 15000 });
});

test('no login (auth status says loggedIn false): the key is kept so API-key users keep working', async (t) => {
  const core = await coreWith(t, { env: { ANTHROPIC_API_KEY: 'sk-test', CC_FAKE_AUTH: LOGGED_OUT } });
  const space = await core.space();
  await waitFor(() => fs.existsSync(path.join(core.home, 'auth.log')), { what: 'the login check ran' });
  await launchAgent(core, space, 'no-login-1');
  await launchAgent(core, space, 'no-login-2');
  assert.equal(lastEnv(core.home).ANTHROPIC_API_KEY, 'sk-test');
});

test('a gateway variable set: the key stays, and no login check is run', async (t) => {
  const core = await coreWith(t, { env: {
    ANTHROPIC_API_KEY: 'sk-test', ANTHROPIC_BASE_URL: 'https://gateway.example', CC_FAKE_AUTH: LOGGED_IN,
  } });
  const space = await core.space();
  await launchAgent(core, space, 'gateway');
  assert.equal(lastEnv(core.home).ANTHROPIC_API_KEY, 'sk-test');
  assert.equal(fs.existsSync(path.join(core.home, 'auth.log')), false, 'auth status is not run behind a gateway');
});
