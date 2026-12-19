// @ts-check
/** New task / Edit task dialog (M5 track E). */
import { h, icon } from '../dom.js';
import { openModal } from '../dialogs.js';
import { ROLES } from '../roles.js';
import { levelTable, levelSummary, DIFFICULTY_HINTS } from './task-logic.js';
import { planShown } from './tools.js';

/**
 * The ◆ picker: five radio buttons, each showing the model the space's table gives that level.
 * @param {any} space @param {number} value
 */
function difficultyPicker(space, value) {
  const table = levelTable(space);
  const wrap = h('div', { class: 'diff-picker', role: 'radiogroup', 'aria-label': 'Difficulty', dataset: { value: String(value) } });
  table.forEach((row, i) => {
    const n = i + 1;
    const b = h('button', { type: 'button', class: `dp${n === value ? ' on' : ''}`, role: 'radio', 'aria-checked': String(n === value), dataset: { level: String(n) }, title: DIFFICULTY_HINTS[i] },
      h('span', { class: 'dp-n' }, `◆${n}`), h('span', { class: 'dp-model' }, levelSummary(row, planShown('codex'))));
    b.addEventListener('click', () => {
      wrap.dataset.value = String(n);
      wrap.querySelectorAll('.dp').forEach((x) => { const on = x === b; x.classList.toggle('on', on); x.setAttribute('aria-checked', String(on)); });
      hint.textContent = DIFFICULTY_HINTS[i];
    });
    wrap.append(b);
  });
  const hint = h('div', { class: 'hint' }, DIFFICULTY_HINTS[value - 1]);
  return { el: h('div', { class: 'field' }, h('span', { class: 'label' }, 'Difficulty'), wrap, hint), get: () => Number(wrap.dataset.value) };
}

/**
 * @param {import('../context.js').ViewContext} ctx
 * @param {{task?: any, spaceId?: string}} [o]  task: edit that queued task
 */
export function openTaskDialog(ctx, o = {}) {
  const S = ctx.state();
  const t = o.task || null;
  const spaceId = t ? t.spaceId : o.spaceId || S.currentSpace || (S.spaces[0] && S.spaces[0].id);
  const space = S.spaces.find((/** @type {any} */ s) => s.id === spaceId);
  const title = /** @type {HTMLInputElement} */ (h('input', { id: 'nt-title', class: 'input', maxlength: '120', autocomplete: 'off', spellcheck: 'false', placeholder: 'What should be done?', value: t ? t.title : '' }));
  const body = /** @type {HTMLTextAreaElement} */ (h('textarea', { id: 'nt-body', class: 'input', rows: '4', placeholder: 'Details for the agent (optional)' }));
  body.value = t ? t.body || '' : '';
  const picker = difficultyPicker(space, t ? t.difficulty : 3);
  const role = /** @type {HTMLSelectElement} */ (h('select', { id: 'nt-role', class: 'input' },
    h('option', { value: '' }, 'Any (a Worker)'),
    ROLES.filter((r) => r.id !== 'main').map((r) => h('option', { value: r.id, selected: !!(t && t.role === r.id) }, r.label))));
  const err = h('div', { class: 'form-error', role: 'alert' });
  const save = /** @type {HTMLButtonElement} */ (h('button', { type: 'submit', class: 'btn primary', id: 'nt-save' }, t ? 'Save' : 'Add task'));
  const form = /** @type {HTMLFormElement} */ (h('form', { class: 'modal task-modal', role: 'dialog', 'aria-label': t ? 'Edit task' : 'New task' },
    h('div', { class: 'modal-head' },
      h('span', { class: 'modal-icon' }, icon('bolt')),
      h('div', null, h('div', { class: 'modal-title' }, t ? 'Edit task' : 'New task'), h('div', { class: 'modal-sub' }, `${space ? space.name : ''}: it waits in the queue until an agent can take it.`)),
      h('button', { type: 'button', class: 'icon-btn modal-x', title: 'Close (Esc)', onclick: () => close() }, icon('close'))),
    h('div', { class: 'modal-body' },
      h('label', { class: 'field' }, h('span', { class: 'label' }, 'Title'), title),
      h('label', { class: 'field' }, h('span', { class: 'label' }, 'Details'), body),
      picker.el,
      h('label', { class: 'field' }, h('span', { class: 'label' }, 'Role (optional)'), role),
      err),
    h('div', { class: 'modal-foot' }, h('button', { type: 'button', class: 'btn ghost', onclick: () => close() }, 'Cancel'), save)));
  form.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    if (!title.value.trim()) { err.textContent = 'Give the task a title.'; title.focus(); return; }
    save.disabled = true;
    err.textContent = '';
    try {
      const fields = { title: title.value.trim(), body: body.value.trim(), difficulty: picker.get(), ...(role.value ? { role: role.value } : t ? { role: '' } : {}) };
      await ctx.client.call(t ? 'tasks.update' : 'tasks.create', t ? { id: t.id, ...fields } : { spaceId, ...fields });
      close();
    } catch (e) {
      err.textContent = /** @type {any} */ (e).message || 'Could not save the task';
      save.disabled = false;
    }
  });
  form.addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); form.requestSubmit(); } });
  const close = openModal('task', form);
  title.focus();
  return close;
}
