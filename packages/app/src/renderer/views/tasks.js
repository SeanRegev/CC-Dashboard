// @ts-check
/**
 * Tasks view (Ctrl+Shift+K, contract v5). Owner: track E (M5).
 * Columns Queued / Running / Review / Ready / Done, ◆ difficulty badges, New task, the review panel.
 * Data: ctx.tasks(spaceId?) → Task[] (kept live by task.changed); actions through ctx.rpc('tasks.*' / 'worktree.*').
 * Contract for views: context.js (View, ViewContext). Wave 0 stub: a plain list.
 */
import { h, mount } from '../dom.js';

/** @param {import('../context.js').ViewContext} ctx @returns {import('../context.js').View} */
export function createTasksView(ctx) {
  const el = h('section', { class: 'tasks-view', 'aria-label': 'Tasks' });
  return {
    el,
    update() {
      const sid = ctx.state().currentSpace;
      const list = ctx.tasks(sid || undefined);
      mount(el, h('h2', null, 'Tasks'),
        list.length
          ? h('ul', { class: 'tasks-list' }, list.map((t) => h('li', { dataset: { task: t.id, state: t.state } }, `◆${t.difficulty} ${t.title} · ${t.state}`)))
          : h('p', { class: 'muted' }, 'No tasks yet.'));
    },
  };
}
