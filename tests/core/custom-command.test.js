'use strict';
// Agents with provider 'custom': any terminal program, with working/idle told from its output.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { startCore } = require('./helpers');

const PROGRAM = `
process.stdin.setRawMode && process.stdin.setRawMode(true);
console.log('HELLO core=' + (process.env.CC_TOKEN || 'none') + ' args=' + process.argv.slice(2).join('|'));
process.stdin.on('data', (d) => {
  if (String(d) === 'w') { let n = 0; const t = setInterval(() => { console.log('step ' + n); if (++n > 25) clearInterval(t); }, 100); }
  if (String(d) === 'q') process.exit(0);
});`;

test('runs the command in the space folder, without access to the core; working while it prints, idle when quiet', async (t) => {
  const core = await startCore();
  t.after(() => core.dispose());
  const space = await core.space();
  const file = path.join(core.home, 'my program.js');
  fs.writeFileSync(file, PROGRAM);
  const a = await core.client.call('agents.create', { spaceId: space.id, name: 'x', provider: 'custom', command: `"${process.execPath}" "${file}" --model "a b"` });
  assert.equal(a.provider, 'custom');
  await core.waitStatus(a.id, (s) => s.state === 'idle', 'idle after its start');
  const shown = await core.replay(a.id);
  assert.match(shown, /HELLO core=none args=--model\|a b/);
  await core.client.call('agents.input', { id: a.id, data: 'w' });
  await core.waitStatus(a.id, (s) => s.state === 'working', 'working while it prints');
  await core.waitStatus(a.id, (s) => s.state === 'idle', 'idle when quiet');
  await core.client.call('agents.input', { id: a.id, data: 'q' });
  await core.waitStatus(a.id, (s) => s.state === 'exited', 'exited');
  await core.client.call('agents.resume', { id: a.id });
  await core.waitStatus(a.id, (s) => s.running && s.state === 'idle', 'started again');
});

test('an empty command is refused; an unknown program says to check the command', async (t) => {
  const core = await startCore();
  t.after(() => core.dispose());
  const space = await core.space();
  await assert.rejects(core.client.call('agents.create', { spaceId: space.id, name: 'x', provider: 'custom', command: '  ' }), /command must not be empty/);
  const a = await core.client.call('agents.create', { spaceId: space.id, name: 'x', provider: 'custom', command: 'no-such-program-here --x' });
  const s = await core.waitStatus(a.id, (x) => x.state === 'exited', 'exited');
  assert.match(s.detail, /Could not start no-such-program-here.*Check the command/);
});
