// @ts-check
/**
 * Pure helpers of the usage UI (meter, context gauge, Usage view). No DOM. Owner: track B (M4).
 */
import { formatTokens, contextPercent } from '../logic.js';

/** Percentage at which the meter turns amber / red. */
export const WARN_PCT = 75;
export const DANGER_PCT = 90;

/** @param {number} pct @returns {'low'|'mid'|'high'} */
export function limitLevel(pct) {
  if (pct >= DANGER_PCT) return 'high';
  if (pct >= WARN_PCT) return 'mid';
  return 'low';
}

/**
 * Colour level of one meter gauge by its own percentage: green < 33, yellow 33-66, orange 66-90, red >= 90.
 * @param {number} pct @returns {'green'|'yellow'|'orange'|'red'}
 */
export function meterLevel(pct) {
  if (pct >= DANGER_PCT) return 'red';
  if (pct >= 66) return 'orange';
  if (pct >= 33) return 'yellow';
  return 'green';
}

/** Local "HH:MM". @param {number} ms */
export function clock(ms) {
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

/** "$1.84", "<$0.01" for tiny non-zero amounts. @param {number|undefined} n */
export function formatCost(n) {
  if (!n || !(n > 0)) return '$0.00';
  if (n < 0.01) return '<$0.01';
  return `$${n.toFixed(2)}`;
}

/**
 * Context gauge text: "98k / 1M (10%)". A transcript-source value is an estimate: "~98k / 1M (~10%)".
 * Without a known window: "98k (10%)". The percentage is the one the bar uses (contextPct).
 * @param {any} usage AgentUsage
 * @returns {{pct:number, text:string, title:string, estimate:boolean}}
 */
export function contextInfo(usage) {
  const pct = contextPercent(usage);
  const estimate = !!usage && usage.source === 'transcript';
  const tilde = estimate ? '~' : '';
  const win = usage && usage.contextWindow > 0 ? usage.contextWindow : 0;
  const used = formatTokens(usage && usage.context);
  const text = win ? `${tilde}${used} / ${formatTokens(win)} (${tilde}${pct}%)` : `${tilde}${used} (${tilde}${pct}%)`;
  const title = `Context window ${pct}% full${win ? `: ${formatTokens(usage.context)} of ${formatTokens(win)} tokens` : ''}${estimate ? ' (estimate from the transcript)' : ''}`;
  return { pct, text, title, estimate };
}

/**
 * One limit window as the meter shows it. A window whose reset time has passed is not shown with its old %.
 * @param {{usedPct:number, resetsAt:number}|undefined} win
 * @param {number} now
 * @returns {{pct:number, level:'low'|'mid'|'high', reset:boolean, resetsAt:number}|null}
 */
export function windowView(win, now) {
  if (!win || typeof win.usedPct !== 'number' || !Number.isFinite(win.usedPct)) return null;
  const reset = typeof win.resetsAt === 'number' && win.resetsAt > 0 && win.resetsAt <= now;
  const pct = Math.max(0, Math.min(100, Math.round(win.usedPct)));
  return { pct, level: reset ? 'low' : limitLevel(pct), reset, resetsAt: win.resetsAt };
}

/**
 * One gauge of the top-bar meter. A window that has reset shows an empty green bar and "reset".
 * @param {'five'|'week'} key @param {string} label @param {NonNullable<ReturnType<typeof windowView>>} w @param {boolean} withReset
 */
function gaugeOf(key, label, w, withReset) {
  const pct = w.reset ? 0 : w.pct;
  const resetText = withReset && !w.reset && w.resetsAt ? clock(w.resetsAt) : '';
  return { key, label, pct, level: meterLevel(pct), reset: w.reset, resetText, text: w.reset ? 'reset' : `${w.pct}%` };
}

/**
 * Milliseconds until the meter's next window passes its reset time (so it can redraw as "reset" on its own);
 * null when no window has a reset time ahead of `now`. Capped at 24 h (timers don't take more).
 * @param {any} usage Usage @param {number} now
 * @returns {number|null}
 */
export function nextResetDelay(usage, now) {
  const all = [usage && usage.limits, usage && usage.codexLimits].filter((l) => l && l.updatedAt);
  let best = Infinity;
  for (const win of all.flatMap((l) => [l.fiveHour, l.sevenDay])) {
    if (!win || typeof win.usedPct !== 'number' || typeof win.resetsAt !== 'number' || !(win.resetsAt > now)) continue;
    best = Math.min(best, win.resetsAt - now);
  }
  return Number.isFinite(best) ? Math.min(best + 250, 24 * 3600e3) : null;
}

/**
 * The top-bar meter. null when no limits are known.
 * @param {any} usage Usage
 * @param {number} now
 * @param {(agentId:string)=>string|undefined} [nameOf]
 * @param {string} [plan] whose limits these are
 * @returns {{text:string, short:string, shortFive:string, shortWeek:string, level:'low'|'mid'|'high', title:string, five:ReturnType<typeof windowView>, week:ReturnType<typeof windowView>, gauges:Array<{key:'five'|'week', label:string, pct:number, level:'green'|'yellow'|'orange'|'red', reset:boolean, resetText:string, text:string}>}|null}
 */
export function meterModel(usage, now, nameOf, plan = 'Claude') {
  const lim = usage && usage.limits;
  if (!lim || !lim.updatedAt) return null;
  const five = windowView(lim.fiveHour, now);
  const week = windowView(lim.sevenDay, now);
  if (!five && !week) return null;
  const parts = [];
  if (five) parts.push(five.reset ? '5h reset' : `5h ${five.pct}% · resets ${clock(five.resetsAt)}`);
  if (week) parts.push(week.reset ? 'week reset' : `week ${week.pct}%`);
  const text = parts.join(' / ');
  const levels = ['low', 'mid', 'high'];
  const level = /** @type {'low'|'mid'|'high'} */ (levels[Math.max(levels.indexOf(five ? five.level : 'low'), levels.indexOf(week ? week.level : 'low'))]);
  const who = lim.fromAgentId && nameOf ? nameOf(lim.fromAgentId) : '';
  const title = `${plan} usage limits, as of ${clock(lim.updatedAt)}${who ? ` (reported by ${who})` : ''}`;
  const shortFive = five ? (five.reset ? '5h reset' : `5h ${five.pct}%`) : '';
  const shortWeek = week ? (week.reset ? 'wk reset' : `wk ${week.pct}%`) : '';
  const short = [shortFive, shortWeek].filter(Boolean).join(' / ');
  /** @type {Array<{key:'five'|'week', label:string, pct:number, level:ReturnType<typeof meterLevel>, reset:boolean, resetText:string, text:string}>} */
  const gauges = [];
  if (five) gauges.push(gaugeOf('five', '5h', five, true));
  if (week) gauges.push(gaugeOf('week', 'Week', week, false));
  return { text, short, shortFive, shortWeek, level, title, five, week, gauges };
}

/**
 * Warning for the New agent dialog, or null.
 * @param {any} usage Usage
 * @param {number} now
 * @param {string} [provider] the tool the agent will run; one without a plan never warns
 * @returns {string|null}
 */
export function limitWarningText(usage, now, provider = 'claude') {
  const lim = usage && (provider === 'claude' ? usage.limits : provider === 'codex' ? usage.codexLimits : null);
  const five = lim && lim.updatedAt ? windowView(lim.fiveHour, now) : null;
  if (!five || five.reset || five.pct < DANGER_PCT) return null;
  return `${provider === 'codex' ? 'Codex' : 'Claude'}'s 5-hour limit is ${five.pct}% used${five.resetsAt ? ` (resets ${clock(five.resetsAt)})` : ''}. A new agent may be rate limited.`;
}

/**
 * Rows of a totals map, biggest cost first. byDay sorts newest first instead.
 * @param {Record<string, any>|undefined} map
 * @param {{byKey?:boolean, label?:(key:string, t:any)=>string}} [opts]
 * @returns {Array<{key:string, label:string, costUsd:number, inputTokens:number, outputTokens:number}>}
 */
export function totalsRows(map, opts = {}) {
  const rows = Object.entries(map || {}).map(([key, t]) => ({
    key,
    label: opts.label ? opts.label(key, t || {}) : key,
    costUsd: (t && t.costUsd) || 0,
    inputTokens: (t && t.inputTokens) || 0,
    outputTokens: (t && t.outputTokens) || 0,
  }));
  rows.sort(opts.byKey ? (a, b) => (a.key < b.key ? 1 : -1) : (a, b) => b.costUsd - a.costUsd || (a.label < b.label ? -1 : 1));
  return rows;
}

/** @param {Array<{costUsd:number}>} rows */
export function maxCost(rows) {
  return rows.reduce((m, r) => Math.max(m, r.costUsd), 0);
}

/** "2026-11-28" -> "Sat 28 Nov". Falls back to the key. @param {string} key */
export function dayLabel(key) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(key);
  if (!m) return key;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return `${['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][d.getDay()]} ${d.getDate()} ${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][d.getMonth()]}`;
}
