// @ts-check
/**
 * Small badges shared by the sidebar cards, grid tiles, board cards and task cards (M5 track E):
 * the branch with ahead / dirty counts, and the ◆N difficulty (with the task title for an agent's task).
 */
import { h } from '../dom.js';
import { creatorOf } from '../logic.js';
import { branchBadge } from './task-logic.js';

/** The branch badge for an agent's status, or null when it has no worktree. @param {any} status AgentStatus */
export function gitBadge(status) {
  const b = branchBadge(status && status.git);
  return b ? h('span', { class: 'git-badge', title: b.title, dataset: { branch: status.git.branch } }, h('span', { class: 'git-icon', 'aria-hidden': 'true' }, '⑂'), h('span', { class: 'git-text' }, b.text)) : null;
}

/** "by Boss": the agent that started this one, or null. @param {import('../context.js').ViewContext} ctx @param {any} agent */
export function startedBy(ctx, agent) {
  const by = creatorOf(ctx.state().entries, agent);
  return by ? h('span', { class: 'started-by', title: `Started by the agent ${by.name}` }, 'by ', h('b', null, by.name)) : null;
}

/**
 * Why Helmio gave this job to Claude or Codex ("Codex: score 3.1, Claude 5.0"), or null.
 * @param {any} picked Agent.picked or Task.picked
 */
export function pickedWhy(picked) {
  if (!picked || !picked.why) return null;
  return h('span', { class: 'picked-why', title: `${picked.why}\nThe lower score wins: usage per try ÷ chance it passes × how little of the plan is left.` },
    picked.difficulty ? diamond(picked.difficulty) : null, picked.why);
}

/** ◆N. @param {number} n */
export function diamond(n) { return h('span', { class: `diamond d${n}`, title: `Difficulty ${n} of 5`, dataset: { difficulty: String(n) } }, `◆${n}`); }

/**
 * ◆N + title of the task an agent works on (status.taskId), or null.
 * @param {import('../context.js').ViewContext} ctx @param {any} status
 */
export function taskTag(ctx, status) {
  const id = status && status.taskId;
  if (!id) return null;
  const t = ctx.state().tasks && ctx.state().tasks.get(id);
  if (!t) return null;
  return h('span', { class: 'task-tag', title: `Task: ${t.title}`, dataset: { task: t.id } }, diamond(t.difficulty), h('span', { class: 'task-tag-title' }, t.title));
}
