'use strict';
// M6 track A: an outside session's subagent gets transcript lines, usage and lastText from the file the core already tails.
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const { startCore, claudeCmd, waitFor, FIXTURES, REPO } = require('./helpers');
const { projectDirName } = require('../../packages/core/src/transcript');

const FAKE_REG = path.join(REPO, 'tests', 'fake-claude-registry', 'claude.js');
const WRAPPED = claudeCmd(path.join(FIXTURES, 'wrapped-claude.js'));
const SID = '00000000-0000-4000-8000-000000000001';
const FAST = { CC_EXTERNAL_POLL_MS: '100', CC_EXTERNAL_TAIL_MS: '100' };

test('outside session: subagents.transcript, subagent.output and usage', async (t) => {
  const core = await startCore({ claude: WRAPPED, env: FAST });
  t.after(() => core.dispose());
  const config = core.env.CLAUDE_CONFIG_DIR;
  const space = await core.space('proj');
  const dir = path.join(config, 'projects', projectDirName(space.path));
  const subDir = path.join(dir, SID, 'subagents');
  fs.mkdirSync(subDir, { recursive: true });
  fs.copyFileSync(path.join(REPO, 'tests', 'fixtures', 'sessions', 'main-transcript.jsonl'), path.join(dir, `${SID}.jsonl`));
  const proc = spawn(process.execPath, [FAKE_REG, '--session', SID, '--cwd', space.path, '--status', 'busy'], { env: { ...process.env, CLAUDE_CONFIG_DIR: config }, stdio: ['pipe', 'pipe', 'inherit'], windowsHide: true });
  t.after(() => { if (proc.exitCode === null) proc.kill('SIGKILL'); });
  const out = core.collect('subagent.output');
  const updated = core.collect('subagent.updated');
  const id = 'ab12';
  const file = path.join(subDir, `agent-${id}.jsonl`);
  const row = (type, content, extra = {}) => JSON.stringify({ type, isSidechain: true, timestamp: new Date().toISOString(), message: { role: type, content, ...extra } }) + '\n';
  fs.writeFileSync(path.join(subDir, `agent-${id}.meta.json`), JSON.stringify({ agentType: 'Explore', description: 'Find token call sites', requestShape: 'background' }));
  fs.writeFileSync(file, row('user', 'Find token use')
    + row('assistant', [{ type: 'tool_use', id: 'tg', name: 'Grep', input: { pattern: 'token' } }], { id: 'm1', model: 'claude-haiku-4-5', usage: { input_tokens: 2, output_tokens: 8, cache_creation_input_tokens: 40, cache_read_input_tokens: 100 } }));
  const agentId = `ext:${SID}`;
  await waitFor(() => out.some((o) => o.agentId === agentId && o.subagentId === id), { what: 'subagent.output', timeout: 15000 });
  fs.appendFileSync(file, row('user', [{ type: 'tool_result', tool_use_id: 'tg', content: 'src/a.js:1' }])
    + row('assistant', [{ type: 'text', text: 'Found it in a.js' }], { id: 'm2', model: 'claude-haiku-4-5', usage: { input_tokens: 2, output_tokens: 12, cache_creation_input_tokens: 0, cache_read_input_tokens: 150 } }));
  await waitFor(() => updated.some((u) => u.subagent.id === id && u.subagent.lastText === 'Found it in a.js'), { what: 'lastText update' });
  const sub = (await core.client.call('subagents.list', { agentId })).find((s) => s.id === id);
  assert.deepEqual(sub.usage, { total: 2 + 8 + 40 + 2 + 12, context: 152, model: 'claude-haiku-4-5' });
  const page = await core.client.call('subagents.transcript', { agentId, subagentId: id });
  assert.deepEqual(page.lines.map((l) => [l.seq, l.kind, l.tool || '']), [[1, 'prompt', ''], [2, 'tool', 'Grep'], [3, 'tool_result', 'Grep'], [4, 'text', '']]);
  assert.equal(page.more, false);
  const older = await core.client.call('subagents.transcript', { agentId, subagentId: id, before: 4, limit: 2 });
  assert.deepEqual(older.lines.map((l) => l.seq), [2, 3]);
  assert.equal(older.more, true);
  assert.deepEqual(out.filter((o) => o.subagentId === id).flatMap((o) => o.lines.map((l) => l.seq)), [1, 2, 3, 4]);
  await assert.rejects(core.client.call('subagents.transcript', { agentId, subagentId: 'nope' }), (e) => e.code === 'not_found');
});
