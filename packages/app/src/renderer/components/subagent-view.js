// @ts-check
/**
 * A subagent opened like an agent (contract v6, M6). Owner: track B.
 *
 * createSubagentView(ctx, agentId, subagentId) → { el, update(), dispose() }: a read-only, terminal-like view of the
 * subagent's conversation. Header like a pane (type emoji, title, model, state, parent), the conversation (prompt,
 * tool calls and results, replies, final answer), follows the bottom unless scrolled up, "Load older" through
 * subagents.transcript { before }, live through ctx.onSubagentOutput. Where an agent's terminal takes input: a bar
 * saying it is run by its parent, with "Open <parent>". Footer: state, tool, tokens and context (Subagent.usage).
 * Wave 0 stub: a placeholder; app.js still opens the activity drawer (ctx.openSubagent).
 */
import { h } from '../dom.js';

/** @param {import('../context.js').ViewContext} ctx @param {string} agentId @param {string} subagentId */
export function createSubagentView(ctx, agentId, subagentId) {
  void ctx;
  const el = h('section', { class: 'subagent-view', dataset: { agent: agentId, sub: subagentId } }, 'Subagent view (M6 track B)');
  return { el, update() {}, dispose() {} };
}
