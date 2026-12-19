// @ts-check
/**
 * Tasks UI (M5 track E): pure helpers, no DOM. Columns, difficulty table, badge texts, patch parsing.
 * tests/unit/tasks-logic.test.js checks DEFAULT_DIFFICULTY against protocol.js.
 */

import { PROVIDERS } from '../providers.js';

/** Copy of protocol.js DEFAULT_DIFFICULTY (index 0 is ◆1); the unit test keeps them equal. */
export const DEFAULT_DIFFICULTY = Object.freeze([
  Object.freeze({ model: 'haiku', effort: 'low', worktree: false, reviewer: '' }),
  Object.freeze({ model: 'haiku', effort: 'medium', worktree: true, reviewer: 'auto' }),
  Object.freeze({ model: 'sonnet', effort: 'medium', worktree: true, reviewer: 'haiku' }),
  Object.freeze({ model: 'opus', effort: 'medium', worktree: true, reviewer: 'sonnet' }),
  Object.freeze({ model: 'opus', effort: 'high', worktree: true, reviewer: 'human' }),
]);

/** Copy of core/orchestrate/choose.js LEVELS: who picks, the guesses for Claude's side, and Codex's side. The unit test keeps them equal. */
export const LEVELS = Object.freeze([
  { pick: 'auto', use: 0.3, pass: 95, codex: { model: 'gpt-6-luna', effort: 'low', use: 0.3, pass: 95 } },
  { pick: 'auto', use: 0.6, pass: 85, codex: { model: 'gpt-6-luna', effort: 'medium', use: 0.6, pass: 85 } },
  { pick: 'auto', use: 3, pass: 85, codex: { model: 'gpt-6.2-sol', effort: 'medium', use: 2, pass: 80 } },
  { pick: 'auto', use: 6, pass: 80, codex: { model: 'gpt-6.3-astra', effort: 'medium', use: 5, pass: 75 } },
  { pick: 'claude', use: 10, pass: 75, codex: { model: 'gpt-6.3-astra', effort: 'high', use: 9, pass: 65 } },
]);
export const PICK_LABELS = { auto: 'Auto', claude: 'Always Claude', codex: 'Always Codex' };

export const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
export const MODELS = ['haiku', 'sonnet', 'opus'];

/** Meaning of each level, for the picker. */
export const DIFFICULTY_HINTS = ['trivial: a typo, a rename', 'small: one file, clear change', 'normal: a few files', 'hard: cross-cutting', 'hardest: architecture, tricky bugs'];

/**
 * Columns of the Tasks view. Failed tasks sit in Review (they carry the failed review and need a Retry or Discard).
 * @type {Array<{id: string, label: string, states: string[]}>}
 */
export const TASK_COLUMNS = [
  { id: 'queued', label: 'Queued', states: ['queued'] },
  { id: 'running', label: 'Running', states: ['running'] },
  { id: 'review', label: 'Review', states: ['review', 'failed'] },
  { id: 'ready', label: 'Ready', states: ['ready'] },
  { id: 'done', label: 'Done', states: ['merged', 'cancelled'] },
];

/** @param {{state: string}} t */
export function columnOf(t) {
  const c = TASK_COLUMNS.find((x) => x.states.includes(t.state));
  return c ? c.id : 'queued';
}

/** Tasks by column id, oldest first inside a column (Done: newest first). @param {any[]} tasks @returns {Record<string, any[]>} */
export function groupTasks(tasks) {
  /** @type {Record<string, any[]>} */
  const out = {};
  for (const c of TASK_COLUMNS) out[c.id] = [];
  for (const t of tasks) out[columnOf(t)].push(t);
  for (const c of TASK_COLUMNS) out[c.id].sort((a, b) => (c.id === 'done' ? b.updatedAt - a.updatedAt : a.createdAt - b.createdAt));
  return out;
}

/** The space's difficulty table (5 rows), else the defaults. @param {{settings?: any}|null|undefined} space */
export function difficultyTable(space) {
  const d = space && space.settings && space.settings.difficulty;
  return Array.isArray(d) && d.length === 5 ? d : DEFAULT_DIFFICULTY;
}

/** The defaults with both tools: what Reset puts back. */
export const defaultLevels = () => DEFAULT_DIFFICULTY.map((d, i) => ({ ...d, ...LEVELS[i], codex: { ...LEVELS[i].codex } }));

/**
 * The table with both tools, as the core reads it (choose.js levelRow): a table saved before Codex was in it stays
 * with Claude, unless it is the old default. @param {any} space @returns {any[]}
 */
export function levelTable(space) {
  const rows = difficultyTable(space);
  const same = rows.every((/** @type {any} */ r, /** @type {number} */ i) => r.pick === undefined && ['model', 'effort', 'worktree', 'reviewer'].every((k) => r[k] === /** @type {any} */ (DEFAULT_DIFFICULTY[i])[k]));
  return rows.map((/** @type {any} */ r, /** @type {number} */ i) => ({ ...LEVELS[i], pick: same ? LEVELS[i].pick : 'claude', ...r, codex: { ...LEVELS[i].codex, ...(r.codex || {}) } }));
}

/** @param {string} id @returns {string} "gpt-6.2-sol" → "Sol 6.2" */
export function codexLabel(id) {
  const m = PROVIDERS.filter((p) => p.id === 'codex').flatMap((p) => p.models).find(([v]) => v === id);
  return m ? m[1] : id;
}

/** What the difficulty picker says for a level. @param {any} row of levelTable @param {boolean} codex is Codex marked in Tools */
export function levelSummary(row, codex) {
  if (!codex || row.pick === 'claude') return rowSummary(row);
  const cx = `${codexLabel(row.codex.model)} · ${row.codex.effort}`;
  return row.pick === 'codex' ? cx : `${modelLabel(row.model)} or ${codexLabel(row.codex.model)}`;
}

/** "haiku" → "Haiku"; '' → "Default". @param {string} m */
export function modelLabel(m) { return m ? m.charAt(0).toUpperCase() + m.slice(1) : 'Default'; }

/** One level's summary: "Sonnet · medium". @param {{model: string, effort: string}} row */
export function rowSummary(row) { return `${modelLabel(row.model)}${row.effort ? ` · ${row.effort}` : ''}`; }

/** Short state text for a card. @param {any} t */
export function taskStateText(t) {
  switch (t.state) {
    case 'queued': return t.waitingFor ? `waiting for ${t.waitingFor}` : 'queued';
    case 'running': return 'working';
    case 'review': return t.reviewerId ? 'being reviewed' : 'in review';
    case 'ready': return t.review && t.review.human ? 'needs your review' : 'ready to merge';
    case 'failed': return t.error ? `failed: ${t.error}` : 'failed review';
    case 'merged': return 'merged';
    case 'cancelled': return 'cancelled';
    default: return t.state;
  }
}

/** The verdict badge of a review. @param {any} review */
export function verdictText(review) {
  if (review.human) return 'Needs your review';
  return review.verdict === 'pass' ? 'Review: pass' : 'Review: fail';
}

/** Can the task still be edited / cancelled / reviewed? @param {any} t */
export const canEdit = (t) => t.state === 'queued';
export const canCancel = (t) => !['merged', 'cancelled'].includes(t.state);
export const hasReviewPanel = (t) => ['review', 'ready', 'failed'].includes(t.state);

/**
 * Branch badge: "cc/fix-login +2 ●1" (ahead, dirty). @param {any} git AgentStatus.git
 * @returns {{text: string, title: string}|null}
 */
export function branchBadge(git) {
  if (!git || !git.branch) return null;
  const parts = [git.branch];
  if (git.ahead) parts.push(`↑${git.ahead}`);
  if (git.dirty) parts.push(`●${git.dirty}`);
  const title = `${git.branch} (from ${git.base}): ${git.ahead} ahead, ${git.behind} behind, ${git.dirty} uncommitted, ${git.files} file${git.files === 1 ? '' : 's'} changed`;
  return { text: parts.join(' '), title };
}

/** The first line of a test run's output tail that matters, last lines kept. @param {string} tail @param {number} [n] */
export function lastLines(tail, n = 8) {
  return String(tail || '').split(/\r?\n/).filter((l, i, a) => l.trim() || i < a.length - 1).slice(-n).join('\n');
}

/**
 * Parse a unified patch into files with typed lines. Lines past `maxLines` (total) are dropped and `truncated` set.
 * @param {string} patch @param {number} [maxLines]
 * @returns {{files: Array<{file: string, added: number, removed: number, lines: Array<{kind: 'hunk'|'add'|'del'|'ctx', text: string}>}>, truncated: boolean}}
 */
export function parsePatch(patch, maxLines = 2000) {
  /** @type {any[]} */
  const files = [];
  let cur = null;
  let total = 0;
  let truncated = false;
  // File headers only come before the first "@@": inside a hunk a removed "-- x" line reads "--- x", an added "++ x" "+++ x".
  let inHunk = false;
  for (const raw of String(patch || '').split(/\r?\n/)) {
    if (raw.startsWith('diff --git ')) {
      const m = /^diff --git a\/(.+?) b\/(.+)$/.exec(raw);
      cur = { file: m ? m[2] : raw.slice(11), added: 0, removed: 0, lines: [] };
      files.push(cur);
      inHunk = false;
      continue;
    }
    if (!cur) continue;
    if (raw.startsWith('@@')) inHunk = true;
    if (!inHunk && /^(index |--- |\+\+\+ |new file|deleted file|similarity|rename |old mode|new mode|Binary)/.test(raw)) {
      if (raw.startsWith('Binary')) cur.lines.push({ kind: 'ctx', text: raw });
      continue;
    }
    /** @type {'hunk'|'add'|'del'|'ctx'} */
    let kind = 'ctx';
    if (raw.startsWith('@@')) kind = 'hunk';
    else if (raw.startsWith('+')) { kind = 'add'; cur.added++; }
    else if (raw.startsWith('-')) { kind = 'del'; cur.removed++; }
    else if (raw === '' ) continue;
    if (total >= maxLines) { truncated = true; continue; }
    total++;
    cur.lines.push({ kind, text: kind === 'hunk' || kind === 'ctx' ? raw : raw.slice(1) });
  }
  return { files, truncated };
}

/** Check the settings form values; returns the patch or an error message. @param {{testCommand: string, maxAgents: string, rows: any[], created: {on: boolean, ask: boolean, max: string}}} f */
export function settingsPatch(f) {
  const max = Number(f.maxAgents);
  if (!Number.isInteger(max) || max < 1 || max > 10) return { error: 'Max agents must be a whole number from 1 to 10.' };
  const most = Number(f.created.max);
  if (!Number.isInteger(most) || most < 1 || most > 10) return { error: 'Agents started by agents: at most 1 to 10 at once.' };
  for (let i = 0; i < f.rows.length; i++) {
    const r = f.rows[i];
    if (!r.model) return { error: `◆${i + 1} needs a model.` };
    for (const x of r.codex ? [r, r.codex] : []) {
      if (!(x.use >= 0.01 && x.use <= 100)) return { error: `◆${i + 1}: usage per try must be from 0.01 to 100.` };
      if (!(x.pass >= 1 && x.pass <= 100)) return { error: `◆${i + 1}: the chance to pass must be from 1 to 100.` };
    }
  }
  return { patch: { testCommand: f.testCommand.trim(), maxAgents: max, createdAgents: { on: f.created.on, ask: f.created.ask, max: most }, difficulty: f.rows.map((r) => ({ model: r.model, effort: r.effort, worktree: !!r.worktree, reviewer: r.reviewer || '', ...(r.codex ? { pick: r.pick, use: r.use, pass: r.pass, codex: r.codex } : {}) })) } };
}

/** A sentence from a core message: capital first letter, ends with a full stop. @param {string} msg */
function sentence(msg) {
  const t = String(msg || '').trim();
  if (!t) return '';
  return (t.charAt(0).toUpperCase() + t.slice(1)).replace(/([^.!?])$/, '$1.');
}

/**
 * Text for a failed merge / retry in the review panel: the core's own (short) message, plus the one thing the user can do.
 * @param {any} e an RPC error ({code, message})
 */
export function mergeErrorText(e) {
  const msg = sentence((e && e.message) || '') || 'The merge failed.';
  if (e && e.code === 'conflict') return `${msg} Use Retry so the agent can resolve it, or merge by hand.`;
  if (e && e.code === 'not_ready') return `Not ready to merge. ${msg}`;
  return msg;
}

/**
 * Did something change that makes an open review panel out of date (its buttons or verdict)? updatedAt, waitingFor and a
 * merge error alone do not.
 * @param {any} was the task as the panel showed it @param {any} now
 */
export function reviewPanelStale(was, now) {
  if (!was || !now) return false;
  return was.state !== now.state || was.attempts !== now.attempts || JSON.stringify(was.review || null) !== JSON.stringify(now.review || null);
}
