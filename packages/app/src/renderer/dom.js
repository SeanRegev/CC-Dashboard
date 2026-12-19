// @ts-check
/** Tiny DOM helpers. No framework. */

/**
 * h('div', { class: 'x', onclick: fn, dataset: { id } }, 'text', child)
 * @param {string} tag
 * @param {Record<string, any>|null} [props]
 * @param {...(Node|string|number|null|undefined|false|Array<Node|string|null|undefined|false>)} children
 * @returns {HTMLElement}
 */
export function h(tag, props, ...children) {
  const el = document.createElement(tag);
  if (props) {
    for (const [k, v] of Object.entries(props)) {
      if (v === undefined || v === null || v === false) continue;
      if (k === 'class') el.className = String(v);
      else if (k === 'dataset') Object.assign(el.dataset, v);
      else if (k === 'style' && typeof v === 'object') {
        for (const [p, val] of Object.entries(v)) {
          if (p.startsWith('--')) el.style.setProperty(p, String(val));
          else /** @type {any} */ (el.style)[p] = val;
        }
      }
      else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
      else if (v === true) el.setAttribute(k, '');
      else el.setAttribute(k, String(v));
    }
  }
  append(el, children);
  return el;
}

/** @param {Element} el @param {any[]} children */
function append(el, children) {
  for (const c of children) {
    if (c === null || c === undefined || c === false) continue;
    if (Array.isArray(c)) append(el, c);
    else el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
}

/** Replace all children. @param {Element} el @param {...any} children */
export function mount(el, ...children) {
  el.replaceChildren();
  append(el, children);
}

/** Inline SVG icons (stroke = currentColor), 16px grid. */
export const ICONS = {
  plus: '<path d="M8 3.5v9M3.5 8h9"/>',
  close: '<path d="M4.5 4.5l7 7M11.5 4.5l-7 7"/>',
  split: '<rect x="2.5" y="3" width="11" height="10" rx="2"/><path d="M8 3v10"/>',
  unsplit: '<rect x="2.5" y="3" width="11" height="10" rx="2"/>',
  search: '<circle cx="7" cy="7" r="4.2"/><path d="M10.2 10.2l3.3 3.3"/>',
  folder: '<path d="M2.5 5a1.5 1.5 0 0 1 1.5-1.5h2.6l1.5 1.6H12A1.5 1.5 0 0 1 13.5 6.6v4.9A1.5 1.5 0 0 1 12 13H4a1.5 1.5 0 0 1-1.5-1.5z"/>',
  stop: '<rect x="4.5" y="4.5" width="7" height="7" rx="1.5"/>',
  play: '<path d="M5.5 4v8l6.5-4z"/>',
  bolt: '<path d="M9 2.5L4 9h3.5L7 13.5 12 7H8.5z"/>',
  terminal: '<rect x="2" y="3" width="12" height="10" rx="2"/><path d="M5 6.5l2 1.5-2 1.5M8.5 10h2.5"/>',
  keyboard: '<rect x="1.8" y="4" width="12.4" height="8" rx="1.6"/><path d="M4.5 6.5h.01M7 6.5h.01M9.5 6.5h.01M12 6.5h.01M5 9.5h6"/>',
  chevron: '<path d="M6 4l4 4-4 4"/>',
  // pages and layouts
  pane: '<rect x="2.5" y="3" width="11" height="10" rx="2"/>',
  grid: '<rect x="2.5" y="3" width="11" height="10" rx="2"/><path d="M8 3v10M2.5 8h11"/>',
  board: '<path d="M3.5 3v10M8 3v6M12.5 3v8"/>',
  inbox: '<path d="M2.5 9l1.8-5.5h7.4L13.5 9v3.5h-11z"/><path d="M2.5 9h3l1 1.5h3l1-1.500h3"/>',
  tasks: '<path d="M2.8 4.5l1.2 1.2 2-2.2M2.8 11l1.2 1.2 2-2.2M8.5 4.7h5M8.5 11.2h5"/>',
  library: '<path d="M3 3v10M6 3v10M9 3.3l3.5 9.500"/>',
  usage: '<path d="M3 13V8.5M8 13V3M13 13V6"/>',
  tools: '<rect x="2.5" y="2.5" width="4.5" height="4.5" rx="1"/><rect x="9" y="2.5" width="4.5" height="4.5" rx="1"/><rect x="2.5" y="9" width="4.5" height="4.5" rx="1"/><path d="M11.2 9v4.5M9 11.200h4.5"/>',
  expand: '<path d="M9.5 3H13v3.5M13 3L9 7M6.5 13H3V9.5M3 13l4-4"/>',
  // roles and subagent types
  crown: '<path d="M3 5.2l2.4 2.6L8 4l2.6 3.8L13 5.2l-.9 6.8H3.9z"/>',
  code: '<path d="M5.400 5l-3 3 3 3M10.600 5l3 3-3 3"/>',
  shield: '<path d="M8 2.400l4.800 1.700v3.700c0 2.900-2 4.900-4.800 5.900-2.800-1-4.800-3-4.800-5.900V4.100z"/><path d="M5.900 7.900l1.500 1.500 2.800-2.900"/>',
  flask: '<path d="M6.300 2.500h3.400M7 2.500v3.800l-3.600 5.900a.9.9 0 0 0 .8 1.300h7.600a.9.9 0 0 0 .8-1.300L9 6.300V2.500M5 10h6"/>',
  doc: '<path d="M4 2.500h5l3 3v8H4z"/><path d="M6 8h4M6 10.500h4"/>',
  bug: '<rect x="5" y="5.500" width="6" height="7.500" rx="3"/><path d="M6 5.500a2 2 0 0 1 4 0M5 8H2.500M13.500 8H11M5 11l-2 1.500M11 11l2 1.500M8 8v5"/>',
  pen: '<path d="M3 13l.7-3L10.500 3.200a1.400 1.400 0 0 1 2 0l.3.3a1.400 1.400 0 0 1 0 2L6 12.300z"/>',
  list: '<path d="M3 4h10M3 8h7M3 12h4"/>',
  bulb: '<path d="M6 11h4M6.500 13.500h3M5.800 9.200a3.800 3.800 0 1 1 4.400 0V11H5.800z"/>',
  outside: '<path d="M9 3h4v4M13 3L7.500 8.500M11 9.500V13H3V5h3.500"/>',
  warn: '<path d="M8 2.800l5.700 10H2.300z"/><path d="M8 6.500v3M8 11.200h.01"/>',
  // to pick from for a custom role (names of at most 8 letters: the core keeps no more)
  star: '<path d="M8 2.600l1.600 3.400 3.700.5-2.700 2.600.7 3.700L8 11l-3.300 1.800.7-3.700L2.700 6.500l3.700-.5z"/>',
  rocket: '<path d="M6 10L4.500 8.500C5.500 5 8.500 2.800 13 3c.2 4.500-2 7.500-5.500 8.500zM4.500 8.500H2.800l1.500-2.300M7.500 11.500v1.700l2.300-1.500M3 13l1.500-1.500"/>',
  flag: '<path d="M4 13.500v-11M4 3h8l-1.800 2.800L12 8.500H4"/>',
  lock: '<rect x="3.500" y="7" width="9" height="6.500" rx="1.500"/><path d="M5.500 7V5a2.500 2.500 0 0 1 5 0v2"/>',
  globe: '<circle cx="8" cy="8" r="5.500"/><path d="M2.500 8h11M8 2.500c3.200 3.300 3.200 7.700 0 11M8 2.500c-3.200 3.300-3.200 7.700 0 11"/>',
  box: '<path d="M8 2.500l5 2.700v5.600l-5 2.700-5-2.700V5.200zM3 5.200L8 8l5-2.800M8 8v5.500"/>',
};

/** @param {keyof typeof ICONS} name @param {string} [cls] */
export function icon(name, cls = '') {
  const span = document.createElement('span');
  span.className = `icon ${cls}`.trim();
  span.setAttribute('aria-hidden', 'true');
  span.innerHTML = `<svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">${ICONS[name]}</svg>`;
  return span;
}

/** Keyboard hint chip(s): kbd('Ctrl', 'K'). @param {...string} keys */
export function kbd(...keys) {
  return h('span', { class: 'kbd' }, ...keys.map((k) => h('kbd', null, k)));
}
