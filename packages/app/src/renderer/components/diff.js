// @ts-check
/**
 * A simple per-file diff viewer (worktree.diff): a stat list on top, then one collapsible block per file with
 * added / removed lines coloured. Big patches are capped: 2000 lines in all, 300 per file until "Show more".
 */
import { h } from '../dom.js';
import { parsePatch } from './task-logic.js';

const FILE_LINES = 300;

/** @param {{kind: string, text: string}[]} lines @param {number} from @param {number} to */
function lineRows(lines, from, to) {
  return lines.slice(from, to).map((l) => h('div', { class: `diff-line diff-${l.kind}` },
    h('span', { class: 'diff-sign', 'aria-hidden': 'true' }, l.kind === 'add' ? '+' : l.kind === 'del' ? '−' : ' '),
    h('span', { class: 'diff-text' }, l.text || ' ')));
}

/** @param {{file: string, added: number, removed: number, lines: any[]}} f @param {boolean} open */
function fileBlock(f, open) {
  const body = h('div', { class: 'diff-body' });
  const fill = () => {
    body.replaceChildren(...lineRows(f.lines, 0, FILE_LINES));
    if (f.lines.length > FILE_LINES) {
      const more = h('button', { type: 'button', class: 'btn small ghost diff-more', onclick: () => {
        more.remove();
        body.append(...lineRows(f.lines, FILE_LINES, f.lines.length));
      } }, `Show ${f.lines.length - FILE_LINES} more lines`);
      body.append(more);
    }
  };
  const det = /** @type {HTMLDetailsElement} */ (h('details', { class: 'diff-file', dataset: { file: f.file }, open },
    h('summary', null, h('span', { class: 'diff-name' }, f.file), h('span', { class: 'diff-count' }, h('span', { class: 'add' }, `+${f.added}`), ' ', h('span', { class: 'del' }, `−${f.removed}`))),
    body));
  let filled = false;
  const ensure = () => { if (!filled) { filled = true; fill(); } };
  if (open) ensure();
  det.addEventListener('toggle', () => { if (det.open) ensure(); });
  return det;
}

/**
 * @param {{stat?: Array<{file: string, added: number, removed: number}>, patch?: string, truncated?: boolean}} d  worktree.diff result
 * @returns {HTMLElement}
 */
export function renderDiff(d) {
  const parsed = parsePatch(d.patch || '');
  const stat = d.stat && d.stat.length ? d.stat : parsed.files.map((f) => ({ file: f.file, added: f.added, removed: f.removed }));
  const added = stat.reduce((n, s) => n + s.added, 0);
  const removed = stat.reduce((n, s) => n + s.removed, 0);
  const head = h('div', { class: 'diff-stat', dataset: { files: String(stat.length) } },
    h('strong', null, `${stat.length} file${stat.length === 1 ? '' : 's'} changed`), ' ',
    h('span', { class: 'add' }, `+${added}`), ' ', h('span', { class: 'del' }, `−${removed}`));
  const blocks = parsed.files.map((f, i) => fileBlock(f, parsed.files.length <= 3 && i < 3));
  const note = d.truncated || parsed.truncated ? h('div', { class: 'diff-note' }, 'The patch is large: only the first part is shown.') : null;
  return h('div', { class: 'diff-view' }, head, blocks.length ? blocks : h('div', { class: 'muted' }, 'No changes to show.'), note);
}
