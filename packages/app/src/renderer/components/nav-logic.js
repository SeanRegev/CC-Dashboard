// @ts-check
/** Pure helpers of the page row (sidebar) and the layout buttons (top bar). No DOM. */

/** The three ways to look at the agents; everything else is a page of its own. */
export const LAYOUTS = Object.freeze(['terminals', 'grid', 'board']);

/** Icon of each page and layout (dom.js ICONS). @type {Record<string, string>} */
export const VIEW_ICONS = Object.freeze({
  agents: 'terminal', inbox: 'inbox', tasks: 'tasks', library: 'library', tools: 'tools', dashboards: 'usage', terminals: 'pane', grid: 'grid', board: 'board',
});

/**
 * The pages: Agents (opens the layout used last) and every view that is not a layout. The Inbox carries how many agents need you.
 * @param {string[]} names @param {Record<string, [string, string]>} labels name -> [label, shortcut letter]
 * @param {string} current @param {number} needs @param {string} lastLayout
 * @returns {Array<{id:string, view:string, label:string, key:string, on:boolean, count:number}>}
 */
export function pageItems(names, labels, current, needs, lastLayout) {
  return [
    { id: 'agents', view: lastLayout, label: 'Agents', key: labels[lastLayout][1], on: LAYOUTS.includes(current), count: 0 },
    ...names.filter((n) => !LAYOUTS.includes(n) && labels[n]).map((n) => ({
      id: n, view: n, label: labels[n][0], key: labels[n][1], on: n === current, count: n === 'inbox' ? needs : 0,
    })),
  ];
}
