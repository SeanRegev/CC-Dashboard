// @ts-check
'use strict';
/**
 * Git worktrees per agent (contract v5). Owner: track A (M5). Wave 0 stub.
 *
 * Where: <space>/.cc-dashboard/worktrees/<agentId>, branch cc/<agentId> from the space's current branch, the
 * worktrees folder added to .git/info/exclude. See docs/M5.md "A. Worktrees".
 *
 * Core calls:
 *   create(agentId, space)        → { cwd, branch, base }   agents.create { worktree: true } (sync; throws RpcError)
 *   beforeRemove(agent, discard)  agents.remove: throw RpcError(UNMERGED) when the worktree has work not merged and
 *                                 !discard; otherwise remove the worktree and branch
 *   status(agentId)               → GitStatus | null (cached; refreshed in the background, never blocks)
 *   onStop(agentId)               the agent's turn ended (Stop hook): refresh its GitStatus soon
 * RPC (server.js): diff(p), merge(p), discard(p).
 */
const { ERRORS } = require('../../../shared/protocol');
const { RpcError } = require('../errors');

class Worktrees {
  /** @param {import('../core').Core} core */
  constructor(core) { this.core = core; }

  start() {}
  shutdown() {}

  /** @param {string} agentId @param {any} space @returns {{cwd: string, branch: string, base: string}} */
  create(agentId, space) { void agentId; void space; throw new RpcError(ERRORS.NOT_IMPLEMENTED, 'worktrees are not built yet'); }

  /** @param {any} agent @param {boolean} discard */
  beforeRemove(agent, discard) { void agent; void discard; }

  /** @param {string} agentId @returns {any} */
  status(agentId) { void agentId; return null; }

  /** @param {string} agentId */
  onStop(agentId) { void agentId; }

  /** worktree.diff @param {any} p */
  diff(p) { this.core.getAgent(p && p.agentId); throw new RpcError(ERRORS.NOT_IMPLEMENTED, 'worktree.diff is not built yet'); }

  /** worktree.merge @param {any} p */
  merge(p) { this.core.getAgent(p && p.agentId); throw new RpcError(ERRORS.NOT_IMPLEMENTED, 'worktree.merge is not built yet'); }

  /** worktree.discard @param {any} p */
  discard(p) { this.core.getAgent(p && p.agentId); throw new RpcError(ERRORS.NOT_IMPLEMENTED, 'worktree.discard is not built yet'); }
}

module.exports = { Worktrees };
