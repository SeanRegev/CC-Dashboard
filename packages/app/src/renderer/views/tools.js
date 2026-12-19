// @ts-check
/** The Tools view (Ctrl+Shift+O): the tools you have, their status, and a form to add your own. */
import { h } from '../dom.js';
import { checkTools, toolsList } from '../components/tools.js';

/** @param {import('../context.js').ViewContext} ctx @returns {import('../context.js').View} */
export function createToolsView(ctx) {
  const el = h('div', { class: 'view view-tools' }, h('div', { class: 'tools-page' },
    h('div', { class: 'tools-head' },
      h('div', null, h('h2', null, 'Tools'), h('p', null, 'Mark the tools you use. New agent offers these, and the top bar shows their plans.')),
      h('button', { type: 'button', class: 'btn', id: 'tools-check', onclick: () => checkTools(ctx, true) }, 'Check again')),
    toolsList(ctx),
    h('p', { class: 'hint' }, 'Your own tools run in a terminal tab. Allow buttons and usage are for Claude and Codex only. Helmio never installs or removes a program.')));
  return { el, update() {}, show() { checkTools(ctx); } };
}
