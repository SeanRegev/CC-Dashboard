// @ts-check
/** Where you are: the pages as a row of icons in the sidebar, and the layout of the agents as buttons in the top bar. */
import { h, icon } from '../dom.js';
import { LAYOUTS, VIEW_ICONS, pageItems } from './nav-logic.js';

/**
 * @typedef {{names: string[], labels: Record<string, [string, string]>, current: string, lastLayout: string, needs: number, mod: string, pick: (name: string) => void}} NavState
 */

/** The page row. The current page shows its name; the others have it as a tooltip. @param {NavState} o */
export function pageNav(o) {
  return h('nav', { class: 'page-nav', id: 'page-nav', 'aria-label': 'Pages' },
    pageItems(o.names, o.labels, o.current, o.needs, o.lastLayout).map((p) => h('button', {
      type: 'button', class: `page-btn${p.on ? ' on' : ''}`, id: `page-${p.id}`, dataset: { page: p.id },
      title: `${p.label}${p.count ? `: ${p.count} need${p.count === 1 ? 's' : ''} you` : ''} (${o.mod}+Shift+${p.key})`,
      'aria-label': p.count ? `${p.label}, ${p.count} need you` : p.label, 'aria-current': p.on ? 'page' : undefined,
      onclick: () => o.pick(p.view),
    }, icon(VIEW_ICONS[p.id]), p.on ? h('span', { class: 'page-label' }, p.label) : null, p.count ? h('span', { class: 'page-dot', 'aria-hidden': 'true' }) : null)));
}

/** Terminals / Grid / Board. @param {NavState} o */
export function layoutSwitch(o) {
  return h('div', { class: 'layout-switch', id: 'layout-switch', role: 'group', 'aria-label': 'Layout', dataset: { view: o.current } },
    LAYOUTS.map((name) => h('button', {
      type: 'button', class: `icon-btn layout-btn${o.current === name ? ' on' : ''}`, id: `layout-${name}`, dataset: { view: name },
      title: `${o.labels[name][0]} (${o.mod}+Shift+${o.labels[name][1]})`, 'aria-label': o.labels[name][0], 'aria-pressed': String(o.current === name),
      onclick: () => o.pick(name),
    }, icon(VIEW_ICONS[name]))));
}
