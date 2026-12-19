// @ts-check
'use strict';
/**
 * Claude or Codex for a job of difficulty ◆1..◆5? Pure functions, no core, no I/O.
 *
 *   levelRow(space, d)  the level's two choices: Claude's (the difficulty table) and Codex's, and how to pick
 *   usedOf(limits)      how much of a plan is used: the tighter of its 5-hour and weekly limits
 *   choose({...})       the tool for a job now, or why it has to wait
 *
 * score = (usage per try ÷ chance it passes) × 100 ÷ % of the plan left. The lower score wins.
 *
 * A row of Space.settings.difficulty has these fields besides the contract's: pick 'auto' | 'claude' | 'codex';
 * use and pass, Claude's estimates; codex { model, effort, use, pass }. use = % of the 5-hour limit one try takes,
 * pass = % of tries that pass the first time. The numbers below are guesses until results.jsonl (tasks.js) can correct them.
 */
const { DEFAULT_DIFFICULTY } = require('../../../shared/protocol');
const { difficultyRow, PAUSE_PCT } = require('./router');

const LEVELS = Object.freeze([
  { pick: 'auto', use: 0.3, pass: 95, codex: { model: 'gpt-6-luna', effort: 'low', use: 0.3, pass: 95 } },
  { pick: 'auto', use: 0.6, pass: 85, codex: { model: 'gpt-6-luna', effort: 'medium', use: 0.6, pass: 85 } },
  { pick: 'auto', use: 3, pass: 85, codex: { model: 'gpt-6.2-sol', effort: 'medium', use: 2, pass: 80 } },
  { pick: 'auto', use: 6, pass: 80, codex: { model: 'gpt-6.3-astra', effort: 'medium', use: 5, pass: 75 } },
  { pick: 'claude', use: 10, pass: 75, codex: { model: 'gpt-6.3-astra', effort: 'high', use: 9, pass: 65 } },
]);
const PICKS = Object.freeze(['auto', 'claude', 'codex']);
const NAME = Object.freeze({ claude: 'Claude', codex: 'Codex' });
const PLAN = Object.freeze({ claude: 'Claude', codex: 'ChatGPT' });

/** @typedef {'claude'|'codex'} Tool */
/** @typedef {{model: string, effort: string, use: number, pass: number}} Side */
/** @typedef {{claude: {ok: boolean, why: string}, codex: {ok: boolean, why: string}}} ToolState  why '' = nothing worth saying */

/** @param {any} v @param {number} min @param {number} max @param {number} or */
const within = (v, min, max, or) => (typeof v === 'number' && v >= min && v <= max ? v : or);

/** A table saved before Codex was in it: the user's own rows stay Claude's, but an unchanged one is no choice. @param {any[]} rows */
function unchanged(rows) {
  return rows.every((r, i) => r && r.pick === undefined && /** @type {const} */ (['model', 'effort', 'worktree', 'reviewer']).every((k) => r[k] === DEFAULT_DIFFICULTY[i][k]));
}

/**
 * @param {any} space @param {number} difficulty
 * @returns {{pick: string, worktree: boolean, reviewer: string, claude: Side, codex: Side}}
 */
function levelRow(space, difficulty) {
  const i = Math.min(5, Math.max(1, Math.round(Number(difficulty) || 3))) - 1;
  const d = LEVELS[i];
  const saved = space && space.settings && space.settings.difficulty;
  const rows = Array.isArray(saved) && saved.length === 5 ? saved : null;
  const own = (rows && rows[i]) || {};
  const cx = own.codex || {};
  const base = difficultyRow(space, i + 1);
  return {
    pick: PICKS.includes(own.pick) ? own.pick : !rows || unchanged(rows) ? d.pick : 'claude',
    worktree: base.worktree,
    reviewer: base.reviewer,
    claude: { model: base.model, effort: base.effort, use: within(own.use, 0.01, 100, d.use), pass: within(own.pass, 1, 100, d.pass) },
    codex: {
      model: typeof cx.model === 'string' && cx.model ? cx.model : d.codex.model,
      effort: typeof cx.effort === 'string' && cx.effort ? cx.effort : d.codex.effort,
      use: within(cx.use, 0.01, 100, d.codex.use), pass: within(cx.pass, 1, 100, d.codex.pass),
    },
  };
}

/**
 * The tighter limit of a plan. A limit that has reset since it was read counts as unused, and so does an unknown one.
 * @param {any} limits {fiveHour, sevenDay} @param {number} now @param {boolean} [weekly] false: look at the 5-hour limit only
 * @returns {{pct: number, label: string}}
 */
function usedOf(limits, now, weekly = true) {
  let out = { pct: 0, label: '5h' };
  for (const [key, label] of weekly ? [['fiveHour', '5h'], ['sevenDay', 'week']] : [['fiveHour', '5h']]) {
    const w = limits && limits[key];
    if (!w || typeof w.usedPct !== 'number' || (w.resetsAt && w.resetsAt <= now)) continue;
    if (w.usedPct > out.pct) out = { pct: Math.min(100, w.usedPct), label };
  }
  return out;
}

/** @param {Side} side @param {number} usedPct */
function score(side, usedPct) {
  return (side.use / (side.pass / 100)) * (100 / Math.max(1, 100 - usedPct));
}

/**
 * Is this plan at its limit? The weekly limit counts only when the other tool could do the work instead: with one
 * tool, stopping at 90% of a week could mean days without work.
 * @param {Tool} tool @param {any} usage @param {number} now @param {boolean} other
 */
function atLimit(tool, usage, now, other) {
  const u = usedOf(tool === 'codex' ? usage && usage.codexLimits : usage && usage.limits, now, other);
  return u.pct >= PAUSE_PCT ? u : null;
}

/**
 * @param {{row: ReturnType<typeof levelRow>, tools: ToolState, usage: any, now?: number}} p
 * @returns {{tool: Tool, model: string, effort: string, why: string} | {wait: string}}
 */
function choose({ row, tools, usage, now = Date.now() }) {
  const auto = row.pick !== 'claude' && row.pick !== 'codex';
  const asked = /** @type {Tool[]} */ (auto ? ['claude', 'codex'] : [row.pick]);
  const able = asked.filter((t) => tools[t].ok);
  if (!able.length) return { wait: asked.map((t) => `${NAME[t]} (${tools[t].why || 'not marked in Tools'})`).join(' or ') };
  const both = able.length === 2;
  const full = able.map((t) => ({ t, at: atLimit(t, usage, now, both) })).filter((x) => x.at);
  const text = (/** @type {any} */ x) => `${x.at.label} ${Math.round(x.at.pct)}%`;
  const free = able.filter((t) => !full.some((x) => x.t === t));
  if (!free.length) {
    if (both) return { wait: `the usage limits (${full.map((x) => `${PLAN[x.t]} ${text(x)}`).join(', ')})` };
    return { wait: `the ${able[0] === 'codex' ? 'ChatGPT ' : ''}usage limit (${text(full[0])})` };
  }
  const done = (/** @type {Tool} */ t, /** @type {string} */ why) => ({ tool: t, model: row[t].model, effort: row[t].effort, why });
  if (free.length === 1) {
    const t = free[0];
    if (full.length) return done(t, `${NAME[t]}: the ${PLAN[full[0].t]} limit is at ${Math.round(/** @type {any} */ (full[0].at).pct)}%`);
    const out = auto ? tools[t === 'claude' ? 'codex' : 'claude'].why : '';
    return done(t, out ? `${NAME[t]}: ${NAME[t === 'claude' ? 'codex' : 'claude']} is ${out}` : '');
  }
  const pct = { claude: usedOf(usage && usage.limits, now).pct, codex: usedOf(usage && usage.codexLimits, now).pct };
  const s = { claude: score(row.claude, pct.claude), codex: score(row.codex, pct.codex) };
  // Equal scores: Codex builds, Claude plans and checks.
  const win = /** @type {Tool} */ (s.claude < s.codex ? 'claude' : 'codex');
  const lose = /** @type {Tool} */ (win === 'claude' ? 'codex' : 'claude');
  return done(win, `${NAME[win]}: score ${short(s[win])}, ${NAME[lose]} ${short(s[lose])}`);
}

/** Two digits for small scores, so that 0.32 and 0.35 do not read the same. @param {number} n */
const short = (n) => (n < 1 ? n.toFixed(2) : n.toFixed(1));

module.exports = { LEVELS, PICKS, levelRow, usedOf, score, atLimit, choose };
