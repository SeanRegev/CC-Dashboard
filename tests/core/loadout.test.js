'use strict';
// Loadout (M5 track D): Space.settings.mcp -> <CC_HOME>/spaces/<id>/mcp.json -> --mcp-config at launch; the
// leftover codegraph process is stopped when a space goes idle (only the right ones).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Loadout, mcpConfigFor, parsePs, indexerProcesses } = require('../../packages/core/src/loadout');
const { startCore, claudeCmd, waitFor, argvLog, readJson, FIXTURES } = require('./helpers');

const WRAPPED = claudeCmd(path.join(FIXTURES, 'wrapped-claude.js'));
const CODEGRAPH = { command: 'npx', args: ['-y', '@colbymchenry/codegraph@1.6.5', 'serve', '--mcp', '--no-telemetry', '--path', 'X'], libraryId: 'codegraph' };

test('mcpConfigFor: drops libraryId, wraps npx in cmd on Windows only', () => {
  const posix = mcpConfigFor({ codegraph: CODEGRAPH, web: { type: 'http', url: 'http://x/mcp' } }, 'linux');
  assert.equal(posix.mcpServers.codegraph.command, 'npx');
  assert.equal('libraryId' in posix.mcpServers.codegraph, false);
  assert.deepEqual(posix.mcpServers.web, { type: 'http', url: 'http://x/mcp' });
  const win = mcpConfigFor({ codegraph: CODEGRAPH }, 'win32');
  assert.equal(win.mcpServers.codegraph.command, 'cmd');
  assert.deepEqual(win.mcpServers.codegraph.args.slice(0, 3), ['/c', 'npx', '-y']);
  assert.equal(mcpConfigFor({ a: { command: 'node', args: ['s.js'] } }, 'win32').mcpServers.a.command, 'node');
});

test('indexerProcesses: codegraph + the exact folder, never others', () => {
  const procs = parsePs([
    '  101 node /x/codegraph/dist/daemon.js --path "/home/me/my proj"',
    '  102 codegraph serve --mcp --path "/home/me/my proj"',
    '  103 codegraph serve --mcp --path /home/me/my',
    '  104 codegraph watch --path "/home/me/my proj-two"',
    '  105 node other.js "/home/me/my proj"',
    '  106 codegraph serve --path C:\\Work\\App',
  ].join('\n'));
  assert.equal(procs.length, 6);
  assert.deepEqual(indexerProcesses(procs, '/home/me/my proj').map((p) => p.pid), [101, 102]);
  assert.deepEqual(indexerProcesses(procs, '/home/me/my').map((p) => p.pid), [103]);
  assert.deepEqual(indexerProcesses(procs, 'c:/work/app/').map((p) => p.pid), [106], 'case and slash style do not matter');
  assert.deepEqual(indexerProcesses(procs, '/home/me/my proj', [102]).map((p) => p.pid), [101], 'keep list');
  assert.deepEqual(indexerProcesses(procs, ''), []);
});

/** A fake core for the Loadout alone. */
function fakeCore(home, settings, running = false) {
  const space = { id: 'proj', path: path.join(home, 'proj'), ...(settings ? { settings } : {}) };
  return {
    home, spaces: new Map([['proj', space]]), agents: new Map([['a', { id: 'a', spaceId: 'proj' }]]),
    terms: new Map(running ? [['a', {}]] : []), external: { list: () => [] },
  };
}

test('launchArgs: writes mcp.json once, no args without servers, removes a stale file', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-loadout-'));
  const core = fakeCore(home, { mcp: { codegraph: CODEGRAPH } });
  const lo = new Loadout(core, { platform: 'linux' });
  const args = lo.launchArgs({ id: 'a', spaceId: 'proj' });
  const file = path.join(home, 'spaces', 'proj', 'mcp.json');
  assert.deepEqual(args, [`--mcp-config=${file}`]);
  assert.equal(readJson(file).mcpServers.codegraph.args.includes('--no-telemetry'), true);
  const mtime = fs.statSync(file).mtimeMs;
  lo.launchArgs({ id: 'a', spaceId: 'proj' });
  assert.equal(fs.statSync(file).mtimeMs, mtime, 'unchanged content is not rewritten');
  core.spaces.get('proj').settings = undefined;
  assert.deepEqual(lo.launchArgs({ id: 'a', spaceId: 'proj' }), []);
  assert.equal(fs.existsSync(file), false);
  fs.rmSync(home, { recursive: true, force: true });
});

test('stopIndexer: stops only matching processes, only when the space is idle and uses the index', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-loadout-'));
  const folder = path.join(home, 'proj');
  const killed = [];
  const list = async () => [
    { pid: 11, command: `codegraph daemon --path ${folder}` },
    { pid: 12, command: `codegraph daemon --path ${folder}-other` },
    { pid: process.pid, command: `codegraph ${folder}` },
  ];
  const make = (core) => new Loadout(core, { list, kill: async (p) => { killed.push(p); }, delayMs: 0 });
  assert.deepEqual(await make(fakeCore(home, { mcp: { codegraph: CODEGRAPH } })).stopIndexer('proj'), [11]);
  assert.deepEqual(killed, [11]);
  assert.deepEqual(await make(fakeCore(home, { mcp: { codegraph: CODEGRAPH } }, true)).stopIndexer('proj'), [], 'an agent still runs');
  assert.deepEqual(await make(fakeCore(home, null)).stopIndexer('proj'), [], 'the space does not use it');
  const outside = fakeCore(home, { mcp: { codegraph: CODEGRAPH } });
  outside.external = { list: () => [{ spaceId: 'proj' }] };
  assert.deepEqual(await make(outside).stopIndexer('proj'), [], 'an outside session works there');
  // onSpaceIdle runs it after the delay
  killed.length = 0;
  const lo = make(fakeCore(home, { mcp: { codegraph: CODEGRAPH } }));
  lo.onSpaceIdle('proj');
  await waitFor(() => killed.length === 1, { what: 'idle kill' });
  fs.rmSync(home, { recursive: true, force: true });
});

test('core: the agent starts with --mcp-config before its prompt; nothing for a space without servers', async (t) => {
  const core = await startCore({ claude: WRAPPED });
  t.after(() => core.dispose());
  const plain = await core.space('plain');
  const withIdx = await core.space('indexed');
  await core.client.call('spaces.update', { id: withIdx.id, settings: { mcp: { codegraph: { ...CODEGRAPH, args: [...CODEGRAPH.args.slice(0, -1), withIdx.path] } } } });
  await core.client.call('agents.create', { spaceId: plain.id, name: 'p', prompt: 'hello' });
  await core.client.call('agents.create', { spaceId: withIdx.id, name: 'i', prompt: 'hello' });
  await waitFor(() => argvLog(core.home).length === 2, { what: 'both launched' });
  // The two agents start in parallel: their launch order (and so the log order) is not fixed.
  const logs = argvLog(core.home);
  const own = (x) => x.startsWith('--mcp-config') && !x.endsWith('helmio-mcp.json'); // every agent has Helmio's own (delegate.js)
  const withFlag = logs.filter((l) => l.some(own));
  assert.equal(withFlag.length, 1, 'only the indexed space gets the --mcp-config of a space');
  const b = withFlag[0];
  const flag = b.find(own);
  assert.ok(flag, JSON.stringify(b));
  assert.equal(b[b.length - 1], 'hello', 'the prompt stays last');
  const file = flag.slice('--mcp-config='.length);
  assert.equal(file, path.join(core.home, 'spaces', withIdx.id, 'mcp.json'));
  const cfg = readJson(file);
  assert.ok(cfg.mcpServers.codegraph.args.includes(withIdx.path));
  assert.equal(JSON.stringify(cfg).includes('libraryId'), false);
});
