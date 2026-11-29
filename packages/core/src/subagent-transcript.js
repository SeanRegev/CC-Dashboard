// @ts-check
'use strict';
/**
 * A subagent's conversation (contract v6): <projects>/<dir>/<sessionId>/subagents/agent-<id>.jsonl → TranscriptLine[].
 * No model call, no tokens. Used by activity.js (the core's own sessions) and external.js (outside sessions).
 *
 *   parseSubagentLine   pure: one parsed JSONL object → TranscriptLines (without seq), caps from protocol.js
 *   SubagentFeed        one subagent file: incremental tail (byte offset, half-written last line waits),
 *                       the last MEM_LINES lines in memory, usage (UsageReader) and lastText, paging.
 *                       The file is the record: older pages are read from it again (seq = line number, so
 *                       a re-parse from byte 0 gives the same seq).
 */
const fs = require('fs');
const { TranscriptTail, parseJsonLines } = require('./transcript');
const { UsageReader } = require('./usage');
const { summarizeTool } = require('./status');

const MAX_DETAIL = 300;
const MAX_TEXT = 4000;
const MAX_RESULT = 1000;
const MAX_LAST_TEXT = 300;
const MEM_LINES = 2000;
const PAGE_DEFAULT = 300;
const PAGE_MAX = 1000;
/** One read of the file takes at most this much; the rest comes with the next poll. */
const READ_CHUNK = 1024 * 1024;
/** Re-reading a file for an old page never reads more than this (from byte 0). */
const MAX_FILE_PAGE = 64 * 1024 * 1024;

/**
 * @typedef {import('../../shared/protocol').TranscriptLine} TranscriptLine
 * @typedef {Omit<TranscriptLine, 'seq'>} RawLine
 * @typedef {{pending: Map<string, string>}} LineState  tool_use id -> tool name, to name a result
 */

/** @returns {LineState} */
function newLineState() { return { pending: new Map() }; }

/** @param {string} s @param {number} max */
function cap(s, max) { return String(s || '').trim().slice(0, max); }

/** @param {string} s @param {number} max */
function oneLine(s, max) { return String(s || '').split(/\s+/).filter(Boolean).join(' ').slice(0, max); }

/** @param {any} obj @param {number} fallback */
function timeOf(obj, fallback) {
  const t = typeof obj.timestamp === 'string' ? Date.parse(obj.timestamp) : NaN;
  return Number.isFinite(t) ? t : fallback;
}

/** Text of a tool_result's content (string, or text blocks). @param {any} c */
function resultText(c) {
  if (typeof c === 'string') return c;
  if (!Array.isArray(c)) return '';
  return c.filter((b) => b && b.type === 'text' && typeof b.text === 'string').map((b) => b.text).join('\n');
}

/** A user text that is the conversation, not a reminder or command output. @param {string} t */
function isConversation(t) {
  return Boolean(t) && !/^<(system-reminder|local-command-stdout|bash-stdout|command-name)>/.test(t);
}

/**
 * One transcript line → TranscriptLines (no seq). Only user / assistant lines count; thinking blocks,
 * snapshots, progress lines and anything unknown give [].
 * @param {any} obj @param {LineState} st @param {number} [now]
 * @returns {RawLine[]}
 */
function parseSubagentLine(obj, st, now = Date.now()) {
  if (!obj || typeof obj !== 'object' || (obj.type !== 'user' && obj.type !== 'assistant')) return [];
  const msg = obj.message;
  if (!msg || typeof msg !== 'object') return [];
  const at = timeOf(obj, now);
  /** @type {RawLine[]} */
  const out = [];
  const content = msg.content;
  if (obj.type === 'assistant') {
    if (!Array.isArray(content)) return [];
    for (const b of content) {
      if (!b || typeof b !== 'object') continue;
      if (b.type === 'text' && typeof b.text === 'string' && b.text.trim()) {
        out.push({ at, kind: 'text', text: cap(b.text, MAX_TEXT) });
      } else if (b.type === 'tool_use' && typeof b.name === 'string') {
        const input = b.input && typeof b.input === 'object' ? b.input : {};
        if (typeof b.id === 'string') {
          st.pending.set(b.id, b.name);
          if (st.pending.size > 500) st.pending.delete(/** @type {string} */ (st.pending.keys().next().value));
        }
        /** @type {RawLine} */
        const l = { at, kind: 'tool', tool: b.name };
        const detail = oneLine(summarizeTool(b.name, input), MAX_DETAIL);
        if (detail) l.detail = detail;
        out.push(l);
      }
    }
    return out;
  }
  if (obj.isMeta === true) return [];
  if (typeof content === 'string') {
    const t = cap(content, MAX_TEXT);
    return isConversation(t) ? [{ at, kind: 'prompt', text: t }] : [];
  }
  if (!Array.isArray(content)) return [];
  for (const b of content) {
    if (!b || typeof b !== 'object') continue;
    if (b.type === 'tool_result' && typeof b.tool_use_id === 'string') {
      const tool = st.pending.get(b.tool_use_id) || '';
      st.pending.delete(b.tool_use_id);
      /** @type {RawLine} */
      const l = { at, kind: b.is_error === true ? 'tool_error' : 'tool_result' };
      if (tool) l.tool = tool;
      const text = cap(resultText(b.content), MAX_RESULT);
      if (text) l.text = text;
      out.push(l);
    } else if (b.type === 'text' && typeof b.text === 'string') {
      const t = cap(b.text, MAX_TEXT);
      if (isConversation(t)) out.push({ at, kind: 'prompt', text: t });
    }
  }
  return out;
}

/** Parse a whole file's text into lines with seq 1.. (used for old pages). @param {string} text @returns {TranscriptLine[]} */
function parseText(text) {
  const st = newLineState();
  /** @type {TranscriptLine[]} */
  const out = [];
  for (const obj of parseJsonLines(text)) for (const l of parseSubagentLine(obj, st, 0)) out.push({ seq: out.length + 1, ...l });
  return out;
}

/**
 * Newest `limit` lines older than `before`. @param {TranscriptLine[]} lines oldest first
 * @param {number|undefined} before @param {number|undefined} limit
 */
function slicePage(lines, before, limit) {
  const n = Number(limit);
  const lim = Number.isFinite(n) && n >= 1 ? Math.min(PAGE_MAX, Math.floor(n)) : PAGE_DEFAULT;
  const older = typeof before === 'number' && Number.isFinite(before) ? lines.filter((l) => l.seq < before) : lines;
  return { lines: older.slice(-lim).map((l) => ({ ...l })), more: older.length > lim };
}

class SubagentFeed {
  /** @param {string} file @param {{memLines?: number, readChunk?: number}} [opts] */
  constructor(file, opts = {}) {
    this.file = file;
    this.memLines = opts.memLines || MEM_LINES;
    this.tail = new TranscriptTail(file, { maxFirstRead: Number.MAX_SAFE_INTEGER, maxRead: opts.readChunk || READ_CHUNK });
    this.usageReader = new UsageReader();
    this.st = newLineState();
    this.seq = 0;
    /** @type {TranscriptLine[]} newest last */
    this.lines = [];
    /** the file's seq matches line numbers (false after the file was rewritten) */
    this.fileSeqOk = true;
    this.lastText = '';
    /** @type {{total: number, context: number, model: string}|undefined} */
    this.usage = undefined;
  }

  /**
   * Read what is new. @param {number} [now]
   * @returns {{lines: TranscriptLine[], usageChanged: boolean, lastTextChanged: boolean}}
   */
  poll(now = Date.now()) {
    const { lines: objs, reset } = this.tail.read();
    if (reset) {
      this.st = newLineState();
      this.lines = [];
      this.fileSeqOk = false;
      this.usageReader.forget(this.file);
    }
    /** @type {TranscriptLine[]} */
    const fresh = [];
    let lastText = this.lastText;
    for (const obj of objs) {
      for (const l of parseSubagentLine(obj, this.st, now)) {
        const line = { seq: ++this.seq, ...l };
        fresh.push(line);
        if (line.kind === 'text' && line.text) lastText = line.text.slice(0, MAX_LAST_TEXT);
      }
    }
    if (fresh.length) {
      this.lines.push(...fresh);
      if (this.lines.length > this.memLines) this.lines.splice(0, this.lines.length - this.memLines);
    }
    const lastTextChanged = lastText !== this.lastText;
    this.lastText = lastText;
    let usageChanged = false;
    if (objs.length || reset || !this.usage) {
      const u = this.usageReader.read(this.file);
      if (u && u.total + u.context > 0) {
        const next = { total: u.total, context: u.context, model: u.model };
        if (!this.usage || next.total !== this.usage.total || next.context !== this.usage.context || next.model !== this.usage.model) {
          this.usage = next;
          usageChanged = true;
        }
      }
    }
    return { lines: fresh, usageChanged, lastTextChanged };
  }

  /** Free the in-memory lines of a finished subagent (older pages come from the file). */
  dropMemory() { this.lines = []; }

  /**
   * One page: {before, limit default 300, max 1000} → { lines, more }. From memory when it holds enough, else
   * from the file (read again from byte 0, so seq agree).
   * @param {{before?: number, limit?: number}} [p]
   */
  page(p = {}) {
    const n = Number(p.limit);
    const lim = Number.isFinite(n) && n >= 1 ? Math.min(PAGE_MAX, Math.floor(n)) : PAGE_DEFAULT;
    const olderInMem = this.lines.filter((l) => typeof p.before !== 'number' || l.seq < p.before);
    const memHasAll = this.lines.length > 0 && this.lines[0].seq <= 1;
    if (olderInMem.length > lim || memHasAll || !this.fileSeqOk) return slicePage(this.lines, p.before, lim);
    this.poll(); // what the file holds now, before reading it again
    let text = '';
    try {
      const fd = fs.openSync(this.file, 'r');
      try {
        const size = fs.fstatSync(fd).size;
        // the whole file (to its last whole line): seq are line numbers, so lines the tail has not reached yet (a big
        // file is read in chunks) get the same seq it will give them. Never just up to tail.offset: that is the first chunk.
        const len = Math.min(size, MAX_FILE_PAGE);
        const buf = Buffer.alloc(len);
        const got = fs.readSync(fd, buf, 0, len, 0);
        const end = buf.subarray(0, got).lastIndexOf(0x0a) + 1;
        text = buf.subarray(0, end).toString('utf8');
      } finally { fs.closeSync(fd); }
    } catch { return slicePage(this.lines, p.before, lim); }
    return slicePage(parseText(text), p.before, lim);
  }
}

module.exports = {
  MAX_DETAIL, MAX_TEXT, MAX_RESULT, MAX_LAST_TEXT, MEM_LINES, PAGE_DEFAULT, PAGE_MAX,
  parseSubagentLine, parseText, slicePage, newLineState, SubagentFeed,
};
