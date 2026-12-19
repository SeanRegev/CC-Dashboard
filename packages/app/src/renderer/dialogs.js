// @ts-check
/** Modal dialogs: new agent, quick switcher. Plus toasts. */
import { h, icon, kbd } from './dom.js';
import { providerBadge, providerOf } from './providers.js';
import { roleBadge, typeIcon } from './roles.js';
import { createRolePicker } from './components/role-picker.js';
import { filterAgents, describeActivity, suggestAgentName, stateLabel } from './logic.js';
import { filterSubagents, stateWord, dotState } from './components/subagent-view-logic.js'; // M6 B
import { subagentTitle } from './components/activity-logic.js';

const root = () => /** @type {HTMLElement} */ (document.getElementById('overlay-root'));

/** @type {{close: () => void, kind: string} | null} */
let current = null;

/**
 * Is a dialog open? Also true for the Library's and Dashboards' own dialogs (they draw their own
 * `.modal-backdrop[data-modal]`), so shortcuts and focus grabs stay out of their way.
 */
export function isModalOpen() { return !!current || !!document.querySelector('#overlay-root [data-modal]'); }
export function modalKind() { return current ? current.kind : null; }
/** A dialog that is not ours to replace (Library / Dashboards). */
export function foreignModalOpen() { return !current && isModalOpen(); }
export function closeModal() { if (current) current.close(); }

/**
 * @param {string} kind @param {HTMLElement} card @param {{top?: boolean, onClose?: () => void}} [o]
 */
export function openModal(kind, card, o = {}) {
  closeModal();
  const prevFocus = /** @type {HTMLElement|null} */ (document.activeElement);
  const backdrop = h('div', { class: `modal-backdrop${o.top ? ' top' : ''}`, dataset: { modal: kind } }, card);
  backdrop.addEventListener('mousedown', (e) => { if (e.target === backdrop) close(); });
  backdrop.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); }
  });
  const close = () => {
    if (!current || current.close !== close) return;
    current = null;
    backdrop.remove();
    o.onClose && o.onClose();
    if (prevFocus && prevFocus.isConnected) prevFocus.focus();
  };
  current = { close, kind };
  root().append(backdrop);
  return close;
}

/**
 * Segmented control. @param {string} name @param {Array<[string,string]>} options value,label @param {string} value
 */
export function segmented(name, options, value) {
  const wrap = h('div', { class: 'segmented', role: 'radiogroup', dataset: { name } });
  for (const [v, label] of options) {
    const b = h('button', { type: 'button', class: `seg${v === value ? ' on' : ''}`, role: 'radio', 'aria-checked': String(v === value), dataset: { value: v } }, label);
    b.addEventListener('click', () => {
      wrap.querySelectorAll('.seg').forEach((x) => { x.classList.remove('on'); x.setAttribute('aria-checked', 'false'); });
      b.classList.add('on');
      b.setAttribute('aria-checked', 'true');
      wrap.dataset.value = v;
    });
    wrap.append(b);
  }
  wrap.dataset.value = value;
  return wrap;
}

const MORE_KEY = 'cc.newAgent.more';
/** "More options" of the New agent dialog stays the way you left it. */
const moreOpen = () => { try { return localStorage.getItem(MORE_KEY) === '1'; } catch { return false; } };

/** Brings back a New agent form whose create failed while another dialog was open. @type {(() => () => void) | null} */
let failedForm = null;

/**
 * New-agent dialog.
 * @param {{spaces:any[], entries:any[], spaceId:string|null, mod:string, prompt?:string, warning?:(provider:string)=>HTMLElement|null, tools:{id:string, provider:string, label:string, command?:string, status:any}[]}} s  warning (v4): the limit warning of a tool, shown above the form error; tools: the Tool choices (components/tools.js)
 * @param {(params:{spaceId:string, name:string, prompt:string, model:string, mode:string, worktree:boolean, role?:{id:string,label:string,emoji:string}}) => Promise<void>} onCreate
 */
export function openNewAgentDialog(s, onCreate) {
  if (failedForm && !s.prompt) return failedForm();
  const spaceId = s.spaceId || (s.spaces[0] && s.spaces[0].id) || '';
  /** The space's current Main agent, if any. @param {string} sid */
  const mainOf = (sid) => s.entries.find((e) => e.agent.spaceId === sid && e.agent.role && e.agent.role.id === 'main');
  /** Default role: Main when the space has none yet, else Worker. @param {string} sid */
  const defaultRole = (sid) => (mainOf(sid) ? 'worker' : 'main');
  const spaceSel = /** @type {HTMLSelectElement} */ (h('select', { id: 'na-space', class: 'input' },
    s.spaces.map((sp) => h('option', { value: sp.id, selected: sp.id === spaceId }, sp.name))));
  const name = /** @type {HTMLInputElement} */ (h('input', { id: 'na-name', class: 'input', placeholder: suggestAgentName(s.entries, spaceId), autocomplete: 'off', spellcheck: 'false', maxlength: '60' }));
  let roleTouched = false;
  const rolePicker = createRolePicker({
    value: { id: defaultRole(spaceId) },
    mainHolder: () => { const m = mainOf(spaceSel.value); return m ? m.agent.name : null; },
    onChange: () => { roleTouched = true; },
  });
  spaceSel.addEventListener('change', () => {
    name.placeholder = suggestAgentName(s.entries, spaceSel.value);
    if (!roleTouched) rolePicker.select(defaultRole(spaceSel.value));
    else rolePicker.refreshNote();
  });
  const prompt = /** @type {HTMLTextAreaElement} */ (h('textarea', { id: 'na-prompt', class: 'input', rows: '4', placeholder: 'What should this agent do? (optional: you can also type in its terminal)' }));
  if (s.prompt) prompt.value = s.prompt;
  let model = segmented('model', providerOf(null).models, '');
  const modelSlot = h('div', { class: 'field' }, h('span', { class: 'label' }, 'Model'), model);
  const sub = h('div', { class: 'modal-sub' }, 'Starts a fresh Claude Code session in the space folder.');
  const provider = segmented('provider', s.tools.map((t) => /** @type {[string, string]} */ ([t.id, t.label])), 'claude');
  const toolNow = () => s.tools.find((t) => t.id === provider.dataset.value) || s.tools[0];
  const toolNote = h('span', { class: 'hint', id: 'na-tool-note' });
  const showNote = () => {
    const { label, status: st } = toolNow();
    toolNote.hidden = !(st && st.level === 'warn');
    if (!toolNote.hidden) toolNote.textContent = `${label}: ${st.text.toLowerCase()}. ${st.help ? `${st.help.text} ${st.help.command}` : 'Check its command under Tools.'}`;
  };
  let shownFor = 'claude';
  const warnSlot = h('div', { style: { display: 'contents' } });
  const showWarning = (/** @type {string} */ id) => warnSlot.replaceChildren(...[s.warning ? s.warning(id) : null].filter((w) => w !== null));
  showWarning('claude');
  const HINTS = {
    claude: 'Ask: approve each tool. Accept edits: file edits go through. Plan: read-only planning.',
    codex: 'Ask: approve everything that changes something. Accept edits: edits and commands inside the folder go through. Plan: read-only.',
  };
  const modeHint = h('span', { class: 'hint' }, HINTS.claude);
  const command = /** @type {HTMLInputElement} */ (h('input', { id: 'na-command', class: 'input', placeholder: 'e.g. gemini, or aider --model sonnet', autocomplete: 'off', spellcheck: 'false' }));
  const commandField = h('label', { class: 'field', hidden: true }, h('span', { class: 'label' }, 'Command'), command,
    h('span', { class: 'hint' }, 'Runs in its own terminal. Helmio shows when it works and when it is quiet; Allow buttons and usage are for Claude and Codex only.'));
  // Each tool has its own models; the choice is made by a click or with the keyboard, both end in a click event.
  for (const b of /** @type {NodeListOf<HTMLElement>} */ (provider.querySelectorAll('.seg'))) {
    const badge = providerBadge(s.tools.find((t) => t.id === b.dataset.value));
    badge.setAttribute('aria-hidden', 'true'); // the button's text already names the tool
    badge.removeAttribute('title');
    b.prepend(badge);
  }
  provider.addEventListener('click', () => {
    const tool = toolNow();
    const p = providerOf(tool);
    if (tool.id === shownFor) return;
    shownFor = tool.id;
    showNote();
    showWarning(p.id);
    const other = p.id === 'custom';
    commandField.hidden = !other || Boolean(tool.command);
    for (const f of [promptField, modelSlot, modeField]) f.hidden = other;
    modeHint.textContent = p.id === 'codex' ? HINTS.codex : HINTS.claude;
    const next = segmented('model', p.models, '');
    model.replaceWith(next);
    model = next;
    sub.textContent = p.id === 'codex' ? 'Starts a fresh Codex session. The first time, it asks you to trust the folder and the Helmio hooks.'
      : tool.command ? `Runs ${tool.command} in the space folder.` : other ? 'Starts any terminal program in the space folder.' : `Starts a fresh ${p.label} session in the space folder.`;
  });
  const mode = segmented('mode', [['', 'Ask'], ['acceptEdits', 'Accept edits'], ['plan', 'Plan']], '');
  const worktree = /** @type {HTMLInputElement} */ (h('input', { type: 'checkbox', id: 'na-worktree' }));
  const err = h('div', { class: 'form-error', role: 'alert' });
  const createBtn = /** @type {HTMLButtonElement} */ (h('button', { type: 'submit', class: 'btn primary', id: 'na-create' }, 'Start agent', kbd(s.mod, '↵')));

  const promptField = h('label', { class: 'field' }, h('span', { class: 'label' }, 'First prompt'), prompt);
  const modeField = h('div', { class: 'field' }, h('span', { class: 'label' }, 'Permissions'), mode, modeHint);
  const moreSum = h('span', { class: 'na-more-sum' });
  const more = /** @type {HTMLDetailsElement} */ (h('details', { class: 'na-more', id: 'na-more', open: moreOpen() },
    h('summary', null, icon('chevron'), h('span', { class: 'na-more-title' }, 'More options'), moreSum),
    h('div', { class: 'na-more-body' },
      h('div', { class: 'field-row' },
        h('label', { class: 'field' }, h('span', { class: 'label' }, 'Space'), spaceSel),
        h('label', { class: 'field' }, h('span', { class: 'label' }, 'Name'), name)),
      h('div', { class: 'field' }, h('span', { class: 'label' }, 'Role'), rolePicker.el),
      modeField,
      h('label', { class: 'check', title: 'The agent works on its own branch in .cc-dashboard/worktrees, so parallel agents never edit the same files. The space must be a git repository.' }, worktree,
          h('span', null, 'Own git worktree'), h('span', { class: 'hint' }, 'own branch, merged by you later')))));
  more.addEventListener('toggle', () => { try { localStorage.setItem(MORE_KEY, more.open ? '1' : '0'); } catch { /* storage unavailable */ } });
  /** What "More options" is set to, so nothing is hidden from you while it is closed. */
  const sumUp = () => {
    const role = rolePicker.get();
    const space = s.spaces.find((sp) => sp.id === spaceSel.value);
    const asks = mode.querySelector('.seg.on');
    moreSum.textContent = [space && space.name, role ? role.label : 'Custom', modeField.hidden || !asks ? '' : asks.textContent, worktree.checked ? 'own worktree' : ''].filter(Boolean).join(' · ');
  };
  const form = /** @type {HTMLFormElement} */ (h('form', { class: 'modal new-agent-modal', role: 'dialog', 'aria-label': 'New agent' },
    h('div', { class: 'modal-head' },
      h('div', null, h('div', { class: 'modal-title' }, 'New agent'), sub),
      h('button', { type: 'button', class: 'icon-btn modal-x', title: 'Close (Esc)', onclick: () => close() }, icon('close'))),
    h('div', { class: 'modal-body' },
      promptField,
      h('div', { class: 'field', hidden: s.tools.length < 2 }, h('span', { class: 'label' }, 'Tool'), provider), toolNote,
      commandField,
      modelSlot,
      more,
      warnSlot, // v4: the 5-hour limit is nearly used up (components/usage.js limitWarning)
      err),
    h('div', { class: 'modal-foot' },
      h('button', { type: 'button', class: 'btn ghost', onclick: () => close() }, 'Cancel'),
      createBtn)));

  form.addEventListener('click', sumUp);
  form.addEventListener('change', sumUp);
  form.addEventListener('input', sumUp);
  sumUp();
  showNote();
  if (s.tools[0].id !== 'claude') /** @type {HTMLElement} */ (provider.querySelector('.seg')).click(); // Claude is not one of the user's tools

  let busy = false;
  const submit = async () => {
    if (busy) return; // a create is already running: Ctrl+Enter again must not start a second agent
    if (!spaceSel.value) { err.textContent = 'Add a space first.'; return; }
    const { provider: tool, command: own } = toolNow();
    const cmd = own || command.value.trim();
    if (tool === 'custom' && !cmd) { err.textContent = 'Type the command to run.'; command.focus(); return; }
    const role = rolePicker.get();
    if (!role) { err.textContent = 'Give the custom role a label.'; more.open = true; return; }
    err.textContent = '';
    const params = {
      // sent only when it differs from the default, which the core applies anyway
      ...(role.id !== defaultRole(spaceSel.value) ? { role } : {}),
      spaceId: spaceSel.value,
      name: name.value.trim() || name.placeholder,
      prompt: tool === 'custom' ? '' : prompt.value.trim(),
      ...(tool !== 'claude' ? { provider: tool } : {}),
      ...(tool === 'custom' ? { command: cmd } : {}),
      model: tool === 'custom' ? '' : model.dataset.value || '',
      mode: tool === 'custom' ? '' : mode.dataset.value || '',
      worktree: worktree.checked,
    };
    busy = true;
    // Close at once: the core can be slow (git worktree, shell lookup) and has already announced the agent.
    close();
    toast(`Starting ${params.name}…`);
    try {
      await onCreate(params);
    } catch (e) {
      const msg = /** @type {any} */ (e).message || 'Could not start the agent';
      busy = false;
      err.textContent = msg;
      const reopen = () => { // same form: everything typed is kept
        failedForm = null;
        close = openModal('new-agent', form);
        prompt.focus();
        return close;
      };
      if (isModalOpen()) { failedForm = reopen; toast(msg, 'error'); } else reopen(); // never replace another dialog
    }
  };
  form.addEventListener('submit', (e) => { e.preventDefault(); submit(); });
  form.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); submit(); }
  });
  let close = openModal('new-agent', form); // reassigned when a failed create reopens the form
  prompt.focus();
  return close;
}

/**
 * Ctrl+K quick switcher across all spaces.
 * @param {{entries:any[], spaces:any[]}} s
 * @param {(id:string) => void} onPick
 */
export function openQuickSwitcher(s, onPick, onPickSub) {
  /** @type {Record<string, any>} */
  const byId = Object.fromEntries(s.spaces.map((sp) => [sp.id, sp]));
  const input = /** @type {HTMLInputElement} */ (h('input', { id: 'qs-input', class: 'qs-input', placeholder: 'Jump to an agent…', autocomplete: 'off', spellcheck: 'false' }));
  const list = h('ul', { class: 'qs-list', role: 'listbox' });
  let sel = 0;
  /** @type {any[]} */
  let results = [];

  const render = () => {
    results = filterAgents(input.value, s.entries, byId).slice(0, 50);
    // M6 B: subagents follow the agents (a result is an agent entry, or { subagent: {agentId, parentName, spaceId, sub} })
    if (onPickSub && s.subagents) results = results.concat(filterSubagents(input.value, s.subagents).slice(0, 30).map((it) => ({ subagent: it })));
    sel = Math.min(sel, Math.max(0, results.length - 1));
    list.replaceChildren(...(results.length ? results.map((e, i) => {
      if (e.subagent) return subItem(e.subagent, i);
      const st = e.status ? e.status.state : 'stopped';
      const li = h('li', { class: `qs-item${i === sel ? ' sel' : ''}`, role: 'option', dataset: { agent: e.agent.id } },
        h('span', { class: `dot st-${st}` }),
        h('span', { class: 'qs-who' }, providerBadge(e.agent), roleBadge(e.agent, { compact: true }), h('span', { class: 'qs-name' }, e.agent.name)),
        st === 'needs_you' ? h('span', { class: 'needs-badge' }, 'Needs you') : h('span', { class: `qs-state st-${st}` }, stateLabel(st)),
        h('span', { class: 'qs-activity' }, describeActivity(e.status).replace(/^(Done|Stopped) · /, '')),
        h('span', { class: 'qs-space' }, (byId[e.agent.spaceId] || {}).name || e.agent.spaceId));
      li.addEventListener('mousemove', () => { if (sel !== i) { sel = i; render(); } });
      li.addEventListener('mousedown', (ev) => { ev.preventDefault(); pick(i); });
      return li;
    }) : [h('li', { class: 'qs-empty' }, 'No matching agents')]));
    const el = list.children[sel];
    if (el && /** @type {any} */ (el).scrollIntoView) /** @type {any} */ (el).scrollIntoView({ block: 'nearest' });
  };
  /** @param {any} it @param {number} i */
  const subItem = (it, i) => {
    const sub = it.sub;
    const li = h('li', { class: `qs-item qs-sub${i === sel ? ' sel' : ''}`, role: 'option', dataset: { agent: it.agentId, subagent: sub.id } },
      h('span', { class: `dot st-${dotState(sub)}` }),
      h('span', { class: 'qs-who' }, icon(typeIcon(sub.type)), h('span', { class: 'qs-name' }, subagentTitle(sub))),
      h('span', { class: `qs-state st-${dotState(sub)}` }, stateWord(sub)),
      h('span', { class: 'qs-activity' }, `subagent of ${it.parentName}`),
      h('span', { class: 'qs-space' }, (byId[it.spaceId] || {}).name || ''));
    li.addEventListener('mousemove', () => { if (sel !== i) { sel = i; render(); } });
    li.addEventListener('mousedown', (ev) => { ev.preventDefault(); pick(i); });
    return li;
  };
  /** @param {number} i */
  const pick = (i) => {
    const e = results[i];
    if (!e) return;
    close();
    if (e.subagent) { if (onPickSub) onPickSub(e.subagent.agentId, e.subagent.sub.id); return; }
    onPick(e.agent.id);
  };
  input.addEventListener('input', () => { sel = 0; render(); });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); sel = Math.min(results.length - 1, sel + 1); render(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); sel = Math.max(0, sel - 1); render(); }
    else if (e.key === 'Enter') { e.preventDefault(); pick(sel); }
  });

  const card = h('div', { class: 'modal quick-switcher', role: 'dialog', 'aria-label': 'Quick switcher' },
    h('div', { class: 'qs-bar' }, icon('search'), input, h('span', { class: 'kbd' }, h('kbd', null, 'Esc'))),
    list,
    h('div', { class: 'qs-foot' },
      h('span', null, h('kbd', null, '↑'), h('kbd', null, '↓'), ' move'),
      h('span', null, h('kbd', null, '↵'), ' open'),
      h('span', null, h('kbd', null, 'Esc'), ' close')));
  const close = openModal('quick-switch', card, { top: true });
  render();
  input.focus();
  return close;
}

/**
 * @param {string} text @param {'info'|'error'} [kind]
 */
export function toast(text, kind = 'info') {
  const box = document.getElementById('toasts');
  if (!box) return;
  const t = h('div', { class: `toast ${kind}` }, text);
  box.append(t);
  setTimeout(() => { t.classList.add('out'); setTimeout(() => t.remove(), 300); }, kind === 'error' ? 5000 : 2800);
}
