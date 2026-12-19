// @ts-check
/**
 * The tools an agent can run (protocol.js PROVIDERS; tests/unit/providers.test.js checks they match), their models
 * for the New agent dialog, and the icon. The icons are our own: the makers' logos need their permission.
 */
import { h } from './dom.js';

/** @type {readonly {id: string, label: string, short: string, models: [string, string][]}[]} */
export const PROVIDERS = Object.freeze([
  { id: 'claude', label: 'Claude Code', short: 'CL', models: [['', 'Default'], ['haiku', 'Haiku'], ['sonnet', 'Sonnet'], ['opus', 'Opus']] },
  { id: 'codex', label: 'Codex', short: 'CX', models: [['', 'Default'], ['gpt-6.2-sol', 'Sol 6.2'], ['gpt-6.3-astra', 'Astra 6.3']] },
  { id: 'custom', label: 'Other', short: '>_', models: [] },
]);

/** @param {{provider?: string}|null|undefined} agent  missing = Claude */
export function providerOf(agent) {
  return PROVIDERS.find((p) => p.id === (agent && agent.provider)) || PROVIDERS[0];
}

/**
 * Is there a context size to show? Claude's always; another tool's only once it has reported one.
 * @param {{provider?: string}} agent @param {{contextWindow?: number}|undefined} usage
 */
export function hasContext(agent, usage) {
  return providerOf(agent).id === 'claude' || Boolean(usage && usage.contextWindow);
}

/** @param {{provider?: string, model?: string, command?: string}|null|undefined} agent */
export function providerBadge(agent) {
  const p = providerOf(agent);
  const model = p.models.find(([id]) => id && id === (agent && agent.model));
  const text = p.id === 'custom' ? `Other: ${(agent && agent.command) || ''}` : `${p.label}${model ? ` · ${model[1]}` : agent && agent.model ? ` · ${agent.model}` : ''}`;
  return h('span', { class: `prov-badge prov-${p.id}`, title: text, role: 'img', 'aria-label': text, dataset: { provider: p.id } }, p.short);
}
