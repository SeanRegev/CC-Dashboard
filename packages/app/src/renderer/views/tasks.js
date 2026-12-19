// @ts-check
/**
 * Tasks view (Ctrl+Shift+K, contract v5). Owner: track E (M5).
 * Columns Queued / Running / Review / Ready / Done (failed tasks sit in Review), task cards, New task, Edit, Cancel,
 * the review panel, and the space's task settings.
 * Data: ctx.tasks(spaceId?) → Task[] (kept live by task.changed); actions through ctx.rpc('tasks.*').
 */
import { h, mount, icon } from '../dom.js';
import { providerBadge } from '../providers.js';
import { roleBadge } from '../roles.js';
import { diamond, gitBadge, pickedWhy } from '../components/task-badges.js';
import { TASK_COLUMNS, groupTasks, taskStateText, canEdit, canCancel, hasReviewPanel } from '../components/task-logic.js';
import { openTaskDialog } from '../components/task-dialog.js';
import { openReviewPanel } from '../components/task-review.js';
import { openSpaceSettings } from '../components/task-settings.js';

/** @param {import('../context.js').ViewContext} ctx @returns {import('../context.js').View} */
export function createTasksView(ctx) {
  const bar = h('div', { class: 'tasks-bar' });
  const cols = h('div', { class: 'tasks-cols' });
  const el = h('section', { class: 'view view-tasks tasks-view', 'aria-label': 'Tasks', dataset: { view: 'tasks' } }, bar, cols);

  /** The agent line of a card. @param {any} t */
  function agentLine(t) {
    const e = t.agentId ? ctx.state().entries.get(t.agentId) : null;
    if (!e) return null;
    const g = e.status && e.status.git;
    return h('div', { class: 'tc-agent' },
      providerBadge(e.agent), roleBadge(e.agent, { compact: true }), h('span', { class: 'tc-agent-name', title: e.agent.name }, e.agent.name),
      gitBadge(e.status),
      g && g.files ? h('span', { class: 'tc-files', title: `${g.files} file${g.files === 1 ? '' : 's'} differ from ${g.base}` }, `${g.files} file${g.files === 1 ? '' : 's'}`) : null);
  }

  /** @param {any} t */
  function cardActions(t) {
    /** @type {HTMLElement[]} */
    const out = [];
    if (hasReviewPanel(t)) out.push(h('button', { type: 'button', class: 'btn small primary', dataset: { act: 'review' }, onclick: () => openReviewPanel(ctx, t.id) }, t.state === 'ready' ? 'Review & merge' : 'Review'));
    if (canEdit(t)) out.push(h('button', { type: 'button', class: 'btn small', dataset: { act: 'edit' }, onclick: () => openTaskDialog(ctx, { task: t }) }, 'Edit'));
    if (canCancel(t)) out.push(h('button', { type: 'button', class: 'btn small ghost', dataset: { act: 'cancel' }, onclick: () => ctx.rpc('tasks.cancel', { id: t.id }) }, 'Cancel'));
    return out;
  }

  /** @param {any} t */
  function card(t) {
    const open = () => { if (hasReviewPanel(t)) openReviewPanel(ctx, t.id); else if (canEdit(t)) openTaskDialog(ctx, { task: t }); else if (t.agentId && ctx.state().entries.has(t.agentId)) ctx.openAgent(t.agentId); };
    const actions = cardActions(t);
    return h('div', {
      class: `task-card st-${t.state}`, role: 'button', tabindex: '0', dataset: { task: t.id, state: t.state },
      onclick: (/** @type {MouseEvent} */ ev) => { if (!(/** @type {HTMLElement} */ (ev.target)).closest('button')) open(); },
      onkeydown: (/** @type {KeyboardEvent} */ ev) => { if ((ev.key === 'Enter' || ev.key === ' ') && ev.target === ev.currentTarget) { ev.preventDefault(); open(); } },
    },
    h('div', { class: 'tc-top' }, diamond(t.difficulty), h('span', { class: 'tc-title', title: t.title }, t.title)),
    agentLine(t),
    pickedWhy(t.picked),
    h('div', { class: `tc-state tc-${t.state}`, title: t.error || '' }, taskStateText(t), t.attempts > 1 ? h('span', { class: 'tc-attempts', title: `${t.attempts} attempts` }, ` · attempt ${t.attempts}`) : null),
    actions.length ? h('div', { class: 'tc-actions' }, actions) : null);
  }

  function update() {
    const S = ctx.state();
    const sid = S.currentSpace;
    const space = S.spaces.find((/** @type {any} */ s) => s.id === sid);
    const list = sid ? ctx.tasks(sid) : [];
    const by = groupTasks(list);
    mount(bar,
      h('span', { class: 'tasks-title' }, 'Tasks', space ? h('span', { class: 'tasks-space' }, ` · ${space.name}`) : null),
      h('span', { class: 'grow' }),
      h('button', { type: 'button', class: 'btn small', id: 'tasks-settings', disabled: !space, onclick: () => space && openSpaceSettings(ctx, space.id) }, 'Space settings'),
      h('button', { type: 'button', class: 'btn small primary', id: 'tasks-new', disabled: !space, onclick: () => openTaskDialog(ctx, { spaceId: sid }) }, icon('plus'), 'New task'));
    mount(cols, space ? TASK_COLUMNS.map((c) => h('section', { class: `tasks-col col-${c.id}`, dataset: { col: c.id } },
      h('header', { class: 'tasks-col-head' }, h('span', { class: 'tch-label' }, c.label), h('span', { class: 'tch-count' }, String(by[c.id].length))),
      h('div', { class: 'tasks-col-body' }, by[c.id].length ? by[c.id].map(card) : h('div', { class: 'tasks-col-empty' }, 'Nothing here'))))
      : h('div', { class: 'tasks-empty muted' }, 'Pick a space to see its tasks.'));
  }

  return { el, update, show: update };
}
