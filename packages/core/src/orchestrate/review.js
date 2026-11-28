// @ts-check
'use strict';
/**
 * The review gate (contract v5). Owner: track C (M5, wave 2). Wave 0 stub.
 *
 * start(task): the task's agent is done. No changes → ready ("no changes"). Else, in parallel: a fresh read-only
 * Reviewer agent on the difficulty's reviewer model (none for ◆1) that answers "VERDICT: PASS|FAIL" plus notes,
 * and the space's test command in the worktree (10 min cap, output tail kept). Both pass → ready; else failed with
 * notes. Then the reviewer agent is removed. Tasks (track B) owns the task's state; this module tells it the result
 * through the callback given at start. See docs/M5.md "C. Review gate".
 */

class Review {
  /** @param {import('../core').Core} core */
  constructor(core) { this.core = core; }

  start() {}
  shutdown() {}

  /**
   * @param {any} task
   * @param {(result: {verdict: 'pass'|'fail', notes: string, tests?: {command: string, code: number, tail: string}}) => void} done
   */
  review(task, done) {
    // Wave 0: no gate yet: everything passes, so tracks A and B can run tasks end to end.
    void task;
    setImmediate(() => done({ verdict: 'pass', notes: 'No review yet (M5 wave 0 stub).' }));
  }
}

module.exports = { Review };
