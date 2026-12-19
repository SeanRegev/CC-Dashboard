// @ts-check
/**
 * Inbox view. Owner: the Approvals track (M2). Every agent waiting on you, across every space,
 * longest-waiting first, with Allow / Always / Deny for permission prompts and Open for the rest.
 *
 * Keyboard while the Inbox is shown (and focus is not in a text field or a terminal):
 *   J / ↓ next, K / ↑ previous, A allow, S always, D deny, R answer here, Enter open.
 * "Answer" shows the agent's live terminal under the list: a question is often a menu, so the app never types an
 * answer itself; the user sees the real question and answers it there.
 * Keys act on the prompt as it was last drawn, never on one the user hasn't seen yet.
 */
import { h, icon, kbd } from '../dom.js';
import { sortAgents, formatRelativeTime, waitingCount } from '../logic.js';
import { providerBadge } from '../providers.js';
import { roleBadge } from '../roles.js';
import { externalInboxRow } from '../components/external.js';
import { approvalButtons, readablePrompt, optionOf, toolLabel, answerPrompt } from '../components/approval.js';

/** Agents waiting on you, longest-waiting first. @param {Iterable<any>} entries */
export function waitingEntries(entries) {
  return sortAgents([...entries].filter((e) => e.status && e.status.state === 'needs_you'));
}

/** @param {EventTarget|null} t */
function inTextField(t) {
  const el = /** @type {HTMLElement|null} */ (t instanceof HTMLElement ? t : null);
  if (!el) return false;
  if (el.closest('.term-slot, .xterm')) return true;
  const tag = el.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el.isContentEditable;
}

/** @param {import('../context.js').ViewContext} ctx @returns {import('../context.js').View} */
export function createInboxView(ctx) {
  /** @type {string|null} */
  let selId = null;
  let selIndex = 0;
  /** Rows as last drawn: what the keyboard acts on. @type {Array<{id: string, prompt: any}>} */
  let drawn = [];
  let shown = false;

  const count = h('span', { class: 'inbox-count' });
  const list = h('div', { class: 'inbox-list', role: 'listbox', tabindex: '-1', 'aria-label': 'Agents waiting on you' });
  /** The agent whose terminal is open under the list. @type {string|null} */
  let answerId = null;
  /** @type {import('../terminal.js').TerminalView|null} */
  let live = null;
  const ansName = h('span', { class: 'inbox-ans-name' });
  const ansHost = h('div', { class: 'inbox-ans-term' });
  const answer = h('section', { class: 'inbox-answer', hidden: true, 'aria-label': 'Answer here' },
    h('header', { class: 'inbox-ans-head' }, icon('terminal'), ansName, h('span', { class: 'inbox-ans-hint' }, 'Answer in the terminal. It closes when the agent goes on.'), h('span', { class: 'grow' }),
      h('button', { class: 'icon-btn small', type: 'button', id: 'inbox-ans-close', title: 'Close', 'aria-label': 'Close', onclick: () => { closeAnswer(); list.focus({ preventScroll: true }); } }, icon('close'))),
    ansHost);
  new ResizeObserver(() => { if (live && !live.disposed) live.fit(); }).observe(ansHost);

  /** Show an agent's live terminal here and put the keyboard in it. @param {string} id */
  function openAnswer(id) {
    const e = ctx.state().entries.get(id);
    if (!e) return;
    if (answerId !== id) {
      closeAnswer();
      answerId = id;
      live = ctx.terminal(id);
      ansHost.replaceChildren(live.el);
    }
    ansName.textContent = e.agent.name;
    answer.hidden = false;
    selId = id;
    ctx.render();
    const v = live;
    requestAnimationFrame(() => { if (v && v === live && !v.disposed) { v.fit(true); v.focus(); } });
  }

  function closeAnswer() {
    if (!answerId) return;
    const id = answerId;
    const v = live;
    answerId = null;
    live = null;
    answer.hidden = true;
    if (v && !v.disposed) {
      if (v.el.parentElement === ansHost) v.el.remove();
      ctx.releaseTerminal(id);
    }
    ctx.render();
  }

  const el = h('section', { class: 'view view-inbox', dataset: { view: 'inbox' } },
    h('header', { class: 'inbox-head' },
      h('h2', { class: 'inbox-title' }, 'Inbox'), count,
      h('span', { class: 'grow' }),
      h('span', { class: 'inbox-keys' },
        kbd('J'), kbd('K'), h('span', null, 'move'), kbd('A'), h('span', null, 'allow'), kbd('S'), h('span', null, 'always'),
        kbd('D'), h('span', null, 'deny'), kbd('R'), h('span', null, 'answer here'), kbd('Enter'), h('span', null, 'open'))),
    list, answer);

  /** @param {any} e @param {boolean} selected */
  function row(e, selected) {
    const id = e.agent.id;
    const st = e.status;
    const p = readablePrompt(st);
    const waited = formatRelativeTime(st.needsSince || st.updatedAt);
    const ask = p
      ? h('div', { class: `inbox-ask${p.tool === 'mcp__helmio__create_agent' ? ' whole' : ''}`, title: `${p.tool}: ${p.detail}\n${p.question}` },
        h('span', { class: 'inbox-tool' }, toolLabel(p.tool)),
        p.detail ? h('code', { class: 'inbox-detail' }, p.detail) : null,
        h('span', { class: 'inbox-question' }, p.question))
      : h('div', { class: 'inbox-ask' }, h('span', { class: 'inbox-message' }, st.message || 'Waiting for your input'),
        st.permission ? h('span', { class: 'inbox-question' }, 'Answer it yourself') : null);
    return h('div', {
      class: `inbox-row${selected ? ' sel' : ''}`, role: 'option', 'aria-selected': String(selected),
      dataset: { agent: id, prompt: p ? p.id : '' },
      onclick: (/** @type {MouseEvent} */ ev) => {
        if ((/** @type {HTMLElement} */ (ev.target)).closest('button')) return;
        selId = id;
        ctx.render();
      },
      ondblclick: (/** @type {MouseEvent} */ ev) => { if (!(/** @type {HTMLElement} */ (ev.target)).closest('button')) ctx.openAgent(id); },
    },
    h('div', { class: 'inbox-main' },
      h('div', { class: 'inbox-line' },
        providerBadge(e.agent),
        roleBadge(e.agent),
        h('span', { class: 'inbox-name' }, e.agent.name),
        h('span', { class: 'inbox-space' }, ctx.spaceName(e.agent.spaceId)),
        h('span', { class: 'grow' }),
        h('span', { class: 'inbox-wait', title: st.needsSince ? `Waiting since ${new Date(st.needsSince).toLocaleTimeString()}` : '' },
          waited === 'now' ? 'just now' : `waiting ${waited}`)),
      ask),
    h('div', { class: 'inbox-actions' },
      p ? approvalButtons(ctx, e, { showWhat: false }) : null,
      p ? null : h('button', { class: 'btn small primary inbox-answer-btn', type: 'button', title: 'Show its terminal here and answer (R)', 'aria-pressed': String(answerId === id), onclick: () => openAnswer(id) }, 'Answer'),
      h('button', { class: 'btn small ghost inbox-open', title: 'Open the terminal (Enter)', onclick: () => ctx.openAgent(id) }, icon('terminal'), 'Open')));
  }

  function update() {
    const items = waitingEntries(ctx.state().entries.values());
    // M3 Outside UI: outside sessions that wait for you (view only, not part of the keyboard selection)
    const outside = ctx.state().external.filter((/** @type {any} */ x) => x.state === 'needs_you');
    // Answered, stopped or gone: the terminal under the list closes and the keys work on the list again.
    if (answerId && !items.some((e) => e.agent.id === answerId)) {
      const typing = ansHost.contains(document.activeElement);
      closeAnswer();
      if (typing) list.focus({ preventScroll: true });
    }
    let i = selId ? items.findIndex((e) => e.agent.id === selId) : -1;
    // The selected one was answered: keep the place in the list.
    if (i < 0) i = Math.min(selIndex, items.length - 1);
    selIndex = Math.max(0, i);
    selId = items[selIndex] ? items[selIndex].agent.id : null;
    const n = waitingCount(items, outside);
    count.textContent = n ? String(n) : '';
    drawn = items.map((e) => ({ id: e.agent.id, prompt: readablePrompt(e.status) }));
    const hadFocus = el.contains(document.activeElement);
    if (!items.length && !outside.length) {
      list.replaceChildren(h('div', { class: 'inbox-empty' },
        h('div', { class: 'empty-title' }, 'Nothing needs you'),
        h('div', { class: 'empty-sub' }, 'Agents waiting for an answer, in any space, show up here.')));
    } else {
      list.replaceChildren(...items.map((e, j) => row(e, j === selIndex)), ...outside.map((x) => externalInboxRow(ctx, x)));
      const sel = /** @type {HTMLElement|null} */ (list.querySelector('.inbox-row.sel'));
      if (sel && sel.scrollIntoView) sel.scrollIntoView({ block: 'nearest' });
    }
    if (hadFocus && !el.contains(document.activeElement)) list.focus({ preventScroll: true });
  }

  /** @param {number} delta */
  function move(delta) {
    if (!drawn.length) return;
    selIndex = Math.max(0, Math.min(drawn.length - 1, selIndex + delta));
    selId = drawn[selIndex].id;
    update();
  }

  /** @param {'allow'|'allow_always'|'deny'} choice */
  function act(choice) {
    const cur = drawn[selIndex];
    if (!cur) return;
    if (!cur.prompt) { ctx.toast('Open it to answer (R here, Enter in its tab)'); return; }
    if (choice !== 'deny' && !optionOf(cur.prompt, choice)) {
      ctx.toast(choice === 'allow_always' ? 'This prompt has no "don\'t ask again" option' : 'This prompt has no "Yes" option');
      return;
    }
    answerPrompt(ctx, cur.id, cur.prompt, choice);
  }

  window.addEventListener('keydown', (ev) => {
    if (!shown || el.hidden || ctx.state().view !== 'inbox') return;
    if (ev.ctrlKey || ev.altKey || ev.metaKey || ev.defaultPrevented) return;
    if (document.querySelector('[data-modal]') || inTextField(ev.target)) return;
    const key = ev.key.length === 1 ? ev.key.toLowerCase() : ev.key;
    const onButton = ev.target instanceof HTMLElement && !!ev.target.closest('button');
    /** @type {null|(() => void)} */
    let fn = null;
    if (key === 'j' || key === 'ArrowDown') fn = () => move(1);
    else if (key === 'k' || key === 'ArrowUp') fn = () => move(-1);
    else if (key === 'a') fn = () => act('allow');
    else if (key === 's') fn = () => act('allow_always');
    else if (key === 'd') fn = () => act('deny');
    else if (key === 'r') fn = () => { const cur = drawn[selIndex]; if (cur) openAnswer(cur.id); };
    else if (key === 'Enter' && !onButton) fn = () => { const cur = drawn[selIndex]; if (cur) ctx.openAgent(cur.id); };
    if (!fn) return;
    ev.preventDefault();
    fn();
  });

  return {
    el,
    update,
    show() {
      shown = true;
      update();
      // Keys must not go to a terminal that was focused before (it is hidden now).
      list.focus({ preventScroll: true });
    },
    hide() { shown = false; closeAnswer(); },
  };
}
