// @ts-check
/**
 * Session roles in the renderer: an exact copy of protocol.js ROLES (tests/unit/roles.test.js keeps
 * them equal), the line icon of each role and subagent type, and the role badge every view uses. The emoji field is
 * only kept for the protocol and is never shown; a custom role stores the name of its icon there. Owner: lead.
 */
import { h, icon } from './dom.js';

export const ROLES = Object.freeze([
  Object.freeze({ id: 'main', label: 'Main', emoji: '👑' }),
  Object.freeze({ id: 'worker', label: 'Worker', emoji: '🔧' }),
  Object.freeze({ id: 'reviewer', label: 'Reviewer', emoji: '🔍' }),
  Object.freeze({ id: 'research', label: 'Research', emoji: '🔭' }),
  Object.freeze({ id: 'tests', label: 'Tests', emoji: '🧪' }),
  Object.freeze({ id: 'docs', label: 'Docs', emoji: '📝' }),
  Object.freeze({ id: 'debug', label: 'Debug', emoji: '🐛' }),
  Object.freeze({ id: 'design', label: 'Design', emoji: '🎨' }),
]);

/** The agent's role, falling back to Worker for agents from an older core. @param {any} agent */
export function roleOf(agent) {
  const r = agent && agent.role;
  if (r && typeof r.id === 'string' && typeof r.label === 'string') return r;
  return ROLES[1];
}

/** @type {Record<string, Parameters<typeof icon>[0]>} */
const ROLE_ICONS = { main: 'crown', worker: 'code', reviewer: 'shield', research: 'search', tests: 'flask', docs: 'doc', debug: 'bug', design: 'pen' };
/** @type {Record<string, Parameters<typeof icon>[0]>} */
const TYPE_ICONS = { Explore: 'search', Plan: 'list', 'statusline-setup': 'terminal', 'claude-code-guide': 'doc', 'cc-advisor': 'bulb' };
/** What a custom role can pick. @type {readonly Parameters<typeof icon>[0][]} */
export const CUSTOM_ICONS = Object.freeze(['star', 'rocket', 'bolt', 'flag', 'lock', 'globe', 'box', 'usage']);

/** Icon name of a role. A custom role made before the icons has an emoji stored: it gets the star. @param {{id: string, emoji?: string}} role */
export function roleIcon(role) {
  return ROLE_ICONS[role.id] || CUSTOM_ICONS.find((n) => n === role.emoji) || 'star';
}

/** Icon name of a subagent type: Helmio's own (cc-tests, cc-worker-3) look like the role, unknown ones like a worker. @param {string} [type] */
export function typeIcon(type) {
  const m = /^cc-(.+?)(?:-\d+)?$/.exec(type || '');
  return TYPE_ICONS[type || ''] || (m && ROLE_ICONS[m[1]]) || 'code';
}

/** True for the space's Main session. @param {any} agent */
export const isMain = (agent) => roleOf(agent).id === 'main';

/**
 * The role: a line icon and its name. Colour comes from CSS (.role-<id>; custom roles use .role-custom).
 * @param {any} agent @param {{compact?: boolean}} [opts] compact: icon only (label in the tooltip)
 */
export function roleBadge(agent, opts = {}) {
  const r = roleOf(agent);
  const known = ROLES.some((x) => x.id === r.id);
  return h('span', {
    class: `role-badge role-${known ? r.id : 'custom'}${opts.compact ? ' compact' : ''}`,
    title: r.label,
    dataset: { role: r.id },
  },
  icon(roleIcon(r), 'role-icon'),
  opts.compact ? null : h('span', { class: 'role-label' }, r.label));
}
