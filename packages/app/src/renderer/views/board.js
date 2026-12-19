// @ts-check
/**
 * Board view. Owner: the Layouts track (M2). Agents as cards in columns: Needs you, Working (incl.
 * starting), Done, Stopped (incl. exited). Filter: all spaces / the current space.
 */
import { h, mount } from '../dom.js';
import { boardColumns, BOARD_COLUMNS, describeActivity, cardTime, } from '../logic.js';
import { gaugeData } from '../components/usage.js';
import { gitBadge, pickedWhy, startedBy, taskTag } from '../components/task-badges.js';
import { hasContext, providerBadge } from '../providers.js';
import { roleBadge } from '../roles.js';
import { approvalButtons } from '../components/approval.js';
import { attachAgentMenu } from '../components/agent-menu.js';
import { externalOfSpace, externalBoardColumn, externalBoardCard } from '../components/external.js';
import { subagentBoardCard } from '../components/subagent-cards.js';
import { visibleSubagents, subBoardColumn } from '../components/subagent-cards-logic.js';

const FILTER_KEY = 'cc.board.filter';
const FINISHED_KEY = 'cc.board.showFinishedSubagents';
/** @returns {boolean} */
function loadFinished() { try { return localStorage.getItem(FINISHED_KEY) === '1'; } catch { return false; } }

/** @returns {'all'|'space'} */
function loadFilter() { try { return localStorage.getItem(FILTER_KEY) === 'space' ? 'space' : 'all'; } catch { return 'all'; } }

/** Does the Board show every space? (the sidebar asks, to know which requests it already shows) */
export const boardShowsAll = () => loadFilter() === 'all';

/** @param {import('../context.js').ViewContext} ctx @returns {import('../context.js').View} */
export function createBoardView(ctx) {
  let filter = loadFilter();
  let showFinished = loadFinished();
  const bar = h('div', { class: 'board-bar' });
  const cols = h('div', { class: 'board-cols' });
  const el = h('section', { class: 'view view-board', dataset: { view: 'board' } }, bar, cols);

  /** @param {'all'|'space'} f */
  function setFilter(f) {
    filter = f;
    try { localStorage.setItem(FILTER_KEY, f); } catch { /* storage unavailable */ }
    ctx.render(); // the sidebar follows which requests are shown here
  }

  /** @param {boolean} on */
  function setShowFinished(on) {
    showFinished = on;
    try { localStorage.setItem(FINISHED_KEY, on ? '1' : '0'); } catch { /* storage unavailable */ }
    update();
  }

  /** @param {{agent:any, status:any, running:boolean}} e */
  function card(e) {
    const st = e.status ? e.status.state : 'stopped';
    const id = e.agent.id;
    const g = gaugeData(e.status && e.status.usage);
    const node = h('div', {
      class: `board-card st-${st}`, role: 'button', tabindex: '0', dataset: { agent: id, state: st },
      onclick: (/** @type {MouseEvent} */ ev) => { if (!(/** @type {HTMLElement} */ (ev.target)).closest('button')) ctx.openAgent(id); },
      onkeydown: (/** @type {KeyboardEvent} */ ev) => { if ((ev.key === 'Enter' || ev.key === ' ') && ev.target === ev.currentTarget) { ev.preventDefault(); ctx.openAgent(id); } },
    },
    h('div', { class: 'bc-top' }, h('span', { class: `dot st-${st}` }), h('span', { class: 'bc-name', title: e.agent.name }, e.agent.name), h('span', { class: 'bc-time' }, cardTime(e.status))),
    h('div', { class: 'bc-meta' }, providerBadge(e.agent), roleBadge(e.agent), h('span', { class: 'bc-space' }, ctx.spaceName(e.agent.spaceId))),
    pickedWhy(e.agent.picked),
    startedBy(ctx, e.agent) || gitBadge(e.status) || taskTag(ctx, e.status) ? h('div', { class: 'bc-task' }, startedBy(ctx, e.agent), gitBadge(e.status), taskTag(ctx, e.status)) : null,
    h('div', { class: 'bc-activity', title: describeActivity(e.status) }, describeActivity(e.status)),
    !hasContext(e.agent, e.status && e.status.usage) ? null : h('div', { class: 'bc-foot' },
      h('span', { class: 'bc-ctx', title: g.title }, h('span', { class: `gauge-bar lvl-${g.level}` }, h('span', { class: 'gauge-fill', style: { width: `${g.pct}%` } })), h('span', { class: 'gauge-pct' }, g.text))),
    approvalButtons(ctx, e, { compact: true }));
    attachAgentMenu(node, ctx, id);
    return node;
  }

  function update() {
    const S = ctx.state();
    const space = S.spaces.find((/** @type {any} */ s) => s.id === S.currentSpace);
    const entries = [...S.entries.values()].filter((e) => filter === 'all' || e.agent.spaceId === S.currentSpace);
    const by = boardColumns(entries);
    // M3 Outside UI: outside sessions as view-only cards in their state's column
    const outside = externalOfSpace(S.external, S.spaces, filter === 'all' ? null : S.currentSpace);
    /** @type {Record<string, any[]>} */
    const outBy = { needs: [], working: [], done: [], stopped: [] };
    for (const x of outside) outBy[externalBoardColumn(x.state)].push(x);
    // M6: running / failed / stopped subagents are cards in their state's column, marked with the parent; done ones
    // stay folded (the grid and the sidebar list them) unless "Show finished" is on.
    /** @type {Record<string, any[]>} */
    const subBy = { needs: [], working: [], done: [], stopped: [] };
    let doneSubs = 0;
    /** @param {string} agentId @param {string} parentName @param {boolean} [parentWaits] */
    const addSubs = (agentId, parentName, parentWaits) => {
      const v = visibleSubagents(ctx.subagents(agentId), showFinished);
      doneSubs += v.done.length;
      // A subagent's request is on its agent's card ("asked by …"): one request, one card, one in the count.
      for (const s of v.shown) if (!(parentWaits && s.needsYou)) subBy[subBoardColumn(s)].push(subagentBoardCard(ctx, agentId, parentName, s));
    };
    for (const e of entries) addSubs(e.agent.id, e.agent.name, !!e.status && e.status.state === 'needs_you');
    for (const x of outside) addSubs(x.id, x.name);
    const subCount = Object.values(subBy).reduce((n, l) => n + l.length, 0);
    mount(bar,
      h('span', { class: 'board-title' }, 'Board'),
      h('div', { class: 'seg-mini board-filter', role: 'group', 'aria-label': 'Which agents' },
        h('button', { class: filter === 'all' ? 'on' : '', type: 'button', id: 'board-all', 'aria-pressed': String(filter === 'all'), onclick: () => setFilter('all') }, 'All spaces'),
        h('button', { class: filter === 'space' ? 'on' : '', type: 'button', id: 'board-space', 'aria-pressed': String(filter === 'space'), title: space ? space.name : '', onclick: () => setFilter('space') }, space ? space.name : 'Current space')),
      doneSubs ? h('button', { class: `btn small board-finished${showFinished ? ' on' : ''}`, type: 'button', id: 'board-show-finished', 'aria-pressed': String(showFinished), title: 'Finished subagents are folded away; show them as cards', onclick: () => setShowFinished(!showFinished) }, showFinished ? 'Hide finished' : `Show finished (${doneSubs})`) : null,
      h('span', { class: 'board-count' }, `${entries.length} agent${entries.length === 1 ? '' : 's'}${outside.length ? ` · ${outside.length} outside` : ''}${subCount ? ` · ${subCount} subagent${subCount === 1 ? '' : 's'}` : ''}`));
    mount(cols, ...BOARD_COLUMNS.map((c) => h('section', { class: `board-col col-${c.id}`, dataset: { col: c.id } },
      h('header', { class: 'board-col-head' }, h('span', { class: 'bch-label' }, c.label), h('span', { class: 'bch-count' }, String(by[c.id].length + outBy[c.id].length + subBy[c.id].length))),
      h('div', { class: 'board-col-body' },
        by[c.id].length || outBy[c.id].length || subBy[c.id].length ? [by[c.id].map(card), outBy[c.id].map((x) => externalBoardCard(ctx, x)), subBy[c.id]] : h('div', { class: 'board-col-empty' }, 'Nothing here')))));
  }

  return { el, update, show: update };
}
