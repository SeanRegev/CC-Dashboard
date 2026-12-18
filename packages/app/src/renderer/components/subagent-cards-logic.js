// @ts-check
/**
 * Pure helpers of the subagent cards (M4 track C): ordering, folding finished ones, labels. No DOM.
 * Unit-tested in tests/unit/subagent-cards-logic.test.js.
 */
import { typeInfo, subagentTitle, stateInfo, formatDuration, subagentDuration, clip } from './activity-logic.js';
import { modelLabel, formatTokens, gaugeLevel } from '../logic.js';

/**
 * Split a session's subagents: `active` (running, needs-you first, then oldest first), `failed` (failed or stopped,
 * newest first; they stay visible) and `done` (finished fine; folded into "✓ N done").
 * @param {any[]} subs
 */
export function splitSubagents(subs) {
  const list = subs || [];
  const active = list.filter((s) => s.state === 'running')
    .sort((a, b) => (b.needsYou ? 1 : 0) - (a.needsYou ? 1 : 0) || (a.startedAt || 0) - (b.startedAt || 0));
  const failed = list.filter((s) => s.state === 'failed' || s.state === 'stopped').sort((a, b) => (b.endedAt || 0) - (a.endedAt || 0));
  const done = list.filter((s) => s.state === 'done').sort((a, b) => (b.endedAt || 0) - (a.endedAt || 0));
  return { active, failed, done };
}

/** The model to show: "Haiku 4.5", or '' when the subagent has none (the UI leaves it out). @param {{model?: string}} s */
export function subModelLabel(s) { return s && s.model ? modelLabel(s.model) : ''; }

/** The tool a running subagent is using, with its detail: "Bash npm test", or ''. @param {any} s */
export function subTool(s) {
  if (s.state === 'running' && s.tool) return s.detail ? `${s.tool} ${clip(s.detail, 28)}` : s.tool;
  return '';
}

/** What a running subagent is doing: "needs you", or its tool and detail. @param {any} s */
export function subDoing(s) {
  return s.needsYou ? 'needs you' : subTool(s);
}

/**
 * The activity line of a card, like an agent's: its tool, else its last reply, else its summary, else its state.
 * Never empty, so a subagent's card has the same lines as an agent's.
 * @param {any} s
 */
export function subActivity(s) {
  return subTool(s) || (s.lastText && String(s.lastText).replace(/\s+/g, ' ').trim()) || (s.summary && String(s.summary).replace(/\s+/g, ' ').trim()) || stateInfo(s.state).label;
}

/** The time on a card: running → since it started (ticks), finished → how long it took. @param {any} s @param {number} [now] */
export function subElapsed(s, now = Date.now()) {
  if (!s || !s.startedAt) return '';
  if (s.state === 'running') return formatDuration(Math.max(0, now - s.startedAt));
  return subagentDuration(s, now);
}

/** The accessible name of a card: everything the card shows, in a sentence. @param {any} s @param {number} [now] */
export function cardLabel(s, now = Date.now()) {
  const info = typeInfo(s.type);
  const parts = [`${info.label} subagent: ${subagentTitle(s)}`, stateInfo(s.state).label];
  const model = subModelLabel(s);
  if (model) parts.push(`model ${model}`);
  const doing = subDoing(s);
  if (doing) parts.push(s.needsYou ? 'needs you' : `using ${doing}`);
  const t = subElapsed(s, now);
  if (t) parts.push(t);
  return parts.join(', ');
}

/** A key that changes when the cards would look different (time excluded: it ticks on its own). @param {any[]} subs */
export function cardsKey(subs) {
  return (subs || []).map((s) => [s.id, s.title, s.type, s.model || '', s.state, s.tool || '', s.detail || '', s.needsYou ? 1 : 0, s.endedAt || 0, s.usage ? `${s.usage.total}/${s.usage.context}` : '', s.lastText || ''].join('|')).join('~');
}

/** A summary line: "2 running · 1 needs you · ✓ 3 done · ✗ 1 failed". @param {any[]} subs */
export function summaryLine(subs) {
  const { active, failed, done } = splitSubagents(subs);
  const needs = active.filter((s) => s.needsYou).length;
  return [active.length ? `${active.length} running` : '', needs ? `${needs} needs you` : '', done.length ? `✓ ${done.length} done` : '', failed.length ? `✗ ${failed.length} failed` : ''].filter(Boolean).join(' · ');
}

/**
 * What the grid and the board show of a session's subagents (user decision, M6): running, failed and stopped ones;
 * finished ones fold into "✓ N done" unless "Show finished" is on (then they follow, newest first).
 * @param {any[]} subs @param {boolean} [showFinished]
 * @returns {{shown: any[], done: any[]}}
 */
export function visibleSubagents(subs, showFinished = false) {
  const { active, failed, done } = splitSubagents(subs);
  return { shown: [...active, ...failed, ...(showFinished ? done : [])], done };
}

/** The board column of a subagent: needs you, working, done (shown finished ones) or stopped (failed and stopped). @param {any} s */
export function subBoardColumn(s) {
  if (s.state === 'running') return s.needsYou ? 'needs' : 'working';
  return s.state === 'done' ? 'done' : 'stopped';
}

/** Context window of a model, as far as its name tells: 1M for "[1m]" / "-1m" names, else 200k. @param {string} [model] */
export function contextWindowOf(model) { return /(\[1m\]|-1m\b)/i.test(model || '') ? 1_000_000 : 200_000; }

/**
 * A subagent's own numbers for its card: tokens it used and how full its context is (an estimate: the window is
 * guessed from the model name). Null without usage.
 * @param {any} s
 * @returns {{tokens: string, pct: number, level: string, text: string, title: string}|null}
 */
export function subUsage(s) {
  const u = s && s.usage;
  if (!u || typeof u.total !== 'number') return null;
  const win = contextWindowOf(u.model || s.model);
  const pct = Math.max(0, Math.min(100, Math.round(((u.context || 0) / win) * 100)));
  const tokens = formatTokens(u.total);
  return {
    tokens, pct, level: gaugeLevel(pct), text: `~${pct}%`,
    title: `${tokens} tokens used by this subagent. Context about ${pct}% full (${formatTokens(u.context || 0)} of ${formatTokens(win)}, an estimate).`,
  };
}

/**
 * One transcript line as a single read-only row: an icon, the words, a css kind.
 * @param {{kind?: string, tool?: string, detail?: string, text?: string}} l
 * @returns {{icon: string, text: string, kind: string}}
 */
export function transcriptRow(l) {
  switch (l.kind) {
    case 'prompt': return { icon: '▸', text: clip(l.text, 400), kind: 'prompt' };
    case 'tool': return { icon: '⚙', text: clip(`${l.tool || ''} ${l.detail || ''}`, 400), kind: 'tool' };
    case 'tool_result': return { icon: '↳', text: clip(l.text || `${l.tool || ''} done`, 400), kind: 'result' };
    case 'tool_error': return { icon: '✗', text: clip(l.text || `${l.tool || ''} failed`, 400), kind: 'error' };
    default: return { icon: '', text: clip(l.text, 400), kind: 'text' };
  }
}

/** Merge new transcript lines into the known ones (by seq, oldest first), keeping the last `max`. @param {any[]} old @param {any[]} fresh @param {number} [max] */
export function mergeLines(old, fresh, max = 40) {
  const bySeq = new Map();
  for (const l of [...(old || []), ...(fresh || [])]) if (l && typeof l.seq === 'number') bySeq.set(l.seq, l);
  return [...bySeq.values()].sort((a, b) => a.seq - b.seq).slice(-max);
}
