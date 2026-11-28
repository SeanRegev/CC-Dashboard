// @ts-check
/**
 * The View menu button of the top bar: shows the current view's name ("Grid ▾"); opens a list of every view with
 * its shortcut, the current one checked. Keyboard: Enter / Space / ArrowDown open; arrows, Home, End move;
 * Enter / Space pick; Esc closes and focus returns to the button. Owner: M5 track F.
 */
import { h } from '../dom.js';
import { viewMenuItems, viewButtonLabel, menuIndexForKey } from './view-menu-logic.js';

/** @type {{close: (focusBack: boolean) => void}|null} */
let openMenu = null;

/**
 * @param {{names: string[], labels: Record<string, [string, string]>, current: string, needs: number, mod: string, pick: (name: string) => void}} o
 * @returns {HTMLElement}
 */
export function viewMenuButton(o) {
  const btn = h('button', {
    type: 'button', class: 'view-btn', id: 'view-btn', 'aria-haspopup': 'menu', 'aria-expanded': String(!!openMenu),
    title: 'Switch view', dataset: { view: o.current },
  }, h('span', { class: 'view-btn-label' }, viewButtonLabel(o.labels, o.current)), h('span', { class: 'view-btn-caret', 'aria-hidden': 'true' }, '▾'));
  btn.addEventListener('click', () => { if (openMenu) openMenu.close(true); else open(btn, o); });
  btn.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown' && !openMenu) { e.preventDefault(); e.stopPropagation(); open(btn, o); }
  });
  return btn;
}

/** @param {HTMLElement} btn @param {Parameters<typeof viewMenuButton>[0]} o */
function open(btn, o) {
  const items = viewMenuItems(o.names, o.labels, o.current, o.needs);
  const menu = h('div', { class: 'view-menu', role: 'menu', 'aria-label': 'Views' },
    ...items.map((it) => h('button', {
      type: 'button', class: `view-item${it.checked ? ' on' : ''}`, role: 'menuitemradio', 'aria-checked': String(it.checked), tabindex: '-1',
      dataset: { view: it.name }, onclick: () => { close(false); o.pick(it.name); },
    },
    h('span', { class: 'view-check', 'aria-hidden': 'true' }, it.checked ? '✓' : ''),
    h('span', { class: 'view-name' }, it.label),
    it.count ? h('span', { class: 'count' }, String(it.count)) : null,
    h('span', { class: 'view-key' }, `${o.mod}+Shift+${it.key}`))));
  const r = btn.getBoundingClientRect();
  menu.style.top = `${Math.round(r.bottom + 4)}px`;
  menu.style.right = `${Math.max(8, Math.round(window.innerWidth - r.right))}px`;
  const els = /** @type {HTMLElement[]} */ ([...menu.querySelectorAll('.view-item')]);
  const focusAt = (/** @type {number} */ i) => { if (els[i]) els[i].focus(); };

  /** The top bar re-renders often, so the button is looked up again here. @param {boolean} focusBack */
  function close(focusBack) {
    document.removeEventListener('mousedown', away, true);
    document.removeEventListener('keydown', key, true);
    window.removeEventListener('blur', onBlur);
    menu.remove();
    openMenu = null;
    const b = document.getElementById('view-btn');
    if (b) b.setAttribute('aria-expanded', 'false');
    if (focusBack && b) b.focus();
  }
  /** @param {MouseEvent} e */
  function away(e) {
    const b = document.getElementById('view-btn');
    if (!menu.contains(/** @type {Node} */ (e.target)) && !(b && b.contains(/** @type {Node} */ (e.target)))) close(false);
  }
  function onBlur() { close(false); }
  /** @param {KeyboardEvent} e */
  function key(e) {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(true); return; }
    if (e.key === 'Tab') { close(false); return; }
    const i = els.indexOf(/** @type {HTMLElement} */ (document.activeElement));
    const next = menuIndexForKey(i, e.key, els.length);
    if (next >= 0) { e.preventDefault(); e.stopPropagation(); focusAt(next); return; }
    if (e.key === ' ' && i >= 0) { e.preventDefault(); e.stopPropagation(); els[i].click(); }
  }
  document.addEventListener('mousedown', away, true);
  document.addEventListener('keydown', key, true);
  window.addEventListener('blur', onBlur);
  document.body.append(menu);
  btn.setAttribute('aria-expanded', 'true');
  openMenu = { close };
  const cur = items.findIndex((it) => it.checked);
  focusAt(cur >= 0 ? cur : 0);
}
