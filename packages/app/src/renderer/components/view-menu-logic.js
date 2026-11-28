// @ts-check
/**
 * Pure helpers of the View menu (top bar). No DOM. Owner: M5 track F.
 */

/**
 * The menu entries, in the order of `names`. 'usage' is not a view any more (it is a Dashboards section), so a
 * stale name is skipped. The Inbox carries the number of agents that need you.
 * @param {string[]} names @param {Record<string, [string, string]>} labels name -> [label, shortcut letter]
 * @param {string} current @param {number} needs
 * @returns {Array<{name:string, label:string, key:string, checked:boolean, count:number}>}
 */
export function viewMenuItems(names, labels, current, needs) {
  return names.filter((n) => n !== 'usage' && labels[n]).map((name) => ({
    name, label: labels[name][0], key: labels[name][1], checked: name === current, count: name === 'inbox' ? needs : 0,
  }));
}

/** Label of the button: the current view's name ("Grid"). @param {Record<string, [string, string]>} labels @param {string} current */
export function viewButtonLabel(labels, current) {
  return labels[current] ? labels[current][0] : 'View';
}

/**
 * Next focused index for a key inside the menu, or -1 when the key does not move focus.
 * @param {number} index current (-1 = none) @param {string} key @param {number} count
 */
export function menuIndexForKey(index, key, count) {
  if (count <= 0) return -1;
  if (key === 'ArrowDown') return index < 0 ? 0 : (index + 1) % count;
  if (key === 'ArrowUp') return index < 0 ? count - 1 : (index - 1 + count) % count;
  if (key === 'Home') return 0;
  if (key === 'End') return count - 1;
  return -1;
}
