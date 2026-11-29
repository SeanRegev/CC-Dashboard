// @ts-check
/**
 * A subagent opened like an agent (contract v6, M6). Owner: track B.
 *
 * createSubagentView(ctx, agentId, subagentId) → { el, update, show, focus, getSelection, dispose }: a read-only,
 * terminal-like view of the subagent's conversation (prompt, tool calls and results, replies, final answer). It follows
 * the bottom unless scrolled up ("Jump to latest"), "Load older" asks subagents.transcript { before }, new lines
 * arrive through ctx.onSubagentOutput. Where an agent's terminal takes input: a bar saying its parent runs it.
 *
 * subagentHeader() and subagentFooter() build the pane's header and footer (app.js mounts them in the pane, like an
 * agent's). Subagent.usage (v6) feeds the footer: tokens, and context against the parent's window when it is known.
 */
import { h, icon } from '../dom.js';
import { formatTokens, modelLabel } from '../logic.js';
import { contextGauge } from './usage.js';
import { mergeEntries, subagentTitle, typeInfo, clip } from './activity-logic.js';
import {
  describeLine, finalSeq, nearBottom, trimLines, contextNumbers, dotState, stateWord, MAX_RENDER_LINES, PAGE_LINES,
} from './subagent-view-logic.js';

/** @param {import('../context.js').ViewContext} ctx @param {string} agentId @param {string} subagentId */
function findSub(ctx, agentId, subagentId) {
  return ctx.subagents(agentId).find((s) => s.id === subagentId) || null;
}

/**
 * The parent session: an agent of this app, or an outside session ("ext:…").
 * @param {import('../context.js').ViewContext} ctx @param {string} agentId
 * @returns {{name: string, external: boolean, usage: any, spaceId?: string}}
 */
export function parentInfo(ctx, agentId) {
  const S = ctx.state();
  const e = S.entries.get(agentId);
  if (e) return { name: e.agent.name, external: false, usage: (e.status && e.status.usage) || null, spaceId: e.agent.spaceId };
  const x = S.external.find((/** @type {any} */ s) => s.id === agentId);
  return { name: (x && x.name) || 'its session', external: true, usage: null, spaceId: x && x.spaceId };
}

/** Open the parent: an agent goes to its terminal; an outside session (not ours to open) to its activity drawer. */
function openParent(/** @type {import('../context.js').ViewContext} */ ctx, /** @type {string} */ agentId) {
  if (parentInfo(ctx, agentId).external) ctx.openActivity(agentId);
  else ctx.openAgent(agentId);
}

/**
 * The pane header, like an agent's.
 * @param {import('../context.js').ViewContext} ctx @param {string} agentId @param {string} subagentId
 * @param {HTMLElement|null} closePane
 */
export function subagentHeader(ctx, agentId, subagentId, closePane) {
  const s = findSub(ctx, agentId, subagentId);
  const parent = parentInfo(ctx, agentId);
  if (!s) return [h('span', { class: 'pane-title muted' }, 'Subagent'), h('span', { class: 'grow' }), closePane];
  const ti = typeInfo(s.type);
  const model = (s.usage && s.usage.model) || s.model;
  return [
    h('span', { class: `dot st-${dotState(s)}` }),
    h('span', { class: 'sv-emoji', title: ti.label, 'aria-hidden': 'true' }, ti.emoji),
    h('span', { class: 'pane-title', title: subagentTitle(s) }, subagentTitle(s)),
    h('span', { class: 'sv-type' }, ti.label),
    h('button', { class: 'sv-parent-link', type: 'button', title: `Open ${parent.name}`, onclick: () => openParent(ctx, agentId) },
      'subagent of ', h('b', null, parent.name)),
    h('span', { class: 'grow' }),
    s.background ? h('span', { class: 'sv-bg', title: 'Runs in the background' }, 'background') : null,
    h('span', { class: 'foot-item model' }, modelLabel(model)),
    closePane,
  ];
}

/**
 * The pane footer, like an agent's: state chip, current tool, context bar, tokens, model.
 * @param {import('../context.js').ViewContext} ctx @param {string} agentId @param {string} subagentId
 */
export function subagentFooter(ctx, agentId, subagentId) {
  const s = findSub(ctx, agentId, subagentId);
  if (!s) return [];
  const parent = parentInfo(ctx, agentId);
  const st = dotState(s);
  const n = contextNumbers(s, parent.usage);
  const activity = s.state === 'running' ? (s.tool ? `${s.tool}${s.detail ? ` · ${clip(s.detail, 80)}` : ''}` : 'Working') : (s.summary ? clip(s.summary, 80) : stateWord(s));
  const gauge = n.window
    ? contextGauge({ context: n.context, contextPct: n.pct, contextWindow: n.window, source: 'transcript' })
    : h('span', { class: 'foot-item gauge', title: 'Context size of its latest reply (the window is unknown)' },
      h('span', { class: 'gauge-label' }, 'Context'), h('span', { class: 'gauge-pct gauge-text' }, `~${formatTokens(n.context)}`));
  return [
    h('span', { class: `state-chip st-${st}` }, h('span', { class: `dot st-${st}` }), stateWord(s)),
    h('span', { class: 'foot-activity sv-act', title: activity }, activity),
    h('span', { class: 'grow' }),
    gauge,
    h('span', { class: 'foot-item foot-total', title: `${n.total} tokens this subagent used (input + output + cache writes), not the context size` },
      h('span', { class: 'foot-num' }, formatTokens(n.total)), ' tokens'),
    h('span', { class: 'foot-item model' }, modelLabel((s.usage && s.usage.model) || s.model)),
  ];
}

/** One line as a DOM node. @param {any} line */
function lineEl(line) {
  const d = describeLine(line);
  const el = h('div', { class: `sv-line sv-${d.kind}${d.error ? ' err' : ''}`, dataset: { seq: String(line.seq) } });
  if (d.kind === 'text') {
    el.append(h('div', { class: 'sv-final-label' }, 'Final answer'), h('div', { class: 'sv-body' }, d.body));
    return el;
  }
  el.append(h('span', { class: 'sv-mark', 'aria-hidden': 'true' }, d.mark));
  if (d.kind === 'tool') {
    el.append(h('span', { class: 'sv-tool' }, d.label), d.body ? h('span', { class: 'sv-detail' }, d.body) : null);
  } else {
    el.append(h('div', { class: 'sv-body' }, d.body, d.more ? h('span', { class: 'sv-more' }, `\n… +${d.more} line${d.more === 1 ? '' : 's'}`) : null));
  }
  return el;
}

/** @param {import('../context.js').ViewContext} ctx @param {string} agentId @param {string} subagentId */
export function createSubagentView(ctx, agentId, subagentId) {
  /** @type {any[]} */
  let lines = [];
  let more = false;
  let loaded = false;
  let loadingOlder = false;
  let following = true;
  let savedTop = 0;
  let failed = '';
  /** @type {any[]} lines that arrived before the first page did */
  let pending = [];
  let lastShown = 0;

  const conv = h('div', { class: 'sv-conv', tabindex: '0', role: 'log', 'aria-label': 'Subagent conversation (read-only)' });
  const older = h('button', { class: 'btn small sv-older', type: 'button', onclick: () => loadOlder() }, 'Load older');
  const status = h('div', { class: 'sv-status' }, 'Loading the conversation…');
  const list = h('div', { class: 'sv-lines' });
  conv.append(older, status, list);
  const jump = h('button', { class: 'btn small sv-jump', type: 'button', hidden: true, onclick: () => { following = true; toBottom(); syncJump(); } }, icon('chevron'), 'Jump to latest');
  const input = h('div', { class: 'sv-input' });
  const el = h('section', { class: 'subagent-view', dataset: { agent: agentId, sub: subagentId } },
    h('div', { class: 'sv-scroll' }, conv, jump), input);

  function toBottom() { conv.scrollTop = conv.scrollHeight; }
  function syncJump() { jump.hidden = following; }

  conv.addEventListener('scroll', () => {
    if (!conv.clientHeight) return; // hidden or detached: not a user's scroll
    following = nearBottom(conv.scrollTop, conv.clientHeight, conv.scrollHeight);
    savedTop = conv.scrollTop;
    syncJump();
  });

  function syncChrome() {
    older.hidden = !(loaded && more);
    older.disabled = loadingOlder;
    older.textContent = loadingOlder ? 'Loading…' : 'Load older';
    status.hidden = !!(loaded && lines.length);
    status.textContent = failed || (loaded ? 'No messages yet. They show up here as the subagent works.' : 'Loading the conversation…');
    status.classList.toggle('err', !!failed);
  }

  function markFinal() {
    const s = findSub(ctx, agentId, subagentId);
    const fin = finalSeq(lines, s ? s.state : 'running');
    for (const n of list.querySelectorAll('.sv-text')) n.classList.toggle('final', fin !== null && /** @type {HTMLElement} */ (n).dataset.seq === String(fin));
  }

  function rebuild() {
    list.replaceChildren(...lines.map(lineEl));
    lastShown = lines.length ? lines[lines.length - 1].seq : 0;
    markFinal();
    syncChrome();
  }

  /** @param {any[]} incoming */
  function append(incoming) {
    const fresh = incoming.filter((l) => l && typeof l.seq === 'number' && l.seq > lastShown).sort((a, b) => a.seq - b.seq);
    if (!fresh.length) return;
    const merged = trimLines(mergeEntries(lines, fresh), MAX_RENDER_LINES, following);
    const dropped = merged.length < lines.length + fresh.length;
    lines = merged;
    if (dropped) { more = true; rebuild(); } else {
      for (const l of fresh) list.append(lineEl(l));
      lastShown = fresh[fresh.length - 1].seq;
      markFinal();
      syncChrome();
    }
    if (following) toBottom();
  }

  async function loadFirst() {
    try {
      const r = await ctx.client.call('subagents.transcript', { agentId, subagentId, limit: PAGE_LINES });
      lines = mergeEntries(r && Array.isArray(r.lines) ? r.lines : [], pending);
      more = !!(r && r.more);
      pending = [];
      loaded = true;
      failed = '';
      rebuild();
      if (following) toBottom();
    } catch (e) {
      failed = `Could not load the conversation: ${/** @type {any} */ (e).message || e}`;
      syncChrome();
    }
  }

  async function loadOlder() {
    if (loadingOlder || !lines.length) return;
    loadingOlder = true;
    syncChrome();
    try {
      const r = await ctx.client.call('subagents.transcript', { agentId, subagentId, before: lines[0].seq, limit: PAGE_LINES });
      const got = r && Array.isArray(r.lines) ? r.lines : [];
      more = !!(r && r.more);
      const below = conv.scrollHeight - conv.scrollTop;
      lines = mergeEntries(lines, got);
      rebuild();
      conv.scrollTop = conv.scrollHeight - below; // keep what the reader was looking at in place
      following = nearBottom(conv.scrollTop, conv.clientHeight, conv.scrollHeight);
      syncJump();
    } catch (e) {
      ctx.toast(`Could not load older lines: ${/** @type {any} */ (e).message || e}`, 'error');
    } finally {
      loadingOlder = false;
      syncChrome();
    }
  }

  const off = ctx.onSubagentOutput((a, s, incoming) => {
    if (a !== agentId || s !== subagentId) return;
    if (!loaded) pending = mergeEntries(pending, incoming);
    else append(incoming);
  });

  function renderInput() {
    const parent = parentInfo(ctx, agentId);
    input.replaceChildren(
      h('span', { class: 'sv-input-mark', 'aria-hidden': 'true' }, '❯'),
      h('span', { class: 'sv-input-text' }, 'Run by ', h('b', null, parent.name), ' — you can’t type here'),
      h('button', { class: 'btn small', type: 'button', onclick: () => openParent(ctx, agentId) }, `Open ${parent.name}`));
  }

  renderInput();
  syncChrome();
  loadFirst();

  return {
    el,
    /** Called on every render of the chrome: names and the final answer follow the subagent's state. */
    update() { renderInput(); markFinal(); },
    /** The view was put (back) into a pane: a detached scroller forgot its place. */
    show() { if (following) toBottom(); else conv.scrollTop = savedTop; syncJump(); },
    focus() { conv.focus({ preventScroll: true }); },
    /** The text selected inside this view (Ctrl+Shift+C). */
    getSelection() {
      const sel = window.getSelection();
      return sel && sel.rangeCount && el.contains(sel.anchorNode) ? sel.toString() : '';
    },
    dispose() { off(); el.remove(); },
  };
}
