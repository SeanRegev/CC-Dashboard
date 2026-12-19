// @ts-check
'use strict';
/**
 * The review gate (contract v5). Owner: track C (M5). See docs/M5.md "C. Review gate".
 *
 * review(task, done): the task's agent is done. No worktree or no changes → pass ("no changes"). Else, in parallel:
 *   1. unless the difficulty row's reviewer is '' (tests only), 'human' (the user reviews: result.human) or 'auto' with a
 *      test command, a fresh Reviewer agent (role reviewer, the row's
 *      reviewer model, --permission-mode plan) in the task agent's worktree, given the task, the diff stat and the
 *      (capped) patch, and asked to end with "VERDICT: PASS" or "VERDICT: FAIL" plus notes. Its verdict comes from its
 *      Stop hook (last_assistant_message, else the transcript tail). No verdict within the timeout, or it exits → fail.
 *      The reviewer agent is removed once it has answered (its notes stay in task.review).
 *   2. the space's testCommand, if set, in the worktree through the platform shell, with a time cap (the whole
 *      process tree is killed on timeout). Exit code and the last lines of output are kept.
 * Pass only if the verdict is PASS (or there is no reviewer) and the tests exit 0 (or there is no command).
 * A task that leaves the review state (cancelled, its agent removed) or a core shutdown aborts the gate: the reviewer
 * goes, the tests are killed, and done() is not called. Tasks (track B) owns the task's state.
 *
 * Env (tests): CC_REVIEW_TIMEOUT_MS (reviewer, default 10 min), CC_REVIEW_TESTS_TIMEOUT_MS (tests, default 10 min).
 */
const { spawn } = require('child_process');
const router = require('./router');
const { atLimit } = require('./choose');
const { lastAssistantText } = require('./tasks');

const REVIEW_TIMEOUT_MS = 10 * 60 * 1000;
const TESTS_TIMEOUT_MS = 10 * 60 * 1000;
/** The patch in the reviewer's prompt (the prompt goes on Claude's command line: Windows caps that at 32K). */
const PROMPT_PATCH_MAX = 12000;
const PROMPT_BODY_MAX = 4000;
const STAT_LINES_MAX = 200;
const NOTES_MAX = 4000;
const TAIL_LINES = 40;
const OUTPUT_KEEP = 64 * 1024;

/** The instruction the reviewer gets (tests/fake-claude.js answers prompts that contain it). */
const VERDICT_ASK = 'End your reply with one line: "VERDICT: PASS" or "VERDICT: FAIL", then short notes (what is wrong and what to fix, or why it is fine).';

/** @param {NodeJS.ProcessEnv} env @param {string} name @param {number} fallback */
function envMs(env, name, fallback) {
  const v = Number(env[name]);
  return env[name] !== undefined && env[name] !== '' && Number.isFinite(v) && v > 0 ? v : fallback;
}

/** @param {number} ms */
function minutes(ms) {
  if (ms >= 60000) return `${Math.round(ms / 60000)} min`;
  return `${Math.max(1, Math.round(ms / 1000))} s`;
}

/**
 * The verdict in a reviewer's reply: the LAST line that says "VERDICT: PASS|FAIL" (markdown around it is fine).
 * Notes are the rest of the reply.
 * @param {string} text @returns {{verdict: 'pass'|'fail', notes: string}|null}
 */
function parseVerdict(text) {
  const lines = String(text || '').split(/\r?\n/);
  for (let i = lines.length - 1; i >= 0; i--) {
    const m = /^[\s>*_#`-]*VERDICT[\s*_`]*:[\s*_`]*(PASS|FAIL)\b[\s*_`.:–—-]*(.*)$/i.exec(lines[i]);
    if (!m) continue;
    const rest = [...lines.slice(0, i), m[2], ...lines.slice(i + 1)].join('\n').trim();
    return { verdict: m[1].toUpperCase() === 'PASS' ? 'pass' : 'fail', notes: rest.slice(0, NOTES_MAX) };
  }
  return null;
}

/** @param {Array<{file: string, added: number, removed: number}>} stat */
function statText(stat) {
  const shown = stat.slice(0, STAT_LINES_MAX).map((s) => ` ${s.file} | +${s.added} -${s.removed}`);
  const added = stat.reduce((n, s) => n + s.added, 0);
  const removed = stat.reduce((n, s) => n + s.removed, 0);
  if (stat.length > STAT_LINES_MAX) shown.push(` … and ${stat.length - STAT_LINES_MAX} more files`);
  shown.push(` ${stat.length} file${stat.length === 1 ? '' : 's'} changed, +${added} -${removed}`);
  return shown.join('\n');
}

/**
 * The reviewer's first prompt.
 * @param {any} task @param {{base: string, branch: string, stat: any[], patch: string, truncated: boolean}} d
 */
function reviewPrompt(task, d) {
  const body = String(task.body || '').trim();
  let patch = d.patch || '';
  let cut = Boolean(d.truncated);
  if (patch.length > PROMPT_PATCH_MAX) { patch = patch.slice(0, PROMPT_PATCH_MAX); cut = true; }
  const parts = [
    'You are the reviewer of another agent\'s work on a task. You are in its git worktree. Read only: change nothing.',
    '',
    `Task: ${task.title}`,
  ];
  if (body) parts.push(body.length > PROMPT_BODY_MAX ? body.slice(0, PROMPT_BODY_MAX) + '\n[…the task text was cut]' : body);
  parts.push('', `Changes (git diff ${d.base}...${d.branch} --stat, plus uncommitted work):`, statText(d.stat), '', 'Patch:', patch);
  if (cut) parts.push(`[The patch was truncated. Run "git diff ${d.base}" in this folder to see all of it.]`);
  parts.push('', 'Check that the change does what the task asks, is correct, and breaks nothing.', VERDICT_ASK);
  return parts.join('\n');
}

/** @param {string} s @returns {string} the last lines, without ANSI colours */
function tailOf(s) {
  // eslint-disable-next-line no-control-regex
  const clean = s.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').replace(/\r\n?/g, '\n').trimEnd();
  return clean.split('\n').slice(-TAIL_LINES).join('\n');
}

/** Kill a process and everything it started. @param {import('child_process').ChildProcess} proc */
function killTree(proc) {
  if (!proc || proc.pid === undefined || proc.exitCode !== null) return;
  const pid = proc.pid;
  if (process.platform === 'win32') {
    try {
      const k = spawn('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
      k.on('error', () => { try { proc.kill(); } catch { /* gone */ } });
    } catch { try { proc.kill(); } catch { /* gone */ } }
  } else {
    try { process.kill(-pid, 'SIGKILL'); } catch { try { proc.kill('SIGKILL'); } catch { /* gone */ } }
  }
}

/**
 * @typedef {Object} Gate
 * @property {any} task
 * @property {number} attempt
 * @property {(r: any) => void} done
 * @property {string} model        the reviewer's model ('' = none)
 * @property {boolean} human       the user reviews it
 * @property {string} reviewerId
 * @property {boolean} removing    the reviewer is gone or going (its exit is no failure)
 * @property {{verdict: 'pass'|'fail', notes: string}|null|undefined} verdict  undefined = waiting, null = no reviewer
 * @property {{command: string, code: number, tail: string, note?: string}|null|undefined} tests  null = no command
 * @property {import('child_process').ChildProcess|null} proc
 * @property {NodeJS.Timeout[]} timers
 * @property {boolean} over
 */

class Review {
  /** @param {import('../core').Core} core */
  constructor(core) {
    this.core = core;
    /** @type {Map<string, Gate>} taskId → the gate running for it */
    this.gates = new Map();
    this.started = false;
    /** @param {string} event @param {any} data */
    this.onBroadcast = (event, data) => {
      try { this.handleBroadcast(event, data); } catch { /* the gate never breaks the core */ }
    };
  }

  start() {
    if (this.started) return;
    this.started = true;
    this.core.on('broadcast', this.onBroadcast);
  }

  shutdown() {
    if (!this.started) return;
    this.started = false;
    this.core.off('broadcast', this.onBroadcast);
    // The tasks stay in "review": the next core start runs their gate again (tasks.start).
    for (const g of [...this.gates.values()]) this.abort(g, { now: true });
  }

  get env() { return this.core.env || process.env; }

  /**
   * @param {any} task
   * @param {(result: {verdict: 'pass'|'fail', notes: string, tests?: {command: string, code: number, tail: string}}) => void} done
   */
  review(task, done) {
    const old = this.gates.get(task.id);
    if (old) this.abort(old, { now: true });
    this.dropStaleReviewer(task);
    /** @type {Gate} */
    const g = {
      task, attempt: task.attempts, done, model: '', human: false, reviewerId: '', removing: false,
      verdict: undefined, tests: undefined, proc: null, timers: [], over: false,
    };
    this.gates.set(task.id, g);
    // A gate that could not even start (git hiccup, a busy file on Windows) is tried once more before it fails:
    // a "could not run" note sent back by Retry would only confuse the agent (seen with real Claude, M5 check).
    const retryMs = envMs(this.env, 'CC_REVIEW_RETRY_MS', 2000);
    const fail = (/** @type {any} */ e) => this.finish(g, { verdict: 'fail', notes: `The review could not run: ${e && e.message}` });
    this.begin(g).catch(() => {
      if (g.over) return;
      const t = setTimeout(() => { if (!g.over) this.begin(g).catch(fail); }, retryMs);
      t.unref();
      g.timers.push(t);
    });
  }

  /** A reviewer left over from a gate that never ended (the core was killed). @param {any} task */
  dropStaleReviewer(task) {
    const id = task.reviewerId;
    if (!id) return;
    const a = this.core.agents.get(id);
    if (a && a.role && a.role.id === 'reviewer') { try { this.core.agentsRemove({ id }); } catch { /* gone */ } }
    delete task.reviewerId;
  }

  /** @param {Gate} g */
  async begin(g) {
    const task = g.task;
    const agent = task.agentId ? this.core.agents.get(task.agentId) : undefined;
    if (!agent || !this.core.worktrees.hasWorktree(agent)) return this.finish(g, { verdict: 'pass', notes: 'no changes' });
    const d = await this.core.worktrees.diff({ agentId: agent.id });
    if (g.over) return;
    if (!d.stat.length && !String(d.patch || '').trim()) return this.finish(g, { verdict: 'pass', notes: 'no changes' });
    /** @type {any} */
    const space = this.core.spaces.get(task.spaceId);
    const row = router.difficultyRow(space, task.difficulty);
    const command = space && space.settings && typeof space.settings.testCommand === 'string' ? space.settings.testCommand.trim() : '';
    g.human = row.reviewer === 'human';
    g.model = g.human ? '' : row.reviewer === 'auto' ? (command ? '' : 'haiku') : row.reviewer;
    if (g.model && !this.claudeFree()) { g.human = true; g.model = ''; } // the reviewers are Claude's: the user reviews
    if (!g.model) g.verdict = null;
    if (!command) g.tests = null;
    if (g.model) this.startReviewer(g, agent, d);
    if (g.over) return;
    if (command) this.startTests(g, command, /** @type {string} */ (agent.worktree));
    this.check(g);
  }

  /** Can a Claude reviewer start: Claude is there and its plan is not at the limit. */
  claudeFree() {
    const tools = this.core.toolState && this.core.toolState.get();
    const usage = this.core.statusline && this.core.statusline.usageGet();
    return !tools || (tools.claude.ok && !atLimit('claude', usage, Date.now(), tools.codex.ok));
  }

  // ---- the reviewer agent ------------------------------------------------------------------

  /** @param {Gate} g @param {any} agent @param {any} d */
  startReviewer(g, agent, d) {
    const prompt = reviewPrompt(g.task, d);
    let reviewer;
    try {
      reviewer = this.core.agentsCreate({
        spaceId: agent.spaceId, name: `${agent.name}-review`, role: { id: 'reviewer' },
        model: g.model, mode: 'plan', worktree: agent.worktree, prompt,
      }, { createdBy: '' });
    } catch (e) {
      g.verdict = { verdict: 'fail', notes: `The reviewer could not start: ${/** @type {Error} */ (e).message}` };
      return;
    }
    g.reviewerId = reviewer.id;
    g.task.reviewerId = reviewer.id;
    // On disk now: after a crash the next start must know which agent to clean up.
    this.core.tasks.changed(g.task, { urgent: true });
    const st = this.core.status.get(reviewer.id);
    if (st && st.state === 'exited') {
      this.reviewerFailed(g, `The reviewer could not start${st.detail ? `: ${st.detail}` : ''}.`);
      return;
    }
    const ms = envMs(this.env, 'CC_REVIEW_TIMEOUT_MS', REVIEW_TIMEOUT_MS);
    const t = setTimeout(() => this.reviewerFailed(g, `The reviewer gave no verdict within ${minutes(ms)}.`), ms);
    t.unref();
    g.timers.push(t);
  }

  /** @param {Gate} g @param {string} notes */
  reviewerFailed(g, notes) {
    if (g.over || g.verdict !== undefined) return;
    g.verdict = { verdict: 'fail', notes };
    this.removeReviewer(g);
    this.check(g);
  }

  /**
   * Every hook event (core.handleHook): a reviewer's Stop carries its verdict.
   * @param {string} agentId @param {string} event @param {any} payload
   */
  onHook(agentId, event, payload) {
    if (event !== 'Stop') return;
    const g = this.gateOfReviewer(agentId);
    if (!g || g.verdict !== undefined) return;
    const p = payload && typeof payload === 'object' ? payload : {};
    const text = typeof p.last_assistant_message === 'string' && p.last_assistant_message ? p.last_assistant_message
      : lastAssistantText(typeof p.transcript_path === 'string' ? p.transcript_path : '');
    const v = parseVerdict(text);
    g.verdict = v || { verdict: 'fail', notes: `The reviewer ended without a VERDICT line.${text.trim() ? `\n${text.trim().slice(-NOTES_MAX)}` : ''}` };
    // After handleHook is done with this agent's status.
    setImmediate(() => { this.removeReviewer(g); this.check(g); });
  }

  /** @param {string} agentId @returns {Gate|undefined} */
  gateOfReviewer(agentId) {
    if (!agentId) return undefined;
    for (const g of this.gates.values()) if (g.reviewerId === agentId && !g.over) return g;
    return undefined;
  }

  /** @param {Gate} g */
  removeReviewer(g) {
    const id = g.reviewerId;
    if (!id || g.removing) return;
    g.removing = true;
    if (!this.core.agents.has(id)) return;
    try { this.core.agentsRemove({ id }); } catch { /* already gone */ }
  }

  /** @param {string} event @param {any} data */
  handleBroadcast(event, data) {
    if (!data) return;
    if (event === 'task.changed') {
      const t = data.task;
      const g = t && this.gates.get(t.id);
      if (g && !g.over && (t.state !== 'review' || t.attempts !== g.attempt)) this.abort(g, {});
    } else if (event === 'agent.status') {
      const g = this.gateOfReviewer(data.agentId);
      if (g && !g.removing && (data.state === 'exited' || data.state === 'stopped')) {
        const why = data.state === 'stopped' ? 'was stopped' : 'exited';
        setImmediate(() => this.reviewerFailed(g, `The reviewer ${why} before giving a verdict.`));
      }
    } else if (event === 'agent.removed') {
      const g = this.gateOfReviewer(data.id);
      if (g && !g.removing) { g.removing = true; this.reviewerFailed(g, 'The reviewer was removed before giving a verdict.'); }
    }
  }

  // ---- the test command ----------------------------------------------------------------------

  /** @param {Gate} g @param {string} command @param {string} cwd */
  startTests(g, command, cwd) {
    const win = process.platform === 'win32';
    // The installed core runs on Electron with ELECTRON_RUN_AS_NODE=1: the user's tests must not inherit it (an Electron
    // app they start would run as plain Node), like the agents' and dashboards' environments.
    const env = { ...this.env };
    delete env.ELECTRON_RUN_AS_NODE;
    const file = win ? (env.ComSpec || env.COMSPEC || 'cmd.exe') : 'sh';
    const args = win ? ['/d', '/s', '/c', `"${command}"`] : ['-c', command];
    let out = '';
    /** @param {Buffer|string} b */
    const keep = (b) => { out += String(b); if (out.length > OUTPUT_KEEP * 2) out = out.slice(-OUTPUT_KEEP); };
    const ms = envMs(env, 'CC_REVIEW_TESTS_TIMEOUT_MS', TESTS_TIMEOUT_MS);
    let timedOut = false;
    /** @param {number} code @param {string} [note] */
    const end = (code, note) => {
      if (g.tests !== undefined || g.over) return;
      g.proc = null;
      g.tests = { command, code, tail: tailOf(out.slice(-OUTPUT_KEEP)) };
      if (note) g.tests.note = note;
      this.check(g);
    };
    /** @type {import('child_process').ChildProcess} */
    let proc;
    try {
      proc = spawn(file, args, { cwd, env, windowsHide: true, windowsVerbatimArguments: win, detached: !win, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (e) {
      end(-1, `could not run: ${/** @type {Error} */ (e).message}`);
      return;
    }
    g.proc = proc;
    if (proc.stdout) proc.stdout.on('data', keep);
    if (proc.stderr) proc.stderr.on('data', keep);
    proc.on('error', (e) => end(-1, `could not run: ${e.message}`));
    proc.on('close', (code) => {
      if (timedOut) end(-1, `timed out after ${minutes(ms)}`);
      else end(typeof code === 'number' ? code : -1);
    });
    const t = setTimeout(() => {
      if (g.tests !== undefined) return;
      timedOut = true;
      killTree(proc);
      // If the kill does not end it, the gate still ends.
      const t2 = setTimeout(() => end(-1, `timed out after ${minutes(ms)}`), 5000);
      t2.unref();
      g.timers.push(t2);
    }, ms);
    t.unref();
    g.timers.push(t);
  }

  // ---- the result ----------------------------------------------------------------------------

  /** Both parts in → done(). @param {Gate} g */
  check(g) {
    if (g.over || g.verdict === undefined || g.tests === undefined) return;
    const notes = [];
    let pass = true;
    if (g.verdict) {
      pass = g.verdict.verdict === 'pass';
      const head = `Reviewer (${g.model}): ${pass ? 'PASS' : 'FAIL'}.`;
      notes.push(g.verdict.notes ? `${head}\n${g.verdict.notes}` : head);
    }
    /** @type {any} */
    let tests;
    if (g.tests) {
      const ok = g.tests.code === 0;
      pass = pass && ok;
      tests = { command: g.tests.command, code: g.tests.code, tail: g.tests.tail };
      const what = ok ? 'passed' : g.tests.note ? g.tests.note : `failed (exit code ${g.tests.code})`;
      const last = !ok && g.tests.tail ? `\n${g.tests.tail.split('\n').slice(-10).join('\n')}` : '';
      notes.push(`Tests (${g.tests.command}): ${what}.${last}`);
    }
    const human = g.human && pass;
    if (human) notes.push('No AI has reviewed this. Read the changes before you merge.');
    /** @type {any} */
    const result = { verdict: pass ? 'pass' : 'fail', notes: notes.join('\n\n') || (pass ? 'passed' : 'failed') };
    if (tests) result.tests = tests;
    if (human) result.human = true;
    this.finish(g, result);
  }

  /** @param {Gate} g @param {any} result */
  finish(g, result) {
    if (g.over) return;
    this.cleanup(g);
    try { g.done(result); } catch { /* tasks never break the gate */ }
  }

  /** Stop everything this gate runs, without a result. @param {Gate} g @param {{now?: boolean}} opts */
  abort(g, opts) {
    if (g.over) return;
    this.cleanup(g, opts.now);
    if (g.reviewerId && g.task.reviewerId === g.reviewerId) {
      delete g.task.reviewerId;
      if (!opts.now) { try { this.core.tasks.changed(g.task); } catch { /* best effort */ } }
    }
  }

  /** @param {Gate} g @param {boolean} [now] */
  cleanup(g, now = false) {
    g.over = true;
    if (this.gates.get(g.task.id) === g) this.gates.delete(g.task.id);
    for (const t of g.timers) clearTimeout(t);
    g.timers = [];
    if (g.proc) { killTree(g.proc); g.proc = null; }
    if (g.reviewerId && !g.removing) {
      g.removing = true;
      const id = g.reviewerId;
      const drop = () => { if (this.core.agents.has(id)) { try { this.core.agentsRemove({ id }); } catch { /* gone */ } } };
      if (now) drop(); else setImmediate(drop);
    }
  }
}

module.exports = { Review, parseVerdict, reviewPrompt, VERDICT_ASK };
