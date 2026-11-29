// @ts-check
/**
 * Pure helpers of the subagent view (M6 track B; no DOM, so Node tests import it): tab ids, how a TranscriptLine
 * is shown, follow-the-bottom, the footer's context numbers, the quick switcher's subagent entries.
 * Types: Subagent and TranscriptLine in packages/shared/protocol.js (v6).
 */
import { clip, subagentTitle, typeInfo } from './activity-logic.js';

export const SUB_TAB_PREFIX = 'sub:';
/** Lines kept (and rendered) at most while following the live end. */
export const MAX_RENDER_LINES = 1500;
/** Lines asked from the core per request. */
export const PAGE_LINES = 300;
/** A tool result shows at most this many lines (the rest is "… +N lines"). */
export const RESULT_LINES = 4;

/** Tab id of a subagent: "sub:<agentId>/<subagentId>". @param {string} agentId @param {string} subagentId */
export function subTabId(agentId, subagentId) { return `${SUB_TAB_PREFIX}${agentId}/${subagentId}`; }

/** @param {any} id */
export function isSubTab(id) { return typeof id === 'string' && id.startsWith(SUB_TAB_PREFIX); }

/**
 * Split a tab id. Agent ids ("ext:<sessionId>" too) hold no "/", so the first "/" separates the two.
 * @param {any} id @returns {{agentId: string, subagentId: string}|null}
 */
export function parseSubTabId(id) {
  if (!isSubTab(id)) return null;
  const rest = id.slice(SUB_TAB_PREFIX.length);
  const i = rest.indexOf('/');
  if (i <= 0 || i === rest.length - 1) return null;
  return { agentId: rest.slice(0, i), subagentId: rest.slice(i + 1) };
}

/**
 * Is this subagent tab still worth keeping? Gone when the parent is gone, or its (loaded) subagent list lacks it.
 * A parent whose list has not loaded yet counts as valid.
 * @param {string} tabId
 * @param {(agentId: string) => boolean} parentExists
 * @param {(agentId: string) => Array<{id: string}>|undefined} listOf
 */
export function subTabValid(tabId, parentExists, listOf) {
  const p = parseSubTabId(tabId);
  if (!p || !parentExists(p.agentId)) return false;
  const list = listOf(p.agentId);
  return !list || list.some((s) => s.id === p.subagentId);
}

/** The dot / chip class of a subagent state (agents' state classes: working, idle, needs_you, exited). @param {{state?: string, needsYou?: boolean}} s */
export function dotState(s) {
  if (s && s.needsYou) return 'needs_you';
  switch (s && s.state) {
    case 'running': return 'working';
    case 'done': return 'idle';
    case 'failed': return 'needs_you';
    default: return 'stopped';
  }
}

/** @param {{state?: string, needsYou?: boolean}} s */
export function stateWord(s) {
  if (s && s.needsYou) return 'Needs you';
  return ({ running: 'Working', done: 'Done', failed: 'Failed', stopped: 'Stopped' })[/** @type {string} */ (s && s.state)] || 'Unknown';
}

/**
 * How one line is drawn: a mark, a label, text and what is left out.
 * @param {{kind: string, tool?: string, detail?: string, text?: string}} line
 * @returns {{kind: string, mark: string, label: string, body: string, more: number, error: boolean}}
 */
export function describeLine(line) {
  const kind = line && line.kind;
  const text = String((line && line.text) || '');
  const detail = String((line && line.detail) || '');
  const tool = String((line && line.tool) || '');
  if (kind === 'prompt') return { kind, mark: '❯', label: '', body: text, more: 0, error: false };
  if (kind === 'text') return { kind, mark: '', label: '', body: text, more: 0, error: false };
  if (kind === 'tool') return { kind, mark: '●', label: tool || 'Tool', body: clip(detail, 300), more: 0, error: false };
  if (kind === 'tool_result' || kind === 'tool_error') {
    const err = kind === 'tool_error';
    const all = text.replace(/\s+$/, '').split('\n');
    const shown = all.slice(0, RESULT_LINES);
    const body = shown.join('\n') || (err ? 'failed' : '(no output)');
    return { kind, mark: err ? '✗' : '⎿', label: '', body, more: Math.max(0, all.length - RESULT_LINES), error: err };
  }
  return { kind: String(kind || 'text'), mark: '', label: '', body: text || detail, more: 0, error: false };
}

/** Plain text of a line, for copying. @param {{kind: string, tool?: string, detail?: string, text?: string}} line */
export function lineText(line) {
  const d = describeLine(line);
  if (d.kind === 'tool') return `${d.label}${d.body ? ` ${d.body}` : ''}`;
  return d.body;
}

/** The seq of the last reply text, once the subagent is over: that one is its final answer. @param {Array<{seq: number, kind: string}>} lines @param {string} state */
export function finalSeq(lines, state) {
  if (state === 'running') return null;
  for (let i = lines.length - 1; i >= 0; i--) if (lines[i].kind === 'text') return lines[i].seq;
  return null;
}

/** Is a scroller at (or within `slack` px of) its bottom? */
export function nearBottom(scrollTop, clientHeight, scrollHeight, slack = 24) {
  return scrollHeight - scrollTop - clientHeight <= slack;
}

/**
 * Keep the newest `max` lines when following the live end; never drop what the reader scrolled up to.
 * @template T @param {T[]} lines @param {number} max @param {boolean} following
 */
export function trimLines(lines, max, following) {
  return following && lines.length > max ? lines.slice(lines.length - max) : lines;
}

/**
 * The footer's context numbers. The window is the parent's, when known; without it only tokens are shown.
 * @param {{usage?: {total: number, context: number, model: string}}|null|undefined} sub
 * @param {{contextWindow?: number}|null|undefined} parentUsage
 * @returns {{total: number, context: number, window: number, pct: number}}
 */
export function contextNumbers(sub, parentUsage) {
  const u = (sub && sub.usage) || { total: 0, context: 0 };
  const window = parentUsage && parentUsage.contextWindow > 0 ? parentUsage.contextWindow : 0;
  const pct = window ? Math.max(0, Math.min(100, Math.round((u.context / window) * 100))) : 0;
  return { total: u.total || 0, context: u.context || 0, window, pct };
}

/**
 * Quick-switcher entries for subagents. Query matches title, type label, parent name, state; empty query = all.
 * Running (and needs-you) first, then failed / stopped, then done; newest first within a group.
 * @param {string} query
 * @param {Array<{agentId: string, parentName: string, spaceId?: string, sub: any}>} items
 */
export function filterSubagents(query, items) {
  const q = query.trim().toLowerCase();
  const rank = (/** @type {any} */ s) => (s.needsYou ? 0 : s.state === 'running' ? 1 : s.state === 'done' ? 3 : 2);
  const hay = (/** @type {any} */ it) => `${subagentTitle(it.sub)} ${typeInfo(it.sub.type).label} ${it.sub.type || ''} ${it.parentName} ${stateWord(it.sub)}`.toLowerCase();
  return items
    .filter((it) => !q || q.split(/\s+/).every((w) => hay(it).includes(w)))
    .sort((a, b) => rank(a.sub) - rank(b.sub) || (b.sub.updatedAt || 0) - (a.sub.updatedAt || 0));
}
