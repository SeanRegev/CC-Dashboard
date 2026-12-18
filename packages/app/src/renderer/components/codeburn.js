// @ts-check
/**
 * CodeBurn suggestions pop-up. Once after the first connection the app asks the core (in the background) for
 * CodeBurn's optimization suggestions; if there are any, a small card appears in the bottom-right corner of the
 * main screen with the top 3 and an "N more" toggle. It is not a modal: no backdrop, it never takes focus, and it
 * waits until no dialog is open. Per suggestion: "Let Claude do it" (starts an agent that checks it and asks before
 * each change), "Not now" (until the next daily run), "Don't show again". X or Escape (while focus is in the card)
 * counts as "Not now" for every suggestion.
 *
 *   createCodeburnPopup(ctx)  -> { start(hello), update() }   start: once per app run, from the core's "ready"
 */
import { h, icon } from '../dom.js';
import { isModalOpen } from '../dialogs.js';
import { cleanList, split, agentName, buildPrompt, savingsText, maybeStarted } from './codeburn-logic.js';

/** The first core version that has codeburn.suggestions (protocol v7). */
const MIN_PROTOCOL = 7;
const ASK_TIMEOUT_MS = 90_000; // the core may run codeburn first (about 10 s, at most 60 s)
const WAIT_MS = 400;
const SEV_LABEL = /** @type {Record<string, string>} */ ({ high: 'High', medium: 'Medium', low: 'Low' });

/** @param {import('../context.js').ViewContext} ctx */
export function createCodeburnPopup(ctx) {
  let started = false;
  /** @type {import('./codeburn-logic.js').Suggestion[]} */
  let list = [];
  let shown = false;
  let expanded = false;
  let drawnCanStart = false;
  const canStartNow = () => !!ctx.state().currentSpace;
  /** @type {Set<string>} suggestions whose agent is being started */
  const busy = new Set();
  /** @type {any} */
  let waitTimer = null;
  /** @type {HTMLElement|null} */
  let el = null;

  /** Settings → "Show CodeBurn suggestions" (read from the main process; no bridge = on, like a test without one). */
  async function enabled() {
    const b = /** @type {any} */ (ctx.bridge);
    if (!b || typeof b.getSettings !== 'function') return true;
    try { const s = await b.getSettings(); return !s || s.showCodeburnSuggestions !== false; } catch { return true; }
  }

  /** @param {any} hello the core's answer to hello */
  async function start(hello) {
    if (started) return;
    started = true;
    if (hello && typeof hello.protocol === 'number' && hello.protocol < MIN_PROTOCOL) return; // an older core: nothing to ask
    if (!(await enabled())) return;
    let answer;
    try { answer = await ctx.client.call('codeburn.suggestions', {}, { timeout: ASK_TIMEOUT_MS }); } catch { return; } // old core, no codeburn, a timeout: nothing
    list = cleanList(answer);
    if (list.length) waitForQuiet();
  }

  /** Show the card as soon as no dialog is open (checked every WAIT_MS; closing a dialog sends no event). */
  function waitForQuiet() {
    if (waitTimer || shown) return;
    const tick = () => {
      if (!list.length) { clearInterval(waitTimer); waitTimer = null; return; }
      if (isModalOpen()) return;
      clearInterval(waitTimer); waitTimer = null;
      shown = true;
      draw();
    };
    waitTimer = setInterval(tick, WAIT_MS);
    tick();
  }

  /** Called on every render of the app: redraw only when a space appeared or went, or a click could land on a button being replaced. */
  function update() { if (shown && canStartNow() !== drawnCanStart) draw(); }

  /** Hide the card for good (this run). */
  function hide() {
    shown = false;
    if (el) { el.remove(); el = null; }
  }

  /** @param {import('./codeburn-logic.js').Suggestion} s @param {boolean} forever */
  function dismiss(s, forever) {
    list = list.filter((x) => x.id !== s.id);
    ctx.client.call('codeburn.dismiss', { id: s.id, forever }).catch(() => {});
    if (!list.length) hide(); else draw();
  }

  /** X or Escape: "Not now" for every suggestion, also the ones behind "N more". */
  function closeAll() {
    for (const s of list) ctx.client.call('codeburn.dismiss', { id: s.id, forever: false }).catch(() => {});
    list = [];
    hide();
  }

  /** @param {import('./codeburn-logic.js').Suggestion} s */
  async function letClaude(s) {
    const spaceId = ctx.state().currentSpace;
    if (!spaceId || busy.has(s.id)) return;
    busy.add(s.id); draw();
    try {
      // Default permission mode: Claude asks before each change. Sonnet is plenty for carrying out a small change.
      await ctx.createAgent({ spaceId, name: agentName(s), prompt: buildPrompt(s), model: 'sonnet', mode: 'default' });
    } catch (e) {
      busy.delete(s.id);
      if (maybeStarted(e)) {
        ctx.toast('The agent is taking long to start. Look for it in the side panel.');
        dismiss(s, false);
        return;
      }
      ctx.toast(`Could not start the agent: ${/** @type {any} */ (e).message}`, 'error');
      draw();
      return;
    }
    busy.delete(s.id);
    dismiss(s, false); // started: hide it like "Not now"
  }

  /** @param {import('./codeburn-logic.js').Suggestion} s @param {boolean} canStart */
  function item(s, canStart) {
    const working = busy.has(s.id);
    const save = savingsText(s);
    return h('article', { class: 'cb-item', dataset: { id: s.id, severity: s.severity }, 'aria-label': s.title },
      h('div', { class: 'cb-title' }, h('span', { class: `cb-sev ${s.severity}`, title: `${SEV_LABEL[s.severity] || 'Low'} impact` }, SEV_LABEL[s.severity] || 'Low'), h('span', { class: 'cb-name' }, s.title)),
      s.explanation ? h('p', { class: 'cb-why', title: s.explanation }, s.explanation) : null,
      save ? h('div', { class: 'cb-save' }, save) : null,
      h('div', { class: 'cb-actions' },
        h('button', { type: 'button', class: 'btn small primary', dataset: { act: 'do' }, disabled: working || !canStart, title: canStart ? 'Starts an agent that checks this first and asks before each change' : 'Add a space first', onclick: () => { letClaude(s); } }, working ? 'Starting…' : 'Let Claude do it'),
        h('button', { type: 'button', class: 'btn small ghost', dataset: { act: 'later' }, disabled: working, onclick: () => dismiss(s, false) }, 'Not now'),
        h('button', { type: 'button', class: 'btn small ghost', dataset: { act: 'never' }, disabled: working, onclick: () => dismiss(s, true) }, "Don't show again")),
      canStart ? null : h('div', { class: 'cb-note', role: 'note' }, 'Add a space first (the agent works in a space folder).'));
  }

  function draw() {
    if (!list.length) { hide(); return; }
    const active = /** @type {HTMLElement|null} */ (el && el.contains(document.activeElement) ? document.activeElement : null);
    const focusAct = active && active.dataset.act;
    const focusItem = /** @type {HTMLElement|null} */ (active && active.closest('.cb-item'));
    const canStart = drawnCanStart = canStartNow();
    const { top, rest } = split(list);
    const visible = expanded ? list : top;
    if (!el) {
      el = h('section', { class: 'cb-pop', role: 'region', 'aria-label': 'CodeBurn suggestions', dataset: { testid: 'codeburn-popup' } });
      el.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeAll(); } });
      document.body.append(el);
    }
    const n = list.length;
    el.replaceChildren(
      h('div', { class: 'cb-head' },
        h('span', { class: 'cb-icon' }, icon('bolt')),
        h('div', { class: 'cb-head-text' },
          h('div', { class: 'cb-head-title' }, n === 1 ? 'CodeBurn has a suggestion' : `CodeBurn has ${n} suggestions`),
          h('div', { class: 'cb-head-sub' }, 'Ways to spend fewer tokens, from your last 30 days')),
        h('button', { type: 'button', class: 'icon-btn small', dataset: { act: 'close' }, title: 'Close: "Not now" for these (Esc)', 'aria-label': 'Close, not now', onclick: closeAll }, icon('close'))),
      h('div', { class: 'cb-list' }, visible.map((s) => item(s, canStart))),
      rest.length ? h('button', { type: 'button', class: 'btn small ghost cb-more', dataset: { act: 'more' }, 'aria-expanded': String(expanded), onclick: () => { expanded = !expanded; draw(); } }, expanded ? 'Show fewer' : `${rest.length} more`) : null,
      h('div', { class: 'cb-foot' }, 'Savings are estimates. Nothing changes until you press "Let Claude do it", and Claude asks before each change.'));
    // Focus goes back to the same button of the same suggestion, never to another one (Enter would start the wrong agent).
    if (focusAct) {
      const from = focusItem ? [...el.querySelectorAll('.cb-item')].find((n) => /** @type {HTMLElement} */ (n).dataset.id === focusItem.dataset.id) : el;
      const again = /** @type {HTMLElement|null} */ (from && from.querySelector(`[data-act="${focusAct}"]`));
      (again || /** @type {HTMLElement} */ (el.querySelector('[data-act="close"]'))).focus();
    }
  }

  return { start, update };
}
