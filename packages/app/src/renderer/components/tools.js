// @ts-check
/**
 * The user's tools: what is marked (settings), what is installed (the core's tools.check), and the list that shows
 * both, on the welcome screen and in the Tools view. Changes reach every list through a 'cc:tools' window event.
 */
import { h, mount, icon } from '../dom.js';
import { PROVIDERS, providerBadge } from '../providers.js';
import { getCurrentSettings, save } from '../views/settings.js';
import { addTool, marksOf, toolChoices, toolStatus } from './tools-logic.js';

const SUB = { claude: 'Uses your Claude plan', codex: 'Uses your ChatGPT plan', custom: 'Type any command when you start an agent' };

/** @type {import('./tools-logic.js').ToolCheck|null} */
let check = null;
let checking = false;
/** Asked while a check ran (e.g. a tool was just added): check once more. */
let pending = false;
let pendingAgain = false;
/** The saved settings were read: before that "nothing marked" may only mean "not read yet". */
let ready = false;

const changed = () => window.dispatchEvent(new Event('cc:tools'));
const choicesNow = () => { const s = getCurrentSettings(); return toolChoices(s.tools, s.customTools, check); };

/** The icon without its own name, for places where text next to it names the tool. @param {string} provider */
function plainBadge(provider) {
  const b = providerBadge({ provider });
  b.removeAttribute('title');
  b.setAttribute('aria-hidden', 'true');
  return b;
}

/** Is this plan one of the user's tools? Yes while nothing is known. @param {'claude'|'codex'} id */
export function planShown(id) {
  const m = marksOf(getCurrentSettings().tools, check);
  return !m || m[id] || !(m.claude || m.codex);
}

/** For the New agent dialog: the choices, each with its status. @param {import('../context.js').ViewContext} ctx */
export function dialogTools(ctx) {
  return choicesNow().map((c) => ({ ...c, status: c.id === 'custom' ? null : toolStatus(c.command || c.id, check, { platform: ctx.platform, custom: c.provider === 'custom' }) }));
}

/** Ask the core what is installed. @param {import('../context.js').ViewContext} ctx @param {boolean} [again] also look in folders added to PATH since the start */
export async function checkTools(ctx, again = false) {
  if (checking) { pending = true; pendingAgain = pendingAgain || again; return; }
  checking = true;
  changed();
  try {
    check = await ctx.client.call('tools.check', { again, commands: getCurrentSettings().customTools.map((t) => t.command) }, { timeout: 40000 });
  } catch { /* an older core, or the connection closed: the list shows no status */ }
  checking = false;
  if (pending) {
    const a = pendingAgain;
    pending = pendingAgain = false;
    await checkTools(ctx, a);
    return;
  }
  await settleMarks(ctx);
  changed();
  ctx.render();
}

/** On connect. @param {import('../context.js').ViewContext} ctx */
export async function startTools(ctx) {
  try {
    if (ctx.bridge.getSettings) { await ctx.bridge.getSettings(); ready = true; }
  } catch { /* stays not ready: nothing is saved */ }
  await checkTools(ctx);
}

/**
 * Someone who already has a space does not see the welcome screen: mark what was found for them, once.
 * @param {import('../context.js').ViewContext} ctx @param {boolean} [now] also without a space (Continue on the welcome screen)
 */
export async function settleMarks(ctx, now = false) {
  const marks = marksOf(null, check);
  if (!ready || getCurrentSettings().tools || !marks || !(now || ctx.state().spaces.length)) return;
  await save(ctx, { tools: marks });
}

/** The marked tools' icons in the sidebar's footer; opens the Tools view. @param {import('../context.js').ViewContext} ctx */
export function toolsButton(ctx) {
  const list = choicesNow();
  const names = list.map((c) => c.label).join(', ');
  return h('button', {
    type: 'button', class: 'sb-tools', id: 'sb-tools', title: `Your tools: ${names} (${ctx.mod}+Shift+O)`, 'aria-label': `Your tools: ${names}`, onclick: () => ctx.setView('tools'),
  }, ...[...new Set(list.map((c) => c.provider))].map(plainBadge), 'Tools');
}

/** @param {import('../context.js').ViewContext} ctx @param {{welcome?: boolean}} [o] welcome: the "Add a tool" form starts closed */
export function toolsList(ctx, o = {}) {
  const rows = h('div', { class: 'tl-rows' });
  const name = /** @type {HTMLInputElement} */ (h('input', { class: 'input', id: 'tl-name', placeholder: 'Name, e.g. Gemini', maxlength: '40', autocomplete: 'off', 'aria-label': 'Name' }));
  const command = /** @type {HTMLInputElement} */ (h('input', { class: 'input', id: 'tl-command', placeholder: 'Command, e.g. gemini', maxlength: '500', autocomplete: 'off', spellcheck: 'false', 'aria-label': 'Command' }));
  const err = h('div', { class: 'form-error', role: 'alert' });
  const form = /** @type {HTMLFormElement} */ (h('form', { class: 'tl-form', hidden: Boolean(o.welcome) },
    h('div', { class: 'tl-fields' }, name, command, h('button', { type: 'submit', class: 'btn', id: 'tl-add' }, icon('plus'), 'Add tool')), err));
  const open = h('button', { type: 'button', class: 'btn ghost small', id: 'tl-open', hidden: !o.welcome, onclick: () => { form.hidden = false; open.hidden = true; name.focus(); } }, icon('plus'), 'Add another tool');
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const r = addTool(getCurrentSettings().customTools, name.value, command.value);
    err.textContent = r.error || '';
    if (!r.list) { (name.value.trim() ? command : name).focus(); return; }
    await save(ctx, { customTools: r.list });
    name.value = '';
    command.value = '';
    name.focus();
    checkTools(ctx);
  });

  const help = (/** @type {{text: string, command: string}} */ x) => h('div', { class: 'tl-help' }, h('span', null, x.text),
    h('div', { class: 'tl-cmd' }, h('code', null, x.command),
      h('button', { type: 'button', class: 'btn small', onclick: () => navigator.clipboard.writeText(x.command).then(() => ctx.toast('Copied'), () => ctx.toast('Could not copy', 'error')) }, 'Copy'),
      h('button', { type: 'button', class: 'btn small tl-again', onclick: () => checkTools(ctx, true) }, 'Check again')));

  /** @param {{provider: string, title: string, sub: string, status: ReturnType<typeof toolStatus>, lead: Node, end?: Node, on: boolean}} r */
  const row = (r) => h('div', { class: `tl-row${r.on ? ' on' : ''}`, dataset: { tool: r.title } },
    h('label', { class: 'tl-main' }, r.lead, plainBadge(r.provider), h('span', { class: 'tl-text' }, h('span', { class: 'tl-name' }, r.title), h('span', { class: 'tl-sub' }, r.sub))),
    h('span', { class: `tl-status ${r.status.level}` }, r.status.text), r.end || null, r.status.help && r.on ? help(r.status.help) : null);

  const render = () => {
    const s = getCurrentSettings();
    const marks = marksOf(s.tools, check) || { claude: false, codex: false, custom: false };
    const focus = /** @type {HTMLElement|null} */ (document.activeElement);
    const back = focus && rows.contains(focus) ? focus.dataset.mark : '';
    mount(rows, ...PROVIDERS.map((p) => {
      const id = /** @type {'claude'|'codex'|'custom'} */ (p.id);
      const box = /** @type {HTMLInputElement} */ (h('input', { type: 'checkbox', checked: marks[id], dataset: { mark: id } }));
      box.addEventListener('change', async () => { await save(ctx, { tools: { ...marks, [id]: box.checked } }); changed(); ctx.render(); });
      return row({
        provider: id, title: p.label, sub: SUB[id], lead: box, on: marks[id],
        status: id === 'custom' ? { text: 'Optional', level: 'none' } : toolStatus(id, check, { checking, platform: ctx.platform }),
      });
    }), ...s.customTools.map((t) => row({
      provider: 'custom', title: t.name, sub: t.command, lead: h('span', { class: 'tl-own' }), on: true, status: toolStatus(t.command, check, { checking, custom: true }),
      end: h('button', { type: 'button', class: 'btn ghost small tl-remove', 'aria-label': `Remove ${t.name}`, onclick: async () => {
        await save(ctx, { customTools: getCurrentSettings().customTools.filter((x) => x.id !== t.id) });
        changed();
        ctx.render();
      } }, 'Remove'),
    })));
    const again = back && /** @type {HTMLElement|null} */ (rows.querySelector(`[data-mark="${back}"]`));
    if (again) again.focus();
  };
  const el = h('div', { class: 'tools-list' }, rows, open, form);
  let shown = false;
  const onChange = () => {
    if (el.isConnected) shown = true;
    else if (shown && o.welcome) { window.removeEventListener('cc:tools', onChange); return; } // the welcome screen is gone
    render();
  };
  window.addEventListener('cc:tools', onChange);
  render();
  return el;
}
