// @ts-check
'use strict';
/**
 * Tasks and routing (contract v5). Owner: track B (M5). See docs/M5.md "B. Tasks + routing".
 *
 * A queue per space, oldest first (strictly: a task that has to wait holds the ones behind it). A task starts when
 *   - the plan of the tool that takes it is below 90% (choose.js picks Claude or Codex and says why: Task.picked), and
 *   - fewer than Space.settings.maxAgents (default 3) of the space's tasks are running.
 * router.pick() then chooses: an idle agent of the space with no task (agents.send the prompt), or a new Worker on the
 * difficulty row's model / effort / worktree with the prompt as its first message. "Can a new agent start" counts the
 * space's tasks at work (running, or in review: the gate's reviewer runs then) against the same limit, so a stronger
 * idle agent takes an easier task only while reviews fill the space. Agents parked on a ready or failed task are idle
 * and do not count.
 *
 * States: queued → running → review → ready → merged, or → failed / cancelled.
 *   running → review  the done rule: the agent's turn ended (Stop hook) with a "DONE: ..." line in its last assistant
 *                     message (the Stop payload's last_assistant_message, else the transcript's last assistant text),
 *                     and the agent is idle (background subagents finished). The line is remembered until the next
 *                     prompt of the user, so a DONE turn followed by subagent notices still counts. A turn without it
 *                     (e.g. the agent asks a question) leaves the task running.
 *   running → failed  the agent exits, is stopped (not a restart), or is removed.
 *   review → ready | failed   core.review.review(task, done) (track C's gate; the wave 0 stub passes everything).
 *   failed | ready → running  tasks.retry: notes (default: the review notes) go to the same agent (resumed first if
 *                     its process is gone); without an agent the task goes back to the queue with the notes.
 *   ready → merged    tasks.merge: core.worktrees.merge({agentId, strategy}); errors (conflict, dirty) leave it ready
 *                     with error set.
 *   any but merged / cancelled → cancelled   tasks.cancel (a running task's agent is stopped first).
 * AgentStatus.taskId is set (through core.update) on the agent while it holds a task (running, review, ready, failed)
 * and cleared when the task is merged or cancelled.
 *
 * Persisted in <CC_HOME>/tasks.json (atomic; state changes at once, edits debounced; flushed on shutdown). On start,
 * running tasks whose agent is gone go back to queued; tasks in review run the gate again. Events: task.changed.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { ERRORS, ROLES } = require('../../../shared/protocol');
const { RpcError } = require('../errors');
const { writeFileAtomic, readJson } = require('../store');
const { isTaskNotification, isHandBack } = require('../status');
const router = require('./router');
const { levelRow, choose, usedOf } = require('./choose');
const { ONLY_CLAUDE } = require('./tool-state');

const FILE_VERSION = 1;
const TITLE_MAX = 120;
const BODY_MAX = 20000;
const NOTES_MAX = 20000;
const TICK_MS = 5000;
/** States in which a task holds its agent. */
const HOLDING = new Set(['running', 'review', 'ready', 'failed']);
const STATES = new Set(['queued', 'running', 'review', 'ready', 'merged', 'failed', 'cancelled']);

/** @param {string} file @returns {string} the text of the last assistant message with text, '' if none */
function lastAssistantText(file) {
  if (!file) return '';
  let text = '';
  try {
    const fd = fs.openSync(file, 'r');
    try {
      const size = fs.fstatSync(fd).size;
      const len = Math.min(size, 256 * 1024);
      const buf = Buffer.alloc(len);
      fs.readSync(fd, buf, 0, len, size - len);
      text = buf.toString('utf8');
    } finally { fs.closeSync(fd); }
  } catch { return ''; }
  const lines = text.split('\n');
  for (let i = lines.length - 1; i >= 0; i--) {
    let row;
    try { row = JSON.parse(lines[i]); } catch { continue; }
    if (!row || row.type !== 'assistant' || !row.message) continue;
    const c = row.message.content;
    const out = typeof c === 'string' ? c
      : Array.isArray(c) ? c.filter((b) => b && b.type === 'text' && typeof b.text === 'string').map((b) => b.text).join('\n') : '';
    if (out) return out;
  }
  return '';
}

/** @param {any} v @param {string} name @param {number} max @param {boolean} required @returns {string|undefined} */
function textParam(v, name, max, required) {
  if (v === undefined || v === null) {
    if (required) throw new RpcError(ERRORS.BAD_REQUEST, `${name} is required`);
    return undefined;
  }
  if (typeof v !== 'string') throw new RpcError(ERRORS.BAD_REQUEST, `${name} must be a string`);
  const t = name === 'title' ? v.replace(/\s+/g, ' ').trim() : v.trim();
  if (required && !t) throw new RpcError(ERRORS.BAD_REQUEST, `${name} must not be empty`);
  if (t.length > max) throw new RpcError(ERRORS.BAD_REQUEST, `${name} is longer than ${max} characters`);
  return t;
}

/** @param {any} v @returns {number|undefined} */
function difficultyParam(v) {
  if (v === undefined || v === null) return undefined;
  if (!Number.isInteger(v) || v < 1 || v > 5) throw new RpcError(ERRORS.BAD_REQUEST, 'difficulty must be 1..5');
  return v;
}

/** @param {any} v @returns {string|undefined|null} null = remove */
function roleParam(v) {
  if (v === undefined) return undefined;
  if (v === null || v === '') return null;
  if (typeof v !== 'string' || !ROLES.some((r) => r.id === v)) throw new RpcError(ERRORS.BAD_REQUEST, 'role must be a role id');
  return v;
}

/** @template T @param {() => T} fn @returns {T|null} */
function safe(fn) {
  try { return fn(); } catch { return null; }
}

class Tasks {
  /** @param {import('../core').Core} core @param {{tickMs?: number}} [opts] */
  constructor(core, opts = {}) {
    this.core = core;
    /** @type {Map<string, any>} id → Task, oldest first */
    this.tasks = new Map();
    /** @type {Map<string, string>} task id → retry notes for its next start (a requeued task) */
    this.notes = new Map();
    /** @type {Map<string, string>} agent id → summary of a DONE: line seen since the task's last prompt */
    this.done = new Map();
    /** @type {Map<string, string>} agent id → text to send once the (resumed) agent is idle */
    this.pendingSend = new Map();
    this.tickMs = opts.tickMs || TICK_MS;
    this.file = '';
    /** @type {NodeJS.Timeout|null} */ this.saveTimer = null;
    /** @type {NodeJS.Timeout|null} */ this.ticker = null;
    this.scheduled = false;
    this.started = false;
    this.onBroadcast = this.onBroadcast.bind(this);
  }

  // ---- lifecycle ---------------------------------------------------------------------------

  start() {
    if (this.started) return;
    this.started = true;
    this.file = path.join(this.core.home, 'tasks.json');
    this.load();
    const now = Date.now();
    for (const t of this.tasks.values()) {
      if (t.state === 'running' && !(t.agentId && this.core.agents.has(t.agentId))) {
        t.state = 'queued';
        delete t.agentId;
        t.updatedAt = now;
      }
      if (t.state === 'review') setImmediate(() => { if (this.started && t.state === 'review') this.gate(t); });
    }
    this.saveNow();
    this.core.on('broadcast', this.onBroadcast);
    this.ticker = setInterval(() => this.schedule(), this.tickMs);
    this.ticker.unref();
    this.scheduleSoon();
  }

  shutdown() {
    if (!this.started) return;
    this.started = false;
    this.core.off('broadcast', this.onBroadcast);
    if (this.ticker) clearInterval(this.ticker);
    this.ticker = null;
    this.saveNow();
  }

  load() {
    const d = readJson(this.file);
    if (!d || typeof d !== 'object') return;
    /** @type {any[]} */
    const list = [];
    for (const t of Array.isArray(d.tasks) ? d.tasks : []) {
      if (!t || typeof t.id !== 'string' || typeof t.spaceId !== 'string' || typeof t.title !== 'string' || !STATES.has(t.state)) continue;
      t.body = typeof t.body === 'string' ? t.body : '';
      t.difficulty = Number.isInteger(t.difficulty) && t.difficulty >= 1 && t.difficulty <= 5 ? t.difficulty : 3;
      t.attempts = Number.isInteger(t.attempts) && t.attempts > 0 ? t.attempts : 1;
      t.createdAt = Number(t.createdAt) || 0;
      list.push(t);
    }
    list.sort((a, b) => a.createdAt - b.createdAt);
    this.tasks = new Map(list.map((t) => [t.id, t]));
    if (d.notes && typeof d.notes === 'object') {
      for (const [k, v] of Object.entries(d.notes)) if (typeof v === 'string' && this.tasks.has(k)) this.notes.set(k, v);
    }
  }

  saveNow() {
    if (this.saveTimer) { clearTimeout(this.saveTimer); this.saveTimer = null; }
    if (!this.file) return;
    const data = {
      version: FILE_VERSION,
      tasks: [...this.tasks.values()],
      notes: Object.fromEntries(this.notes),
    };
    try { writeFileAtomic(this.file, JSON.stringify(data, null, 1) + '\n'); } catch { this.saveSoon(); }
  }

  saveSoon(delay = 200) {
    if (this.saveTimer || !this.file) return;
    this.saveTimer = setTimeout(() => { this.saveTimer = null; this.saveNow(); }, delay);
    this.saveTimer.unref();
  }

  /**
   * Something about a task changed: save and tell the app. Track C may call this after setting task.reviewerId.
   * @param {any} task @param {{urgent?: boolean}} [opts] urgent: a state change, on disk before anyone hears of it
   */
  changed(task, opts = {}) {
    task.updatedAt = Date.now();
    if (opts.urgent) this.saveNow(); else this.saveSoon();
    this.core.broadcast('task.changed', { task: { ...task } });
  }

  /** @param {any} task @param {string} state @param {Record<string, any>} [fields] undefined values delete the key */
  setState(task, state, fields = {}) {
    task.state = state;
    for (const [k, v] of Object.entries(fields)) {
      if (v === undefined) delete task[k]; else task[k] = v;
    }
    if (state !== 'queued') delete task.waitingFor;
    this.changed(task, { urgent: true });
    this.scheduleSoon();
  }

  // ---- RPC ---------------------------------------------------------------------------------

  /** @param {any} id */
  get(id) {
    const t = typeof id === 'string' ? this.tasks.get(id) : undefined;
    if (!t) throw new RpcError(ERRORS.NOT_FOUND, `no task ${id}`);
    return t;
  }

  /** tasks.list @param {any} p */
  list(p) {
    const all = [...this.tasks.values()].sort((a, b) => a.createdAt - b.createdAt).map((t) => ({ ...t }));
    return p && p.spaceId ? all.filter((t) => t.spaceId === p.spaceId) : all;
  }

  /** tasks.create @param {any} p */
  create(p) {
    p = p || {};
    if (typeof p.spaceId !== 'string' || !this.core.spaces.has(p.spaceId)) throw new RpcError(ERRORS.NOT_FOUND, `no space ${p.spaceId}`);
    const title = /** @type {string} */ (textParam(p.title, 'title', TITLE_MAX, true));
    const body = textParam(p.body, 'body', BODY_MAX, false) || '';
    const difficulty = difficultyParam(p.difficulty) || 3;
    const role = roleParam(p.role);
    const now = Date.now();
    let id;
    do id = 't-' + crypto.randomBytes(4).toString('hex'); while (this.tasks.has(id));
    /** @type {any} */
    const task = { id, spaceId: p.spaceId, title, body, difficulty, state: 'queued', attempts: 1, createdAt: now, updatedAt: now };
    if (role) task.role = role;
    this.tasks.set(id, task);
    this.changed(task, { urgent: true });
    this.scheduleSoon();
    return { ...task };
  }

  /** tasks.update: only while queued. @param {any} p */
  update(p) {
    const task = this.get(p && p.id);
    if (task.state !== 'queued') throw new RpcError(ERRORS.NOT_READY, `task is ${task.state}, not queued`);
    const title = textParam(p.title, 'title', TITLE_MAX, p.title !== undefined && p.title !== null);
    const body = textParam(p.body, 'body', BODY_MAX, false);
    const difficulty = difficultyParam(p.difficulty);
    const role = roleParam(p.role);
    if (title !== undefined) task.title = title;
    if (body !== undefined) task.body = body;
    if (difficulty !== undefined) task.difficulty = difficulty;
    if (role === null) delete task.role; else if (role !== undefined) task.role = role;
    this.changed(task);
    this.scheduleSoon();
    return { ...task };
  }

  /** tasks.cancel: queued → cancelled; running → its agent is stopped, then cancelled. @param {any} p */
  cancel(p) {
    const task = this.get(p && p.id);
    if (task.state === 'merged' || task.state === 'cancelled') throw new RpcError(ERRORS.NOT_READY, `task is ${task.state}`);
    const was = task.state;
    const agentId = task.agentId;
    // Cancelled first, so the stop below is not read as the agent failing.
    this.setState(task, 'cancelled', { waitingFor: undefined });
    this.notes.delete(task.id);
    if (agentId) {
      this.done.delete(agentId);
      this.pendingSend.delete(agentId);
      if (was === 'running' && this.core.agents.has(agentId)) {
        try { this.core.agentsStop({ id: agentId }); } catch { /* already gone */ }
      }
      this.setAgentTask(agentId, undefined);
    }
    return { ...task };
  }

  /** tasks.retry: failed or ready → running again on the same agent (or queued without one). @param {any} p */
  retry(p) {
    const task = this.get(p && p.id);
    if (task.state !== 'failed' && task.state !== 'ready') throw new RpcError(ERRORS.NOT_READY, `task is ${task.state}, not failed or ready`);
    const given = textParam(p.notes, 'notes', NOTES_MAX, false);
    const notes = given || (task.review && task.review.notes) || task.error || '';
    const fields = { attempts: (task.attempts || 1) + 1, review: undefined, error: undefined, summary: undefined, reviewerId: undefined };
    const agentId = task.agentId;
    if (!agentId || !this.core.agents.has(agentId)) {
      if (notes) this.notes.set(task.id, notes);
      this.setState(task, 'queued', { ...fields, agentId: undefined });
      return { ...task };
    }
    const text = router.retryPrompt(task, notes);
    this.done.delete(agentId);
    const live = this.isLive(agentId);
    // taskId first: its status broadcast (maybe "exited") must not be read as this new attempt failing.
    this.setAgentTask(agentId, task.id);
    if (!live) this.pendingSend.set(agentId, text);
    this.setState(task, 'running', fields);
    if (live) {
      this.sendTo(task, agentId, text);
    } else {
      // Its process is gone: resume the conversation, then send once it is idle (SessionStart).
      try { this.core.agentsResume({ id: agentId }); } catch (e) { this.fail(task, `could not resume its agent: ${/** @type {Error} */ (e).message}`); }
    }
    return { ...task };
  }

  /** tasks.merge: ready only. @param {any} p */
  async merge(p) {
    const task = this.get(p && p.id);
    if (task.state !== 'ready') throw new RpcError(ERRORS.NOT_READY, `task is ${task.state}, not ready`);
    if (!task.agentId) throw new RpcError(ERRORS.NOT_FOUND, 'the task has no agent');
    const strategy = p && p.strategy !== undefined && p.strategy !== null ? p.strategy : undefined;
    try {
      // message: the task's title names the merge commit (worktree.merge's optional param, track A)
      await this.core.worktrees.merge({ agentId: task.agentId, message: task.title, ...(strategy !== undefined ? { strategy } : {}) });
    } catch (e) {
      if (task.state === 'ready') {
        task.error = /** @type {Error} */ (e).message || String(e);
        this.changed(task, { urgent: true });
      }
      throw e;
    }
    if (task.state !== 'ready') throw new RpcError(ERRORS.NOT_READY, `task became ${task.state} during the merge`);
    const agentId = task.agentId;
    this.setState(task, 'merged', { error: undefined });
    this.setAgentTask(agentId, undefined);
    return { ...task };
  }

  /** agents.remove: tasks lose their agent. @param {string} agentId */
  onAgentRemoved(agentId) {
    this.done.delete(agentId);
    this.pendingSend.delete(agentId);
    for (const t of this.tasks.values()) {
      if (t.agentId !== agentId || !HOLDING.has(t.state)) continue;
      if (t.state === 'failed') { delete t.agentId; this.changed(t, { urgent: true }); continue; }
      this.setState(t, 'failed', { agentId: undefined, error: 'its agent was removed' });
    }
    this.scheduleSoon();
  }

  // ---- agent events ------------------------------------------------------------------------

  /** @param {string} agentId @returns {any} the running task of this agent */
  runningTask(agentId) {
    for (const t of this.tasks.values()) if (t.state === 'running' && t.agentId === agentId) return t;
    return null;
  }

  /**
   * Every hook event of an agent (core.handleHook, before the status update it causes). Records the DONE: line.
   * @param {string} agentId @param {string} event @param {any} payload
   */
  onHook(agentId, event, payload) {
    if (!this.runningTask(agentId)) return;
    payload = payload && typeof payload === 'object' ? payload : {};
    if (event === 'UserPromptSubmit') {
      const prompt = typeof payload.prompt === 'string' ? payload.prompt : '';
      if (!isTaskNotification(prompt) && !isHandBack(prompt)) this.done.delete(agentId);
    } else if (event === 'Stop') {
      const text = typeof payload.last_assistant_message === 'string' ? payload.last_assistant_message
        : lastAssistantText(typeof payload.transcript_path === 'string' ? payload.transcript_path : '');
      const line = router.doneLine(text);
      if (line !== null) this.done.set(agentId, line);
    }
  }

  /** @param {string} event @param {any} data */
  onBroadcast(event, data) {
    if (event === 'agent.status') this.onStatus(data);
    else if (event === 'usage.changed' || event === 'space.changed' || event === 'agent.removed') this.scheduleSoon();
  }

  /** @param {any} st AgentStatus */
  onStatus(st) {
    if (!st || typeof st.agentId !== 'string') return;
    const id = st.agentId;
    const task = this.runningTask(id);
    if (task && this.pendingSend.has(id)) {
      // A retry waits for its resumed agent.
      if (st.state === 'idle') {
        const text = /** @type {string} */ (this.pendingSend.get(id));
        this.pendingSend.delete(id);
        this.sendTo(task, id, text);
      } else if (st.state === 'exited') {
        this.fail(task, 'its agent exited');
      }
      return;
    }
    if (task) {
      if (st.state === 'exited' || st.state === 'stopped') {
        const restarting = /** @type {any} */ (this.core).restartPending;
        if (st.state === 'stopped' && restarting && restarting.has && restarting.has(id)) return;
        this.fail(task, st.state === 'stopped' ? 'its agent was stopped' : 'its agent exited');
        return;
      }
      if (st.state === 'idle' && this.done.has(id)) {
        const summary = /** @type {string} */ (this.done.get(id));
        this.done.delete(id);
        this.setState(task, 'review', { summary: summary || 'done' });
        this.gate(task);
        return;
      }
    }
    if (st.state === 'idle' || st.state === 'exited' || st.state === 'stopped') this.scheduleSoon();
  }

  /** @param {any} task @param {string} error */
  fail(task, error) {
    if (task.agentId) { this.done.delete(task.agentId); this.pendingSend.delete(task.agentId); }
    this.setState(task, 'failed', { error });
  }

  /** Hand a done task to the review gate (track C). @param {any} task */
  gate(task) {
    const attempt = task.attempts;
    /** @param {any} result */
    const done = (result) => {
      if (task.state !== 'review' || task.attempts !== attempt || this.tasks.get(task.id) !== task) return;
      const r = result && typeof result === 'object' ? result : {};
      /** @type {any} */
      const review = { verdict: r.verdict === 'pass' ? 'pass' : 'fail', notes: typeof r.notes === 'string' ? r.notes : '' };
      if (r.human === true) review.human = true;
      if (r.tests && typeof r.tests === 'object') review.tests = r.tests;
      this.record(task, review, Boolean(task.reviewerId));
      if (review.verdict === 'pass') this.setState(task, 'ready', { review, reviewerId: undefined, error: undefined });
      else this.setState(task, 'failed', { review, reviewerId: undefined, error: 'the review failed' });
    };
    try {
      this.core.review.review(task, done);
    } catch (e) {
      this.setState(task, 'failed', { error: `the review could not run: ${/** @type {Error} */ (e).message}` });
    }
  }

  // ---- scheduling --------------------------------------------------------------------------

  scheduleSoon() {
    if (this.scheduled || !this.started) return;
    this.scheduled = true;
    setImmediate(() => { this.scheduled = false; if (this.started) this.schedule(); });
  }

  /** @param {string} id */
  isLive(id) {
    const term = this.core.terms.get(id);
    return Boolean(term && term.running);
  }

  /** @returns {import('./router').AgentView[]} */
  agentViews() {
    /** @type {import('./router').AgentView[]} */
    const out = [];
    for (const [id, a] of this.core.agents) {
      if (a.provider === 'custom') continue;
      if (a.createdBy) continue; // it works for the agent that started it
      const st = this.core.status.get(id);
      const holds = [...this.tasks.values()].some((t) => t.agentId === id && HOLDING.has(t.state));
      out.push({
        id, spaceId: a.spaceId, tool: a.provider === 'codex' ? 'codex' : 'claude', model: a.model || '', role: (a.role && a.role.id) || 'worker',
        idle: this.isLive(id) && Boolean(st) && st.state === 'idle',
        busy: holds || this.pendingSend.has(id) || Boolean(st && st.taskId),
      });
    }
    return out;
  }

  /** Start what can start, and say why the rest waits. */
  schedule() {
    const usage = safe(() => this.core.statusline.usageGet());
    /** @type {Map<string, any[]>} */
    const bySpace = new Map();
    for (const t of this.tasks.values()) {
      if (t.state !== 'queued') continue;
      const q = bySpace.get(t.spaceId) || [];
      q.push(t);
      bySpace.set(t.spaceId, q);
    }
    for (const [spaceId, queue] of bySpace) {
      queue.sort((a, b) => a.createdAt - b.createdAt);
      const space = this.core.spaces.get(spaceId);
      const tools = this.core.toolState ? this.core.toolState.get() : ONLY_CLAUDE;
      const limit = router.maxAgents(space);
      let i = 0;
      let reason = '';
      for (; i < queue.length; i++) {
        const task = queue[i];
        if (!space) { reason = 'its space was removed'; break; }
        if (!tools) { reason = 'a check of your tools'; break; } // it calls scheduleSoon when it is done
        const level = levelRow(space, task.difficulty);
        const to = choose({ row: level, tools, usage });
        // A full plan holds only the tasks that need it.
        if ('wait' in to) { this.waitFor(task, to.wait); continue; }
        const running = [...this.tasks.values()].filter((t) => t.spaceId === spaceId && t.state === 'running').length;
        if (running >= limit) { reason = `the space's agent limit (${limit})`; break; }
        // Agents at work for this space's tasks: the task agents (running) and the review gate's (review).
        const working = [...this.tasks.values()].filter((t) => t.spaceId === spaceId && (t.state === 'running' || t.state === 'review')).length;
        const row = { model: to.model, effort: to.effort, worktree: level.worktree };
        const choice = router.pick({ agents: this.agentViews(), task, row, canCreate: working < limit, tool: to.tool });
        if (choice.kind === 'wait') { reason = `the space's agent limit (${limit})`; break; }
        const plan = usage && (to.tool === 'codex' ? usage.codexLimits : usage.limits);
        task.picked = { ...to, usedPct: usedOf(plan, Date.now(), false).pct };
        this.startTask(task, choice, space);
      }
      for (; i < queue.length; i++) {
        if (queue[i].state === 'queued') this.waitFor(queue[i], reason);
      }
    }
  }

  /** @param {any} task @param {string} reason '' = nothing holds it */
  waitFor(task, reason) {
    if ((task.waitingFor || '') === reason) return;
    if (reason) task.waitingFor = reason; else delete task.waitingFor;
    this.changed(task);
  }

  /**
   * One line per checked attempt in results.jsonl, to compare the estimates of choose.js with what really happened.
   * passed: null when nobody but the user checked it. usedPct: the plan's 5-hour limit before and after; other agents
   * on the same plan are in it too. @param {any} task @param {any} review @param {boolean} reviewed by an agent
   */
  record(task, review, reviewed) {
    const p = task.picked;
    if (!p || !this.file) return;
    const usage = safe(() => this.core.statusline.usageGet());
    const st = this.core.status.get(task.agentId);
    const row = {
      at: Date.now(), taskId: task.id, difficulty: task.difficulty, tool: p.tool, model: p.model, effort: p.effort, attempt: task.attempts,
      passed: reviewed || review.tests ? review.verdict === 'pass' : null,
      tokens: (st && st.usage && st.usage.total) || 0,
      usedPct: [p.usedPct, usedOf(usage && (p.tool === 'codex' ? usage.codexLimits : usage.limits), Date.now(), false).pct],
    };
    try { fs.appendFileSync(path.join(this.core.home, 'results.jsonl'), JSON.stringify(row) + '\n'); } catch { /* only statistics */ }
  }

  /** @param {any} task @param {import('./router').Choice} choice @param {any} space */
  startTask(task, choice, space) {
    const prompt = router.taskPrompt(task, this.notes.get(task.id) || '');
    this.notes.delete(task.id);
    if (choice.kind === 'reuse') {
      this.done.delete(choice.agentId);
      this.setState(task, 'running', { agentId: choice.agentId, error: undefined });
      this.setAgentTask(choice.agentId, task.id);
      this.sendTo(task, choice.agentId, prompt);
      return;
    }
    if (choice.kind !== 'create') return;
    let agent;
    try {
      agent = this.core.agentsCreate({
        spaceId: space.id, name: task.title.slice(0, 40), prompt, model: choice.model, effort: choice.effort,
        role: { id: choice.role }, ...(choice.worktree ? { worktree: true } : {}),
        // Codex's own default asks before every change; this one may write in its folder only.
        ...(choice.provider ? { provider: choice.provider, mode: 'acceptEdits' } : {}),
      }, { createdBy: '' });
    } catch (e) {
      this.setState(task, 'failed', { error: `could not start an agent: ${/** @type {Error} */ (e).message}` });
      return;
    }
    this.setState(task, 'running', { agentId: agent.id, error: undefined });
    this.setAgentTask(agent.id, task.id);
  }

  /** @param {any} task @param {string} agentId @param {string} text */
  sendTo(task, agentId, text) {
    try {
      this.core.agentsSend({ id: agentId, text });
    } catch (e) {
      this.fail(task, `could not send the task to its agent: ${/** @type {Error} */ (e).message}`);
    }
  }

  /** AgentStatus.taskId. @param {string} agentId @param {string|undefined} taskId */
  setAgentTask(agentId, taskId) {
    this.core.update(agentId, (s) => {
      if ((s.taskId || undefined) === taskId) return null;
      const st = { ...s, updatedAt: Date.now() };
      if (taskId) st.taskId = taskId; else delete st.taskId;
      return { status: st };
    });
  }
}

module.exports = { Tasks, lastAssistantText };
