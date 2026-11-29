// @ts-check
/**
 * Subagent cards, tiles and board cards (M4, reworked in M6 so a subagent looks and acts like an agent).
 * Owner: track C. Pure helpers: subagent-cards-logic.js.
 *
 *   sidebarSubagents(ctx, agentId)       agent-style cards nested under a session in the sidebar (collapsible per session,
 *                                        remembered per window; finished ones fold into "✓ N done")
 *   renderGridFold(ctx, slot, agentId)   the strip under a grid tile's header: "✓ N done" and "Show finished"
 *   createSubagentTiles(ctx)             full-size grid tiles of running / failed / stopped subagents (read-only transcript)
 *   subagentBoardCard(ctx, agentId, parentName, s)   a board card (the board column comes from subBoardColumn)
 *   paneSubagentBar(ctx, agentId)        a compact bar under a Terminals pane header
 * Every click, Enter or Space opens ctx.openSubagent(agentId, subagentId).
 * Data: ctx.subagents(agentId) → Subagent[] (protocol.js; v4 model, v6 usage + lastText), ctx.onSubagentOutput.
 */
import { h, mount } from '../dom.js';
import { typeInfo, subagentTitle, stateInfo } from './activity-logic.js';
import {
  splitSubagents, subModelLabel, subDoing, subElapsed, cardLabel, summaryLine, subUsage, transcriptRow, mergeLines,
} from './subagent-cards-logic.js';

const COLLAPSE_KEY = 'cc.sidebar.subagentsCollapsed';
const DONE_OPEN_KEY = 'cc.sidebar.subagentsDoneOpen';
const SHOW_FINISHED_KEY = 'cc.subagents.showFinished';
/** Transcript lines a grid tile shows. */
const TILE_LINES = 8;

/** @param {string} key @returns {Record<string, boolean>} */
function loadMap(key) { try { return JSON.parse(localStorage.getItem(key) || '{}') || {}; } catch { return {}; } }
/** @param {string} key @param {string} id @param {boolean} on */
function setFlag(key, id, on) {
  const m = loadMap(key);
  if (on) m[id] = true; else delete m[id];
  try { localStorage.setItem(key, JSON.stringify(m)); } catch { /* storage unavailable */ }
}

/** "Show finished" of a session (grid; remembered per window). @param {string} agentId */
export function isShowFinished(agentId) { return !!loadMap(SHOW_FINISHED_KEY)[agentId]; }
/** @param {string} agentId @param {boolean} on */
export function setShowFinished(agentId, on) { setFlag(SHOW_FINISHED_KEY, agentId, on); }

/** Running cards show their elapsed time ticking; one timer for every card in the window. @type {ReturnType<typeof setInterval>|null} */
let ticker = null;
function ensureTicker() {
  if (ticker || typeof document === 'undefined') return;
  ticker = setInterval(() => {
    const now = Date.now();
    for (const n of document.querySelectorAll('.sub-card-time[data-since]')) {
      const since = Number(/** @type {HTMLElement} */ (n).dataset.since);
      if (since) n.textContent = subElapsed({ state: 'running', startedAt: since }, now);
    }
  }, 1000);
}

/** @param {any} s */
function dotState(s) { return s.state === 'running' ? (s.needsYou ? 'needs_you' : 'working') : s.state === 'done' ? 'idle' : 'stopped'; }

/** The state dot: the same dot an agent has (working / needs you / done = idle / stopped), failed in red. @param {any} s */
function stateDot(s) {
  return h('span', { class: `dot st-${dotState(s)}${s.state === 'failed' ? ' sub-failed' : ''}`, 'aria-hidden': 'true', title: stateInfo(s.state).label });
}

/** The type badge, shaped like a role badge: "🔭 Explore". @param {string} [type] */
export function typeBadge(type) {
  const info = typeInfo(type);
  return h('span', { class: 'role-badge sub-type', title: `${info.emoji} ${info.label} subagent`, dataset: { type: type || '' } },
    h('span', { class: 'role-emoji', 'aria-hidden': 'true' }, info.emoji), h('span', { class: 'role-label' }, info.label));
}

/** The small context bar with its tokens: "12k tok ▰▰▱▱ ~6%". @param {any} s @returns {HTMLElement|null} */
export function usageBits(s) {
  const u = subUsage(s);
  if (!u) return null;
  return h('span', { class: 'sub-usage', title: u.title, dataset: { pct: String(u.pct) } },
    h('span', { class: 'sub-tokens' }, `${u.tokens} tok`),
    h('span', { class: `gauge-bar lvl-${u.level}`, 'aria-hidden': 'true' }, h('span', { class: 'gauge-fill', style: { width: `${u.pct}%` } })),
    h('span', { class: 'sub-ctx-pct' }, u.text));
}

/** The elapsed time; running ones tick. @param {any} s */
function timeEl(s) {
  const time = subElapsed(s);
  ensureTicker();
  return time ? h('span', { class: 'sub-card-time', dataset: s.state === 'running' && s.startedAt ? { since: String(s.startedAt) } : {} }, time) : null;
}

/**
 * One card. `full` (sidebar): an agent-style card (dot, title, time / type badge, model, tokens, context bar /
 * tool or "needs you" / latest reply). Compact (pane bar): the M4 two-line card. A real button either way.
 * @param {import('../context.js').ViewContext} ctx @param {string} agentId @param {any} s @param {boolean} [full]
 */
function card(ctx, agentId, s, full = false) {
  const info = typeInfo(s.type);
  const st = stateInfo(s.state);
  const model = subModelLabel(s);
  const doing = subDoing(s);
  const attrs = {
    class: `sub-card st-${s.state}${s.needsYou ? ' needs' : ''}${full ? ' full' : ''}`, type: 'button', dataset: { sub: s.id, state: s.state },
    'aria-label': cardLabel(s), title: `${info.label}: ${subagentTitle(s)}${s.summary ? `\n${s.summary}` : ''}`,
    onclick: (/** @type {Event} */ ev) => { ev.stopPropagation(); ctx.openSubagent(agentId, s.id); },
  };
  if (!full) {
    return h('button', attrs,
      h('span', { class: 'sub-card-top' },
        h('span', { class: `sub-card-state st-${s.state}`, 'aria-hidden': 'true', title: st.label }, s.state === 'running' ? h('span', { class: 'act-spin' }) : st.glyph),
        h('span', { class: 'sub-card-emoji', 'aria-hidden': 'true' }, info.emoji),
        h('span', { class: 'sub-card-title' }, subagentTitle(s))),
      h('span', { class: 'sub-card-meta' },
        model ? h('span', { class: 'sub-card-model' }, model) : null,
        doing ? h('span', { class: `sub-card-tool${s.needsYou ? ' is-needs' : ''}` }, s.needsYou ? '◆ needs you' : doing) : null,
        timeEl(s)));
  }
  return h('button', attrs,
    h('span', { class: 'sub-card-top' }, stateDot(s), h('span', { class: 'sub-card-title' }, subagentTitle(s)), timeEl(s)),
    h('span', { class: 'sub-card-meta' }, typeBadge(s.type), model ? h('span', { class: 'sub-card-model' }, model) : null, usageBits(s)),
    doing ? h('span', { class: `sub-card-tool${s.needsYou ? ' is-needs' : ''}` }, s.needsYou ? '◆ needs you' : `⚙ ${doing}`) : null,
    s.lastText && !s.needsYou ? h('span', { class: 'sub-card-text', title: s.lastText }, s.lastText) : null);
}

/** @param {import('../context.js').ViewContext} ctx @param {string} agentId @returns {HTMLElement|null} */
export function sidebarSubagents(ctx, agentId) {
  const subs = ctx.subagents(agentId);
  if (!subs.length) return null;
  const { active, failed, done } = splitSubagents(subs);
  const collapsed = !!loadMap(COLLAPSE_KEY)[agentId];
  const doneOpen = !!loadMap(DONE_OPEN_KEY)[agentId];
  const needs = active.some((s) => s.needsYou);
  const head = h('button', {
    type: 'button', class: `sub-group-head${needs ? ' needs' : ''}`, 'aria-expanded': String(!collapsed), dataset: { agent: agentId },
    title: collapsed ? 'Show the subagents' : 'Hide the subagents',
    onclick: (/** @type {Event} */ ev) => { ev.stopPropagation(); setFlag(COLLAPSE_KEY, agentId, !collapsed); ctx.render(); },
  },
  h('span', { class: 'sub-chev', 'aria-hidden': 'true' }, collapsed ? '▸' : '▾'),
  h('span', { class: 'sub-group-title' }, `Subagents (${subs.length})`),
  h('span', { class: 'sub-group-sum' }, summaryLine(subs)));
  /** @param {any} s */
  const li = (s) => h('li', null, card(ctx, agentId, s, true));
  const doneToggle = done.length ? h('li', null, h('button', {
    type: 'button', class: 'sub-done-toggle', 'aria-expanded': String(doneOpen), dataset: { done: agentId },
    onclick: (/** @type {Event} */ ev) => { ev.stopPropagation(); setFlag(DONE_OPEN_KEY, agentId, !doneOpen); ctx.render(); },
  }, `${doneOpen ? '▾' : '▸'} ✓ ${done.length} done`)) : null;
  return h('div', { class: `sub-group${collapsed ? ' collapsed' : ''}`, dataset: { agent: agentId } },
    head,
    collapsed ? null : h('ul', { class: 'sub-list' }, active.map(li), failed.map(li), doneToggle, doneOpen ? done.map(li) : null));
}

/**
 * A compact bar under a Terminals pane header: running and failed cards, then a "✓ N done" pill (opens the log).
 * @param {import('../context.js').ViewContext} ctx @param {string} agentId @returns {HTMLElement|null}
 */
export function paneSubagentBar(ctx, agentId) {
  const subs = ctx.subagents(agentId);
  if (!subs.length) return null;
  const { active, failed, done } = splitSubagents(subs);
  return h('div', { class: 'sub-row in-pane', role: 'group', 'aria-label': `Subagents: ${summaryLine(subs)}` },
    ...active.map((s) => card(ctx, agentId, s)),
    ...failed.map((s) => card(ctx, agentId, s)),
    done.length ? h('button', {
      class: 'sub-pill done', type: 'button', title: `${done.length} finished: open the activity log`, 'aria-label': `${done.length} subagents done: open the activity log`,
      onclick: (/** @type {Event} */ ev) => { ev.stopPropagation(); ctx.openActivity(agentId); },
    }, `✓ ${done.length} done`) : null);
}

/**
 * Fill the strip under a grid tile's header: "✓ N done" (opens the activity log, where they are listed) and a
 * "Show finished" toggle (brings the done ones back as tiles). Hidden when nothing is done. Rebuilt only on change.
 * @param {import('../context.js').ViewContext} ctx @param {HTMLElement} slot @param {string} agentId
 */
export function renderGridFold(ctx, slot, agentId) {
  const done = splitSubagents(ctx.subagents(agentId)).done.length;
  const on = isShowFinished(agentId);
  const key = `${done}|${on ? 1 : 0}`;
  if (slot.dataset.key === key) return;
  slot.dataset.key = key;
  slot.hidden = !done;
  mount(slot, done ? [
    h('button', {
      class: 'sub-pill done', type: 'button', title: `${done} finished: open the activity log`, 'aria-label': `${done} subagents done: open the activity log`,
      onclick: (/** @type {Event} */ ev) => { ev.stopPropagation(); ctx.openActivity(agentId); },
    }, `✓ ${done} done`),
    h('button', {
      class: 'sub-pill sub-show-finished', type: 'button', 'aria-pressed': String(on), dataset: { agent: agentId },
      title: on ? 'Fold the finished subagents away again' : 'Show the finished subagents as tiles',
      onclick: (/** @type {Event} */ ev) => { ev.stopPropagation(); setShowFinished(agentId, !on); ctx.render(); },
    }, on ? 'Hide finished' : 'Show finished'),
  ] : null);
}

/**
 * A board card for one subagent: like an agent's card, marked with its parent. Read-only; a click opens it.
 * @param {import('../context.js').ViewContext} ctx @param {string} agentId @param {string} parentName @param {any} s
 */
export function subagentBoardCard(ctx, agentId, parentName, s) {
  const model = subModelLabel(s);
  const doing = subDoing(s);
  return h('button', {
    class: `board-card sub-board-card st-${s.state}${s.needsYou ? ' needs' : ''}`, type: 'button', dataset: { sub: s.id, subAgent: agentId, state: s.state },
    'aria-label': `${cardLabel(s)}, subagent of ${parentName}`, title: `${subagentTitle(s)} · subagent of ${parentName}`,
    onclick: () => ctx.openSubagent(agentId, s.id),
  },
  h('span', { class: 'bc-top' }, stateDot(s), h('span', { class: 'bc-name' }, subagentTitle(s)), timeEl(s)),
  h('span', { class: 'bc-meta' }, typeBadge(s.type), model ? h('span', { class: 'sub-card-model' }, model) : null),
  h('span', { class: 'bc-space sub-of' }, `↳ subagent of ${parentName}`),
  doing ? h('span', { class: `bc-activity${s.needsYou ? ' is-needs' : ''}` }, s.needsYou ? '◆ needs you' : `⚙ ${doing}`) : (s.lastText ? h('span', { class: 'bc-activity', title: s.lastText }, s.lastText) : null),
  h('span', { class: 'bc-foot' }, usageBits(s)));
}

/**
 * @typedef {Object} SubTile
 * @property {HTMLElement} root @property {HTMLElement} dot @property {HTMLElement} title @property {HTMLElement} model
 * @property {HTMLElement} state @property {HTMLElement} of @property {HTMLElement} body @property {HTMLElement} tool
 * @property {HTMLElement} time @property {HTMLElement} usage @property {HTMLElement} badgeSlot
 * @property {string} badgeKey @property {string} linesKey
 */

/**
 * Grid tiles for subagents: read-only, no terminal. The grid decides which exist and in which order (right after
 * the parent); this keeps their DOM and their transcript (last lines, fetched once, then fed by subagent.output).
 * @param {import('../context.js').ViewContext} ctx
 */
export function createSubagentTiles(ctx) {
  /** @type {Map<string, SubTile>} */
  const tiles = new Map();
  /** @type {Map<string, any[]>} */
  const lines = new Map();
  /** @type {Set<string>} */
  const asked = new Set();
  const k = (/** @type {string} */ a, /** @type {string} */ s) => `${a}/${s}`;

  /** @param {SubTile} t @param {string} key */
  function drawLines(t, key) {
    const rows = (lines.get(key) || []).slice(-TILE_LINES);
    const lk = rows.map((l) => l.seq).join(',');
    if (lk === t.linesKey) return;
    t.linesKey = lk;
    mount(t.body, rows.length
      ? rows.map((l) => { const r = transcriptRow(l); return h('li', { class: `sub-line k-${r.kind}`, title: r.text }, h('span', { class: 'sub-line-icon', 'aria-hidden': 'true' }, r.icon), h('span', { class: 'sub-line-text' }, r.text)); })
      : h('li', { class: 'sub-line empty' }, 'No conversation read yet'));
  }

  /** @param {string} agentId @param {string} subId */
  async function load(agentId, subId) {
    const key = k(agentId, subId);
    if (asked.has(key)) return;
    asked.add(key);
    try {
      const r = await ctx.client.call('subagents.transcript', { agentId, subagentId: subId, limit: TILE_LINES });
      lines.set(key, mergeLines(lines.get(key) || [], r && r.lines, 40));
      const t = tiles.get(key);
      if (t) drawLines(t, key);
    } catch { /* the tile keeps "No conversation read yet"; the next subagent.output fills it */ }
  }

  ctx.onSubagentOutput((agentId, subId, fresh) => {
    const key = k(agentId, subId);
    const t = tiles.get(key);
    if (!t) return;
    lines.set(key, mergeLines(lines.get(key) || [], fresh, 40));
    drawLines(t, key);
  });

  /** @param {string} agentId @param {any} s */
  function make(agentId, s) {
    const dot = h('span', { class: 'dot' });
    const badgeSlot = h('span', { class: 'tile-badge' });
    const title = h('span', { class: 'tile-name' });
    const model = h('span', { class: 'sub-card-model sub-tile-model' });
    const state = h('span', { class: 'tile-state sub-tile-state' });
    const head = h('div', { class: 'tile-head' }, dot, badgeSlot, title, model, h('span', { class: 'grow' }), state);
    const of = h('div', { class: 'sub-tile-of' });
    const body = h('ul', { class: 'sub-tile-body', 'aria-label': 'Latest conversation (read only)' });
    const tool = h('span', { class: 'sub-tile-tool' });
    const time = h('span', { class: 'sub-card-time' });
    const usage = h('span', { class: 'sub-tile-usage' });
    const foot = h('div', { class: 'tile-foot sub-tile-foot' }, tool, h('span', { class: 'grow' }), usage, time);
    const root = h('article', { class: 'tile sub-tile', tabindex: '0', role: 'button', dataset: { sub: s.id, subAgent: agentId } }, head, of, body, foot);
    const open = () => ctx.openSubagent(agentId, s.id);
    root.addEventListener('click', open);
    root.addEventListener('keydown', (ev) => {
      if (ev.target === root && (ev.key === 'Enter' || ev.key === ' ')) { ev.preventDefault(); open(); }
    });
    return { root, dot, title, model, state, of, body, tool, time, usage, badgeSlot, badgeKey: '', linesKey: '\0' };
  }

  /** @param {SubTile} t @param {string} parentName @param {any} s */
  function fill(t, parentName, s) {
    t.root.className = `tile sub-tile st-${s.state}${s.needsYou ? ' needs' : ''}`;
    t.root.setAttribute('aria-label', `${cardLabel(s)}, subagent of ${parentName}`);
    t.dot.className = `dot st-${dotState(s)}${s.state === 'failed' ? ' sub-failed' : ''}`;
    const bkey = s.type || '';
    if (bkey !== t.badgeKey) { t.badgeKey = bkey; mount(t.badgeSlot, typeBadge(s.type)); }
    t.title.textContent = subagentTitle(s);
    t.title.title = `${subagentTitle(s)}${s.summary ? `\n${s.summary}` : ''}`;
    const model = subModelLabel(s);
    t.model.textContent = model;
    t.model.hidden = !model;
    t.state.textContent = s.needsYou ? '◆ needs you' : stateInfo(s.state).label;
    t.state.className = `tile-state sub-tile-state${s.needsYou ? ' is-needs' : ''}`;
    t.of.textContent = `↳ subagent of ${parentName}`;
    t.of.title = t.of.textContent;
    const doing = subDoing(s);
    t.tool.textContent = s.needsYou ? '' : doing;
    t.tool.title = doing;
    t.time.textContent = subElapsed(s);
    if (s.state === 'running' && s.startedAt) t.time.dataset.since = String(s.startedAt); else delete t.time.dataset.since;
    mount(t.usage, usageBits(s));
    ensureTicker();
  }

  return {
    /**
     * Make, update and drop tiles. @param {Array<{agentId: string, parentName: string, sub: any}>} items
     * @returns {Map<string, HTMLElement>} "<agentId>/<subagentId>" → tile element (the caller places them)
     */
    sync(items) {
      const keep = new Set(items.map((i) => k(i.agentId, i.sub.id)));
      for (const [key, t] of tiles) {
        if (keep.has(key)) continue;
        t.root.remove();
        tiles.delete(key);
        lines.delete(key);
        asked.delete(key);
      }
      /** @type {Map<string, HTMLElement>} */
      const out = new Map();
      for (const i of items) {
        const key = k(i.agentId, i.sub.id);
        let t = tiles.get(key);
        if (!t) { t = make(i.agentId, i.sub); tiles.set(key, t); load(i.agentId, i.sub.id); }
        fill(t, i.parentName, i.sub);
        drawLines(t, key);
        out.set(key, t.root);
      }
      return out;
    },
  };
}
