// @ts-check
/**
 * Review panel (M5 track E): a task's verdict, the reviewer's notes, the test result, the diff, and the buttons
 * Merge (merge / squash), Retry (optional notes), Discard. Opened from a task card in Review, Ready or Failed.
 */
import { h, icon } from '../dom.js';
import { openModal } from '../dialogs.js';
import { renderDiff } from './diff.js';
import { diamond } from './task-badges.js';
import { lastLines, taskStateText } from './task-logic.js';

/** Plain text for an error from the core, with a hint for the ones the user can fix. @param {any} e */
export function mergeErrorText(e) {
  const msg = (e && e.message) || 'The merge failed';
  if (e && e.code === 'conflict') return `Merge conflict: nothing was changed. ${msg}. Use Retry so the agent can resolve it, or merge by hand.`;
  if (e && e.code === 'dirty') return `The space folder has uncommitted changes. Commit or stash them, then merge again. ${msg}`;
  if (e && e.code === 'not_ready') return `This task is not ready to merge. ${msg}`;
  return msg;
}

/** @param {any} review @param {string} [error] */
function verdictBlock(review, error) {
  if (!review) return h('div', { class: 'tr-block muted' }, error ? `No review: ${error}` : 'No review yet.');
  const pass = review.verdict === 'pass';
  const t = review.tests;
  return h('div', { class: 'tr-block' },
    h('div', { class: 'tr-row' }, h('span', { class: `verdict ${pass ? 'pass' : 'fail'}`, dataset: { verdict: review.verdict } }, pass ? 'Review: pass' : 'Review: fail')),
    review.notes ? h('div', { class: 'tr-notes', dataset: { part: 'notes' } }, review.notes) : null,
    t ? h('div', { class: 'tr-tests', dataset: { part: 'tests' } },
      h('div', { class: 'tr-row' }, h('span', { class: `verdict ${t.code === 0 ? 'pass' : 'fail'}` }, t.code === 0 ? 'Tests passed' : `Tests failed (exit ${t.code})`), h('code', { class: 'tr-cmd' }, t.command)),
      t.tail ? h('pre', { class: 'tr-tail' }, lastLines(t.tail)) : null)
      : h('div', { class: 'hint' }, 'No test command ran (set one in the space settings).'));
}

/**
 * @param {import('../context.js').ViewContext} ctx @param {string} taskId
 */
export function openReviewPanel(ctx, taskId) {
  const task = ctx.tasks().find((t) => t.id === taskId);
  if (!task) return undefined;
  const diffHost = h('div', { class: 'tr-diff', dataset: { part: 'diff' } }, h('div', { class: 'muted' }, 'Loading the diff…'));
  const err = h('div', { class: 'form-error tr-error', role: 'alert' });
  let strategy = 'merge';
  const strat = h('div', { class: 'seg-mini tr-strategy', role: 'group', 'aria-label': 'How to merge' },
    ...[['merge', 'Merge commit'], ['squash', 'Squash']].map(([v, label]) => {
      const b = h('button', { type: 'button', class: v === strategy ? 'on' : '', dataset: { strategy: v }, 'aria-pressed': String(v === strategy), onclick: () => {
        strategy = v;
        strat.querySelectorAll('button').forEach((x) => { const on = x === b; x.classList.toggle('on', on); x.setAttribute('aria-pressed', String(on)); });
      } }, label);
      return b;
    }));
  const notes = /** @type {HTMLTextAreaElement} */ (h('textarea', { class: 'input tr-retry-notes', rows: '2', placeholder: 'Notes for the agent (optional; default: the review notes)', hidden: true }));
  const ready = task.state === 'ready';
  const canRetry = task.state === 'failed' || ready;

  /** @param {() => Promise<any>} fn @param {HTMLButtonElement[]} btns */
  const run = async (fn, btns) => {
    err.textContent = '';
    btns.forEach((b) => { b.disabled = true; });
    try { await fn(); close(); } catch (e) { err.textContent = mergeErrorText(e); btns.forEach((b) => { b.disabled = false; }); const first = btns.find((x) => !x.disabled && x.id === 'tr-merge') || btns.find((x) => !x.disabled); if (first) first.focus(); }
  };
  const mergeBtn = /** @type {HTMLButtonElement} */ (h('button', { type: 'button', class: 'btn primary', id: 'tr-merge', disabled: !ready, title: ready ? 'Merge the branch into the space\'s branch' : 'Only a ready task can be merged' }, 'Merge'));
  const retryBtn = /** @type {HTMLButtonElement} */ (h('button', { type: 'button', class: 'btn', id: 'tr-retry', disabled: !canRetry }, 'Retry'));
  const discardBtn = /** @type {HTMLButtonElement} */ (h('button', { type: 'button', class: 'btn danger-outline', id: 'tr-discard' }, 'Discard'));
  const all = [mergeBtn, retryBtn, discardBtn];
  mergeBtn.addEventListener('click', () => run(() => ctx.client.call('tasks.merge', { id: task.id, strategy }), all));
  retryBtn.addEventListener('click', () => {
    if (notes.hidden) { notes.hidden = false; notes.focus(); retryBtn.textContent = 'Send retry'; return; }
    run(() => ctx.client.call('tasks.retry', { id: task.id, ...(notes.value.trim() ? { notes: notes.value.trim() } : {}) }), all);
  });
  discardBtn.addEventListener('click', () => {
    if (discardBtn.dataset.confirm !== '1') { discardBtn.dataset.confirm = '1'; discardBtn.textContent = 'Discard the work?'; return; }
    run(async () => {
      if (task.agentId) await ctx.client.call('worktree.discard', { agentId: task.agentId });
      await ctx.client.call('tasks.cancel', { id: task.id }).catch(() => {});
    }, all);
  });

  const card = h('div', { class: 'modal review-modal', role: 'dialog', 'aria-label': 'Review', dataset: { task: task.id, state: task.state } },
    h('div', { class: 'modal-head' },
      h('span', { class: 'modal-icon' }, icon('bolt')),
      h('div', null, h('div', { class: 'modal-title' }, diamond(task.difficulty), ' ', task.title), h('div', { class: 'modal-sub' }, `${taskStateText(task)}${task.attempts > 1 ? ` · attempt ${task.attempts}` : ''}`)),
      h('button', { type: 'button', class: 'icon-btn modal-x', title: 'Close (Esc)', onclick: () => close() }, icon('close'))),
    h('div', { class: 'modal-body review-body' },
      task.summary ? h('div', { class: 'tr-summary' }, task.summary) : null,
      verdictBlock(task.review, task.error),
      task.error && task.review ? h('div', { class: 'form-error' }, task.error) : null,
      diffHost, err),
    h('div', { class: 'modal-foot tr-foot' },
      ready ? strat : null, h('span', { class: 'grow' }), notes, discardBtn, retryBtn, mergeBtn));
  const close = openModal('task-review', card);
  if (task.agentId) {
    ctx.client.call('worktree.diff', { agentId: task.agentId }).then(
      (/** @type {any} */ d) => { diffHost.replaceChildren(renderDiff(d || {})); },
      (/** @type {any} */ e) => { diffHost.replaceChildren(h('div', { class: 'muted' }, `No diff: ${(e && e.message) || 'unavailable'}`)); });
  } else diffHost.replaceChildren(h('div', { class: 'muted' }, 'This task has no worktree, so there is no diff.'));
  (ready ? mergeBtn : canRetry ? retryBtn : discardBtn).focus();
  return close;
}
