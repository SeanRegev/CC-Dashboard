// @ts-check
'use strict';
/**
 * Tasks and routing (contract v5). Owner: track B (M5). Wave 0 stub.
 *
 * A queue per space; difficulty ◆1..◆5 picks the agent (Space.settings.difficulty, else DEFAULT_DIFFICULTY): an
 * idle agent whose model ranks at least the row's model (MODEL_RANK), else a new Worker on that model / effort, in
 * its own worktree when the row says so. Room: Space.settings.maxAgents (default 3). Paused while the 5-hour limit
 * is ≥ 90% (core.statusline.usageGet().limits). Persisted in <CC_HOME>/tasks.json. Events: task.changed.
 * Hand-off to the review gate (track C): when a task's agent is done, call core.review.start(task).
 * See docs/M5.md "B. Tasks + routing".
 */
const { ERRORS } = require('../../../shared/protocol');
const { RpcError } = require('../errors');

const notYet = () => new RpcError(ERRORS.NOT_IMPLEMENTED, 'tasks are not built yet');

class Tasks {
  /** @param {import('../core').Core} core */
  constructor(core) {
    this.core = core;
    /** @type {Map<string, any>} id → Task */
    this.tasks = new Map();
  }

  start() {}
  shutdown() {}

  /** tasks.list @param {any} p */
  list(p) {
    const all = [...this.tasks.values()];
    return p && p.spaceId ? all.filter((t) => t.spaceId === p.spaceId) : all;
  }

  /** @param {any} p */ create(p) { void p; throw notYet(); }
  /** @param {any} p */ update(p) { void p; throw notYet(); }
  /** @param {any} p */ cancel(p) { void p; throw notYet(); }
  /** @param {any} p */ retry(p) { void p; throw notYet(); }
  /** @param {any} p */ merge(p) { void p; throw notYet(); }

  /** agents.remove: a task whose agent went away (track B decides what happens). @param {string} agentId */
  onAgentRemoved(agentId) { void agentId; }
}

module.exports = { Tasks };
