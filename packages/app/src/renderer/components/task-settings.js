// @ts-check
/** Space settings: test command, max agents, agents started by agents, the difficulty table. Saved with spaces.update. */
import { h, icon } from '../dom.js';
import { openModal } from '../dialogs.js';
import { difficultyTable, settingsPatch, EFFORTS, MODELS, modelLabel, DIFFICULTY_HINTS, DEFAULT_DIFFICULTY } from './task-logic.js';

/** @param {string[]} values @param {string} current @param {Record<string,string>} [labels] */
function select(values, current, labels = {}) {
  const all = values.includes(current) ? values : [...values, current];
  return /** @type {HTMLSelectElement} */ (h('select', { class: 'input' }, all.map((v) => h('option', { value: v, selected: v === current }, labels[v] ?? (v || 'none')))));
}

/** @param {import('../context.js').ViewContext} ctx @param {string} spaceId */
export function openSpaceSettings(ctx, spaceId) {
  const space = ctx.state().spaces.find((/** @type {any} */ s) => s.id === spaceId);
  if (!space) return undefined;
  const st = space.settings || {};
  const test = /** @type {HTMLInputElement} */ (h('input', { id: 'ss-test', class: 'input', value: st.testCommand || '', placeholder: 'e.g. npm test (empty: review only)', spellcheck: 'false', autocomplete: 'off' }));
  const max = /** @type {HTMLInputElement} */ (h('input', { id: 'ss-max', class: 'input', type: 'number', min: '1', max: '10', value: String(st.maxAgents || 3) }));
  const c = st.createdAgents || {};
  const box = (/** @type {string} */ id, /** @type {boolean} */ on) => /** @type {HTMLInputElement} */ (h('input', { type: 'checkbox', id, checked: on }));
  const cOn = box('ss-created-on', c.on !== false);
  const cAsk = box('ss-created-ask', c.ask !== false);
  const cMax = /** @type {HTMLInputElement} */ (h('input', { id: 'ss-created-max', class: 'input', type: 'number', min: '1', max: '10', value: String(c.max || 3) }));
  const sync = () => { cAsk.disabled = cMax.disabled = !cOn.checked; };
  cOn.addEventListener('change', sync);
  sync();
  const rows = difficultyTable(space).map((r, i) => {
    const model = select(MODELS, r.model, Object.fromEntries(MODELS.map((m) => [m, modelLabel(m)])));
    const effort = select(EFFORTS, r.effort);
    const wt = /** @type {HTMLInputElement} */ (h('input', { type: 'checkbox', checked: !!r.worktree, 'aria-label': `◆${i + 1} own worktree` }));
    const rev = select(['', 'auto', ...MODELS, 'human'], r.reviewer, { '': 'tests only', auto: 'Haiku if no tests', human: 'You', ...Object.fromEntries(MODELS.map((m) => [m, modelLabel(m)])) });
    model.setAttribute('aria-label', `◆${i + 1} model`); effort.setAttribute('aria-label', `◆${i + 1} effort`); rev.setAttribute('aria-label', `◆${i + 1} reviewer`);
    const tr = h('tr', { dataset: { level: String(i + 1) } },
      h('th', { scope: 'row', title: DIFFICULTY_HINTS[i] }, `◆${i + 1}`), h('td', null, model), h('td', null, effort), h('td', { class: 'center' }, wt), h('td', null, rev));
    return { tr, get: () => ({ model: model.value, effort: effort.value, worktree: wt.checked, reviewer: rev.value }), set: (/** @type {any} */ d) => { model.value = d.model; effort.value = d.effort; wt.checked = d.worktree; rev.value = d.reviewer; } };
  });
  const reset = h('button', { type: 'button', class: 'btn ghost small', id: 'ss-reset', onclick: () => rows.forEach((r, i) => r.set(DEFAULT_DIFFICULTY[i])) }, 'Reset the table');
  const err = h('div', { class: 'form-error', role: 'alert' });
  const save = /** @type {HTMLButtonElement} */ (h('button', { type: 'submit', class: 'btn primary', id: 'ss-save' }, 'Save'));
  const form = /** @type {HTMLFormElement} */ (h('form', { class: 'modal space-settings-modal', novalidate: true, role: 'dialog', 'aria-label': 'Space settings' },
    h('div', { class: 'modal-head' },
      h('span', { class: 'modal-icon' }, icon('folder')),
      h('div', null, h('div', { class: 'modal-title' }, `${space.name}: space settings`), h('div', { class: 'modal-sub' }, 'For the tasks and the agents of this space.')),
      h('button', { type: 'button', class: 'icon-btn modal-x', title: 'Close (Esc)', onclick: () => close() }, icon('close'))),
    h('div', { class: 'modal-body' },
      h('div', { class: 'field-row' },
        h('label', { class: 'field' }, h('span', { class: 'label' }, 'Test command'), test),
        h('label', { class: 'field ss-max' }, h('span', { class: 'label' }, 'Max task agents'), max)),
      h('div', { class: 'field' }, h('span', { class: 'label' }, 'Agents that start agents'),
        h('div', { class: 'ss-created' },
          h('label', { class: 'check' }, cOn, 'Claude and Codex may start each other'),
          h('label', { class: 'check' }, cAsk, 'Ask me before each one'),
          h('label', { class: 'check' }, 'At most', cMax, 'at once')),
        h('span', { class: 'hint' }, 'For agents you start or restart from now on.')),
      h('div', { class: 'field' }, h('span', { class: 'label' }, 'Difficulty table'),
        h('table', { class: 'ss-table' },
          h('thead', null, h('tr', null, h('th'), h('th', null, 'Model'), h('th', null, 'Effort'), h('th', { class: 'center' }, 'Worktree'), h('th', null, 'Reviewer'))),
          h('tbody', null, rows.map((r) => r.tr))),
        reset),
      err),
    h('div', { class: 'modal-foot' }, h('button', { type: 'button', class: 'btn ghost', onclick: () => close() }, 'Cancel'), save)));
  form.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const r = settingsPatch({ testCommand: test.value, maxAgents: max.value, rows: rows.map((x) => x.get()), created: { on: cOn.checked, ask: cAsk.checked, max: cMax.value } });
    if ('error' in r) { err.textContent = r.error; return; }
    save.disabled = true;
    err.textContent = '';
    try { await ctx.client.call('spaces.update', { id: space.id, settings: r.patch }); close(); }
    catch (e) { err.textContent = /** @type {any} */ (e).message || 'Could not save'; save.disabled = false; }
  });
  const close = openModal('space-settings', form);
  test.focus();
  return close;
}
