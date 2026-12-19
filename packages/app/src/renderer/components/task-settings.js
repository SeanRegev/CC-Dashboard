// @ts-check
/** Space settings: test command, max agents, agents started by agents, the difficulty table. Saved with spaces.update. */
import { h, icon } from '../dom.js';
import { openModal } from '../dialogs.js';
import { levelTable, defaultLevels, settingsPatch, codexLabel, EFFORTS, MODELS, PICK_LABELS, modelLabel, DIFFICULTY_HINTS } from './task-logic.js';
import { PROVIDERS } from '../providers.js';
import { planShown } from './tools.js';

const CODEX_MODELS = PROVIDERS.filter((p) => p.id === 'codex').flatMap((p) => p.models.map(([id]) => id)).filter(Boolean);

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
  const cAsk = box('ss-created-ask', c.ask === true);
  const cMax = /** @type {HTMLInputElement} */ (h('input', { id: 'ss-created-max', class: 'input', type: 'number', min: '1', max: '10', value: String(c.max || 3) }));
  const sync = () => { cAsk.disabled = cMax.disabled = !cOn.checked; };
  cOn.addEventListener('change', sync);
  sync();
  const both = planShown('codex'); // without Codex the table is Claude's only, and the Codex side is kept as it is
  const rows = levelTable(space).map((r, i) => {
    const named = (/** @type {any} */ el, /** @type {string} */ key, /** @type {string} */ label) => { el.dataset.k = key; el.setAttribute('aria-label', `◆${i + 1} ${label}`); return el; };
    const pick = named(select(Object.keys(PICK_LABELS), r.pick, PICK_LABELS), 'pick', 'who gets it');
    const cxModel = named(select(CODEX_MODELS, r.codex.model, Object.fromEntries(CODEX_MODELS.map((m) => [m, codexLabel(m)]))), 'codex-model', 'Codex model');
    const cxEffort = named(select(EFFORTS, r.codex.effort), 'codex-effort', 'Codex effort');
    const num = (/** @type {string} */ key, /** @type {string} */ label, /** @type {number} */ v) => /** @type {HTMLInputElement} */ (named(h('input', { class: 'input', type: 'number', min: '0', max: '100', step: 'any', value: String(v) }), key, label));
    const n = { use: num('use', 'Claude usage per try', r.use), pass: num('pass', 'Claude chance to pass', r.pass), cxUse: num('codex-use', 'Codex usage per try', r.codex.use), cxPass: num('codex-pass', 'Codex chance to pass', r.codex.pass) };
    const model = select(MODELS, r.model, Object.fromEntries(MODELS.map((m) => [m, modelLabel(m)])));
    const effort = select(EFFORTS, r.effort);
    const wt = /** @type {HTMLInputElement} */ (h('input', { type: 'checkbox', checked: !!r.worktree, 'aria-label': `◆${i + 1} own worktree` }));
    const rev = select(['', 'auto', ...MODELS, 'human'], r.reviewer, { '': 'tests only', auto: 'Haiku if no tests', human: 'You', ...Object.fromEntries(MODELS.map((m) => [m, modelLabel(m)])) });
    named(model, 'model', both ? 'Claude model' : 'model'); named(effort, 'effort', both ? 'Claude effort' : 'effort'); named(rev, 'reviewer', 'reviewer');
    const tr = h('tr', { dataset: { level: String(i + 1) } },
      h('th', { scope: 'row', title: DIFFICULTY_HINTS[i] }, `◆${i + 1}`),
      both ? h('td', null, pick) : null,
      h('td', { class: both ? 'side of-claude' : '' }, model), h('td', { class: 'of-claude' }, effort),
      both ? [h('td', { class: 'side of-codex' }, cxModel), h('td', { class: 'of-codex' }, cxEffort)] : null,
      h('td', { class: both ? 'side center' : 'center' }, wt), h('td', null, rev));
    const math = h('tr', null, h('th', { scope: 'row' }, `◆${i + 1}`), h('td', { class: 'side' }, n.use), h('td', null, n.pass), h('td', { class: 'side' }, n.cxUse), h('td', null, n.cxPass));
    const dim = () => { tr.classList.toggle('only-claude', both && pick.value === 'claude'); tr.classList.toggle('only-codex', pick.value === 'codex'); };
    pick.addEventListener('change', dim);
    dim();
    return {
      tr, math,
      get: () => ({ model: model.value, effort: effort.value, worktree: wt.checked, reviewer: rev.value, pick: pick.value, use: Number(n.use.value), pass: Number(n.pass.value),
        codex: { model: cxModel.value, effort: cxEffort.value, use: Number(n.cxUse.value), pass: Number(n.cxPass.value) } }),
      set: (/** @type {any} */ d) => {
        model.value = d.model; effort.value = d.effort; wt.checked = d.worktree; rev.value = d.reviewer; pick.value = d.pick;
        cxModel.value = d.codex.model; cxEffort.value = d.codex.effort;
        n.use.value = String(d.use); n.pass.value = String(d.pass); n.cxUse.value = String(d.codex.use); n.cxPass.value = String(d.codex.pass);
        dim();
      },
    };
  });
  const reset = h('button', { type: 'button', class: 'btn ghost small', id: 'ss-reset', onclick: () => rows.forEach((r, i) => r.set(defaultLevels()[i])) }, 'Reset the table');
  const err = h('div', { class: 'form-error', role: 'alert' });
  const save = /** @type {HTMLButtonElement} */ (h('button', { type: 'submit', class: 'btn primary', id: 'ss-save' }, 'Save'));
  const form = /** @type {HTMLFormElement} */ (h('form', { class: `modal space-settings-modal${both ? ' both' : ''}`, novalidate: true, role: 'dialog', 'aria-label': 'Space settings' },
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
          h('thead', null, h('tr', null, h('th'), both ? h('th', null, 'Who gets it') : null,
            h('th', { class: both ? 'side' : '' }, both ? 'Claude' : 'Model'), h('th', null, 'Effort'),
            both ? [h('th', { class: 'side' }, 'Codex'), h('th', null, 'Effort')] : null,
            h('th', { class: both ? 'side center' : 'center' }, 'Worktree'), h('th', null, 'Reviewer'))),
          h('tbody', null, rows.map((r) => r.tr))),
        both ? h('span', { class: 'hint' }, 'Auto gives each job to the tool that costs your plans less right now.')
          : h('span', { class: 'hint' }, 'Mark Codex in Tools to share the work between Claude and Codex.'),
        both ? h('details', { class: 'ss-math' }, h('summary', null, 'How Auto picks, and its numbers'),
          h('div', { class: 'hint' }, 'Score = usage per try ÷ chance it passes × how little of the plan is left. The lower score wins, and a plan at 90% is left out. What is left of your plans is live; the numbers here are estimates you can change.'),
          h('table', { class: 'ss-table' },
            h('thead', null, h('tr', null, h('th'), h('th', { class: 'side' }, 'Claude: % of 5h per try'), h('th', null, '% that pass'), h('th', { class: 'side' }, 'Codex: % of 5h per try'), h('th', null, '% that pass'))),
            h('tbody', null, rows.map((r) => r.math)))) : null,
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
