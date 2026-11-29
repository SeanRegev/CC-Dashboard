'use strict';
// M6 track A: parsing a subagent's transcript file, the incremental feed, paging.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { tempHome, rmrf } = require('./helpers');
const { parseSubagentLine, newLineState, parseText, slicePage, SubagentFeed, MAX_TEXT, MAX_RESULT, MAX_DETAIL } = require('../../packages/core/src/subagent-transcript');

const FIXTURE = path.join(__dirname, '..', 'fixtures', 'sessions', 'agent-ae0d14e7ad2db2bf5.jsonl');

test('parser: the real fixture → prompt, tool, tool_result, text', () => {
  const lines = parseText(fs.readFileSync(FIXTURE, 'utf8'));
  assert.ok(lines.length >= 5);
  assert.deepEqual(lines.map((l) => l.seq), lines.map((_, i) => i + 1));
  assert.equal(lines[0].kind, 'prompt');
  assert.match(lines[0].text, /^Working directory/);
  assert.deepEqual([lines[1].kind, lines[1].tool, lines[1].detail], ['tool', 'Bash', 'ls']);
  assert.deepEqual([lines[2].kind, lines[2].tool, lines[2].text], ['tool_result', 'Bash', 'a.txt']);
  assert.equal(lines[3].tool, 'Read');
  assert.equal(lines[lines.length - 1].kind, 'text');
  assert.ok(lines.every((l) => Number.isFinite(l.at) && l.at > 0));
});

test('parser: caps, errors, skipped lines', () => {
  const st = newLineState();
  const user = (content) => ({ type: 'user', timestamp: '2026-01-01T00:00:00Z', message: { role: 'user', content } });
  const asst = (content) => ({ type: 'assistant', timestamp: '2026-01-01T00:00:01Z', message: { role: 'assistant', content } });
  assert.equal(parseSubagentLine(user('x'.repeat(9000)), st)[0].text.length, MAX_TEXT);
  const call = parseSubagentLine(asst([{ type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'echo ' + 'y'.repeat(900) } }]), st);
  assert.equal(call[0].kind, 'tool');
  assert.ok(call[0].detail.length <= MAX_DETAIL);
  const err = parseSubagentLine(user([{ type: 'tool_result', tool_use_id: 't1', is_error: true, content: [{ type: 'text', text: 'z'.repeat(5000) }] }]), st);
  assert.deepEqual([err[0].kind, err[0].tool, err[0].text.length], ['tool_error', 'Bash', MAX_RESULT]);
  assert.deepEqual(parseSubagentLine(asst([{ type: 'thinking', thinking: 'hmm' }]), st), []);
  assert.deepEqual(parseSubagentLine({ type: 'file-history-snapshot' }, st), []);
  assert.deepEqual(parseSubagentLine(user('<system-reminder>x</system-reminder>'), st), []);
  assert.deepEqual(parseSubagentLine(null, st), []);
  assert.deepEqual(parseSubagentLine({ type: 'user', isMeta: true, message: { content: [{ type: 'text', text: 'hi' }] } }, st), []);
});

function tmpFile() {
  const dir = tempHome();
  return { dir, file: path.join(dir, 'agent-x.jsonl') };
}
const row = (type, content, extra = {}) => JSON.stringify({ type, timestamp: new Date().toISOString(), message: { role: type, content, ...extra } }) + '\n';
const reply = (n, text) => row('assistant', [{ type: 'text', text }], { id: `m${n}`, model: 'claude-haiku-4-5', usage: { input_tokens: 3, output_tokens: 10, cache_creation_input_tokens: 100, cache_read_input_tokens: 500 } });

test('feed: incremental, half-written last line waits, usage and lastText', (t) => {
  const { dir, file } = tmpFile();
  t.after(() => rmrf(dir));
  const feed = new SubagentFeed(file);
  assert.deepEqual(feed.poll().lines, [], 'no file yet');
  fs.writeFileSync(file, row('user', 'do it') + reply(1, 'first'));
  const a = feed.poll();
  assert.deepEqual(a.lines.map((l) => [l.seq, l.kind]), [[1, 'prompt'], [2, 'text']]);
  assert.equal(a.usageChanged, true);
  assert.deepEqual(feed.usage, { total: 113, context: 603, model: 'claude-haiku-4-5' });
  assert.equal(feed.lastText, 'first');
  assert.deepEqual(feed.poll().lines, []);
  const half = reply(2, 'x'.repeat(400));
  fs.appendFileSync(file, half.slice(0, 60));
  assert.deepEqual(feed.poll().lines, [], 'half a line is not read');
  fs.appendFileSync(file, half.slice(60));
  const b = feed.poll();
  assert.deepEqual(b.lines.map((l) => l.seq), [3]);
  assert.equal(b.lastTextChanged, true);
  assert.equal(feed.lastText.length, 300, 'lastText is capped at 300');
  assert.equal(feed.usage.total, 226);
});

test('feed: memory is capped; paging reads older lines from the file with the same seq', (t) => {
  const { dir, file } = tmpFile();
  t.after(() => rmrf(dir));
  let text = '';
  for (let i = 1; i <= 50; i++) text += reply(i, `line ${i}`);
  fs.writeFileSync(file, text);
  const feed = new SubagentFeed(file, { memLines: 10 });
  feed.poll();
  assert.equal(feed.lines.length, 10);
  const last = feed.page({ limit: 5 });
  assert.deepEqual(last.lines.map((l) => l.seq), [46, 47, 48, 49, 50]);
  assert.equal(last.more, true);
  const older = feed.page({ before: 46, limit: 5 });
  assert.deepEqual(older.lines.map((l) => l.seq), [41, 42, 43, 44, 45]);
  assert.equal(older.lines[0].text, 'line 41');
  assert.equal(older.more, true);
  const first = feed.page({ before: 6, limit: 300 });
  assert.deepEqual(first.lines.map((l) => l.seq), [1, 2, 3, 4, 5]);
  assert.equal(first.more, false);
  feed.dropMemory();
  assert.deepEqual(feed.page({ limit: 2 }).lines.map((l) => l.seq), [49, 50], 'a finished subagent pages from the file');
  assert.equal(feed.page({ limit: 5000 }).lines.length, 50);
});

test('slicePage: default 300, max 1000', () => {
  const lines = Array.from({ length: 1500 }, (_, i) => ({ seq: i + 1, at: 1, kind: 'text', text: 't' }));
  assert.equal(slicePage(lines).lines.length, 300);
  assert.equal(slicePage(lines, undefined, 5000).lines.length, 1000);
  assert.equal(slicePage(lines, 1501, 5000).more, true);
});

test('feed: a rewritten (shorter) file starts over without reusing seq', (t) => {
  const { dir, file } = tmpFile();
  t.after(() => rmrf(dir));
  fs.writeFileSync(file, reply(1, 'a') + reply(2, 'b') + reply(3, 'c'));
  const feed = new SubagentFeed(file);
  feed.poll();
  fs.writeFileSync(file, reply(9, 'z'));
  const r = feed.poll();
  assert.deepEqual(r.lines.map((l) => l.seq), [4]);
  assert.deepEqual(feed.page().lines.map((l) => l.seq), [4]);
});

test('feed: a big file read in chunks (a fresh feed, e.g. after a core restart) still pages the newest lines first', (t) => {
  const { dir, file } = tmpFile();
  t.after(() => rmrf(dir));
  let text = '';
  for (let i = 1; i <= 400; i++) text += reply(i, `line ${i}`);
  fs.writeFileSync(file, text);
  const feed = new SubagentFeed(file, { memLines: 10, readChunk: 4096 }); // the file is many chunks
  const last = feed.page({ limit: 3 }); // asked before the feed ever caught up
  assert.deepEqual(last.lines.map((l) => l.seq), [398, 399, 400], 'the end of the conversation, not the end of the first chunk');
  assert.equal(last.more, true);
  // and the feed's own seq agree with the pages when it catches up and a line is added
  for (let i = 0; i < 100; i++) feed.poll();
  fs.appendFileSync(file, reply(401, 'line 401'));
  assert.deepEqual(feed.poll().lines.map((l) => l.seq), [401]);
});
