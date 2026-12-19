// @ts-check
'use strict';
/**
 * Task routing (contract v5): pure functions, no core, no I/O. Owner: track B (M5).
 *
 *   modelRank(model)        haiku 1 < sonnet 2 < opus 3; '' / 'default' / unknown count as sonnet; full ids rank by
 *                           the family name they contain ("claude-opus-4-1" → opus)
 *   difficultyRow(space, d) the space's row for ◆d (Space.settings.difficulty, else DEFAULT_DIFFICULTY)
 *   maxAgents(space)        Space.settings.maxAgents, else 3
 *   pick({...})             which agent takes a task (see below)
 *   usagePause(usage, now)  why new tasks wait for the 5-hour limit ('' = they don't)
 *   doneLine(text)          the summary of the last "DONE: ..." line in an assistant message, or null
 *
 * See docs/M5.md "Difficulty → agent" and "B. Tasks + routing".
 */
const { DEFAULT_DIFFICULTY, MODEL_RANK } = require('../../../shared/protocol');

const DEFAULT_MAX_AGENTS = 3;
const PAUSE_PCT = 90;

/** @param {string|undefined|null} model @returns {number} */
function modelRank(model) {
  const m = String(model || '').toLowerCase();
  /** @type {Record<string, number>} */
  const ranks = MODEL_RANK;
  if (ranks[m]) return ranks[m];
  // Strongest family named wins ("opusplan" → opus); nothing known → the default model, Sonnet.
  let best = 0;
  for (const [name, rank] of Object.entries(ranks)) if (m.includes(name) && rank > best) best = rank;
  return best || ranks.sonnet;
}

/** @param {any} space @param {number} difficulty 1..5 @returns {{model: string, effort: string, worktree: boolean, reviewer: string}} */
function difficultyRow(space, difficulty) {
  const i = Math.min(5, Math.max(1, Math.round(Number(difficulty) || 3))) - 1;
  const rows = space && space.settings && Array.isArray(space.settings.difficulty) && space.settings.difficulty.length === 5
    ? space.settings.difficulty : DEFAULT_DIFFICULTY;
  const row = rows[i] && typeof rows[i] === 'object' ? rows[i] : DEFAULT_DIFFICULTY[i];
  return { model: String(row.model || ''), effort: String(row.effort || ''), worktree: Boolean(row.worktree), reviewer: String(row.reviewer || '') };
}

/** @param {any} space @returns {number} */
function maxAgents(space) {
  const n = space && space.settings && space.settings.maxAgents;
  return Number.isInteger(n) && n > 0 ? n : DEFAULT_MAX_AGENTS;
}

/**
 * Does an agent's role fit a task? A task with a role needs that role; without one any agent fits except a
 * Reviewer (those belong to the review gate).
 * @param {string} agentRole @param {string|undefined} taskRole
 */
function roleFits(agentRole, taskRole) {
  if (taskRole) return agentRole === taskRole;
  return agentRole !== 'reviewer';
}

/**
 * @typedef {Object} AgentView      what pick() needs to know about one agent
 * @property {string} id
 * @property {string} spaceId
 * @property {'claude'|'codex'} [tool]  missing = claude
 * @property {string} model
 * @property {string} role          role id
 * @property {boolean} idle         its process runs and it waits for input
 * @property {boolean} busy         it already has a task (working on, in review, ready to merge, or failed)
 *
 * @typedef {{kind: 'reuse', agentId: string}
 *   | {kind: 'create', model: string, effort: string, worktree: boolean, role: string, provider?: 'codex'}
 *   | {kind: 'wait'}} Choice
 */

/**
 * Who works on a task. An idle agent of the task's space with no task, whose role fits and whose model ranks at least
 * the row's model. One of exactly the row's rank is taken first. A stronger one takes the task only when no new agent
 * can start (canCreate false), so expensive agents are not used up on easy work. Else a new agent with the row's
 * model, effort and worktree setting; else wait. Agents are tried in the order given (oldest first).
 * tool: which program does it (choose.js). Codex's models have no ranks here: only an idle one on the same model fits.
 * @param {{agents: AgentView[], task: {spaceId: string, role?: string}, row: {model: string, effort: string, worktree: boolean},
 *   canCreate: boolean, tool?: 'claude'|'codex'}} p
 * @returns {Choice}
 */
function pick({ agents, task, row, canCreate, tool = 'claude' }) {
  const need = modelRank(row.model);
  const codex = tool === 'codex';
  const fits = agents.filter((a) => a.spaceId === task.spaceId && (a.tool || 'claude') === tool && a.idle && !a.busy && roleFits(a.role, task.role)
    && (codex ? a.model === row.model : modelRank(a.model) >= need));
  const exact = codex ? fits[0] : fits.find((a) => modelRank(a.model) === need);
  if (exact) return { kind: 'reuse', agentId: exact.id };
  if (canCreate) {
    // A new agent never takes Main away from the space's Main agent.
    const role = task.role && task.role !== 'main' ? task.role : 'worker';
    return { kind: 'create', model: row.model, effort: row.effort, worktree: Boolean(row.worktree), role, ...(codex ? { provider: 'codex' } : {}) };
  }
  if (fits.length) {
    const weakest = fits.reduce((a, b) => (modelRank(b.model) < modelRank(a.model) ? b : a));
    return { kind: 'reuse', agentId: weakest.id };
  }
  return { kind: 'wait' };
}

/**
 * New tasks wait while the 5-hour limit is at 90% or more (and its window has not reset yet).
 * @param {any} usage Usage (statusline.usageGet()) @param {number} [now] @returns {string} '' = no pause
 */
function usagePause(usage, now = Date.now()) {
  const five = usage && usage.limits && usage.limits.fiveHour;
  if (!five || typeof five.usedPct !== 'number' || five.usedPct < PAUSE_PCT) return '';
  if (five.resetsAt && five.resetsAt <= now) return '';
  return `the usage limit (5h ${Math.round(five.usedPct)}%)`;
}

/**
 * The done rule's text part: the LAST line of an assistant message that starts with "DONE:" (upper case; leading
 * markdown such as "**", "- ", "> " is allowed), its rest trimmed of markdown. Returns the summary ('' when the
 * line has none), or null when there is no such line.
 * @param {unknown} text @returns {string|null}
 */
function doneLine(text) {
  if (typeof text !== 'string' || !text.includes('DONE')) return null;
  const lines = text.split(/\r?\n/);
  for (let i = lines.length - 1; i >= 0; i--) {
    const m = /^[\s>*_`#-]*DONE[*_`]*\s*:\s*(.*)$/.exec(lines[i]);
    if (m) return m[1].replace(/^[\s*_`]+|[\s*_`]+$/g, '').slice(0, 300);
  }
  return null;
}

// The first prompt goes on Claude's command line, which Windows caps at 32K characters in all: long text is cut.
const PROMPT_BODY_MAX = 16000;
const PROMPT_NOTES_MAX = 6000;

/** @param {string} text @param {number} max */
function cut(text, max) {
  return text.length > max ? `${text.slice(0, max)}\n[…cut: the text was too long for a prompt]` : text;
}

/** The first message a task's agent gets. @param {{title: string, body?: string}} task @param {string} [notes] */
function taskPrompt(task, notes = '') {
  const parts = [`Task: ${task.title}`];
  if (task.body && task.body.trim()) parts.push(cut(task.body.trim(), PROMPT_BODY_MAX));
  if (notes && notes.trim()) parts.push(`Notes from the last attempt:\n${cut(notes.trim(), PROMPT_NOTES_MAX)}`);
  parts.push('When you are done, reply with a line starting DONE: and a one-line summary.');
  return parts.join('\n\n');
}

/** What a retry sends to the same agent. @param {{title: string}} task @param {string} notes */
function retryPrompt(task, notes) {
  const parts = [`The task "${task.title}" needs another pass.`];
  if (notes && notes.trim()) parts.push(notes.trim());
  parts.push('When you are done, reply with a line starting DONE: and a one-line summary.');
  return parts.join('\n\n');
}

module.exports = {
  DEFAULT_MAX_AGENTS, PAUSE_PCT, modelRank, difficultyRow, maxAgents, roleFits, pick, usagePause, doneLine, taskPrompt, retryPrompt,
};
