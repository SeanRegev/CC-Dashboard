'use strict';
// M6 track A, end to end: a real core, fake Claude writes each subagent's transcript file (subagents:<n>).
const test = require('node:test');
const assert = require('node:assert/strict');
const { startCore, waitFor, tempHome, rmrf } = require('./helpers');

const transcript = (core, agentId, subagentId, extra = {}) => core.client.call('subagents.transcript', { agentId, subagentId, ...extra });

test('foreground subagents: transcript lines, usage, lastText, paging with before', async (t) => {
  const core = await startCore();
  t.after(() => core.dispose());
  const space = await core.space();
  const out = [];
  core.client.on('subagent.output', (d) => out.push(d));
  const agent = await core.client.call('agents.create', { spaceId: space.id, name: 'tr', prompt: 'subagents:2' });
  await core.waitStatus(agent.id, (x) => x.state === 'idle' && x.counts.turns === 1, 'turn done', 20000);
  const list = await core.client.call('subagents.list', { agentId: agent.id });
  const first = list[0];

  await waitFor(async () => {
    const l = await core.client.call('subagents.list', { agentId: agent.id });
    return l.every((s) => s.usage && s.lastText);
  }, { what: 'usage and lastText on both subagents', timeout: 15000 });
  const [a, b] = await core.client.call('subagents.list', { agentId: agent.id });
  assert.deepEqual(a.usage, { total: 5 * 3 + 100 * 3 + 20 * 3, context: 5 + 100 + 3000, model: 'claude-haiku-4-5-20251001' });
  assert.equal(a.lastText, 'Done: Count files here. Found a.txt.');
  assert.equal(b.usage.model, 'claude-sonnet-4-5');

  const all = await transcript(core, agent.id, first.id);
  assert.equal(all.more, false);
  assert.deepEqual(all.lines.map((l) => [l.seq, l.kind, l.tool || '']), [
    [1, 'prompt', ''], [2, 'tool', 'Bash'], [3, 'tool_result', 'Bash'], [4, 'tool', 'Read'], [5, 'tool_result', 'Read'], [6, 'text', ''],
  ]);
  assert.equal(all.lines[0].text, 'Do this: Count files here');
  assert.equal(all.lines[2].text, 'a.txt');
  assert.equal(all.lines[1].detail, 'ls');

  const page1 = await transcript(core, agent.id, first.id, { limit: 2 });
  assert.deepEqual(page1.lines.map((l) => l.seq), [5, 6]);
  assert.equal(page1.more, true);
  const page2 = await transcript(core, agent.id, first.id, { before: 5, limit: 2 });
  assert.deepEqual(page2.lines.map((l) => l.seq), [3, 4]);
  const page3 = await transcript(core, agent.id, first.id, { before: 3, limit: 2 });
  assert.deepEqual(page3.lines.map((l) => l.seq), [1, 2]);
  assert.equal(page3.more, false);

  // what arrived as events is the same file, in seq order
  const seqs = out.filter((e) => e.subagentId === first.id).flatMap((e) => e.lines.map((l) => l.seq));
  assert.deepEqual(seqs, [1, 2, 3, 4, 5, 6]);
  await assert.rejects(transcript(core, agent.id, first.id, { limit: 0 }), (e) => e.code === 'bad_request');
  await assert.rejects(transcript(core, agent.id, first.id, { before: 'x' }), (e) => e.code === 'bad_request');
});

test('background subagents: lines arrive live while they run (subagent.output), in batches', async (t) => {
  const core = await startCore({ env: { CC_FAKE_SUBAGENT_MS: '2500', CC_LONG_TURN_MS: '1' } });
  t.after(() => core.dispose());
  const space = await core.space();
  const out = [];
  const updated = [];
  core.client.on('subagent.output', (d) => out.push({ ...d, at: Date.now() }));
  core.client.on('subagent.updated', (d) => updated.push(d.subagent));
  const agent = await core.client.call('agents.create', { spaceId: space.id, name: 'live', prompt: 'subagents:2 bg' });
  // while both still run (the fake pauses 2.5 s): prompt + the ls call are in each file
  await waitFor(() => out.length >= 2, { what: 'live output', timeout: 15000 });
  const running = await core.client.call('subagents.list', { agentId: agent.id });
  assert.ok(running.some((s) => s.state === 'running'), 'still running when the first lines arrive');
  const id = running[0].id;
  await waitFor(async () => (await transcript(core, agent.id, id)).lines.length >= 2, { what: 'prompt and ls call' });
  const live = await transcript(core, agent.id, id);
  assert.deepEqual(live.lines.map((l) => l.kind), ['prompt', 'tool']);
  assert.equal((await core.client.call('subagents.list', { agentId: agent.id })).find((x) => x.id === id).state, 'running');
  await core.waitStatus(agent.id, (x) => x.state === 'idle' && x.counts.turns >= 3, 'all done', 30000);
  await waitFor(async () => (await transcript(core, agent.id, id)).lines.length === 6, { what: 'full transcript' });
  assert.deepEqual(out.filter((e) => e.subagentId === id).flatMap((e) => e.lines.map((l) => l.seq)), [1, 2, 3, 4, 5, 6]);
  await waitFor(() => updated.some((s) => s.id === id && s.usage && s.lastText === 'Done: Count files here. Found a.txt.'), { what: 'subagent.updated with usage' });
});

test('after a core restart a finished subagent still pages from its file, with its usage', async (t) => {
  const home = tempHome();
  let core = await startCore({ home });
  t.after(async () => { await core.dispose(); rmrf(home); });
  const space = await core.space();
  const agent = await core.client.call('agents.create', { spaceId: space.id, name: 'rs', prompt: 'subagents:1' });
  await core.waitStatus(agent.id, (x) => x.state === 'idle' && x.counts.turns === 1, 'turn done', 20000);
  const [sub] = await core.client.call('subagents.list', { agentId: agent.id });
  await waitFor(async () => (await core.client.call('subagents.list', { agentId: agent.id }))[0].usage, { what: 'usage', timeout: 15000 });
  await new Promise((r) => setTimeout(r, 300)); // subagents.json is written with the usage
  await core.stop();
  core = await startCore({ home });
  const [again] = await core.client.call('subagents.list', { agentId: agent.id });
  assert.equal(again.usage.model, 'claude-haiku-4-5-20251001', 'usage survives a restart');
  assert.equal(again.lastText, 'Done: Count files here. Found a.txt.');
  const page = await transcript(core, agent.id, sub.id, { limit: 3 });
  assert.deepEqual(page.lines.map((l) => l.seq), [4, 5, 6]);
  assert.equal(page.more, true);
});
