// @ts-check
'use strict';
/**
 * Context size and plan limits of a Codex session, from the last `token_count` record in its session file
 * (~/.codex/sessions/…/rollout-*.jsonl, named in every hook). The file's format is Codex's own and can change:
 * everything here is optional, and anything unknown gives null instead of a guess.
 */
const fs = require('fs');

/** How much of the end of the file is read. */
const TAIL = 512 * 1024;
const num = (/** @type {any} */ v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/** @param {any} w a limit window @returns {{minutes: number|null, limit: {usedPct: number, resetsAt: number}}|null} */
function windowOf(w) {
  const used = num(w && w.used_percent);
  if (used === null) return null;
  return { minutes: num(w.window_minutes), limit: { usedPct: Math.max(0, Math.min(100, used)), resetsAt: Math.round((num(w.resets_at) || 0) * 1000) } };
}

/**
 * @param {string} text  the end of a session file
 * @returns {{usage: import('./types').AgentUsage, limits: {fiveHour?: any, sevenDay?: any, updatedAt: number}|null}|null}
 */
function parseTail(text) {
  const lines = text.split('\n');
  let model = '';
  /** @type {any} */ let last = null;
  for (let i = lines.length - 1; i >= 0 && !(last && model); i--) {
    const l = lines[i];
    if (!(!last && l.includes('"token_count"')) && !(!model && l.includes('"turn_context"'))) continue;
    let d;
    try { d = JSON.parse(l); } catch { continue; } // the first line of the tail, or one being written
    const p = d && d.payload;
    if (!p) continue;
    if (!last && d.type === 'event_msg' && p.type === 'token_count' && p.info) last = { at: Date.parse(d.timestamp) || 0, p };
    else if (!model && d.type === 'turn_context' && typeof p.model === 'string') model = p.model;
  }
  if (!last) return null;
  const total = last.p.info.total_token_usage || {};
  const recent = last.p.info.last_token_usage || {};
  const context = num(recent.input_tokens) || 0;
  const size = num(last.p.info.model_context_window) || 0;
  /** @type {any} */
  const usage = { total: num(total.total_tokens) || 0, context, contextPct: size ? Math.min(100, Math.round((context / size) * 1000) / 10) : 0, model };
  if (size) usage.contextWindow = size;

  const rl = last.p.rate_limits || {};
  /** @type {any} */
  const limits = { updatedAt: last.at };
  // By length, not by name: a plan with only a weekly limit may report it as the primary one.
  for (const w of [windowOf(rl.primary), windowOf(rl.secondary)]) {
    if (w && w.minutes !== null) limits[w.minutes <= 24 * 60 ? 'fiveHour' : 'sevenDay'] = w.limit;
  }
  return { usage, limits: last.at && (limits.fiveHour || limits.sevenDay) ? limits : null };
}

/** @param {string} file @returns {ReturnType<typeof parseTail>} */
function readCodexUsage(file) {
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const size = fs.fstatSync(fd).size;
    const buf = Buffer.alloc(Math.min(size, TAIL));
    fs.readSync(fd, buf, 0, buf.length, size - buf.length);
    return parseTail(buf.toString('utf8'));
  } catch {
    return null;
  } finally {
    if (fd !== undefined) try { fs.closeSync(fd); } catch { /* ignore */ }
  }
}

module.exports = { readCodexUsage, parseTail };
