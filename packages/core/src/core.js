// @ts-check
'use strict';
/**
 * The core's brain: spaces, agents, their terminals and their status.
 *
 * Every change to an agent's status goes through `update()`, and this process is the only
 * writer, so hook events, user actions (approve/deny/stop) and timers are applied one at a
 * time and can never overwrite each other. (The Python deck needed a file lock for this.)
 */
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { EventEmitter } = require('events');
const { ERRORS, PROTOCOL_VERSION, PROVIDERS, ROLES } = require('../../shared/protocol');
const { newStatus, newRuntime, applyEvent, withState, restingStatus } = require('./status');
const { UsageReader } = require('./usage');
const { StateStore, readJson } = require('./store');
const { LoginCheck, hasLoginKeys, gatewayInUse, LOGIN_KEYS } = require('./login');
const { ensureSettings } = require('./hooks-settings');
const { Delegate, DEFAULT_MAX, CREATE, describe, friendlyPrompt } = require('./delegate');
const { AgentTerminal, Scrollback } = require('./terminal');
const { baseCommand, claudeArgs, spawnSpec, splitCommand } = require('./command');
const { crewArgs } = require('./crew');
const { ToolStates } = require('./orchestrate/tool-state');
const { PICKS } = require('./orchestrate/choose');
const { codexArgs, codexCommand } = require('./codex');
const { readCodexUsage } = require('./codex-usage');
const { parseCodexPrompt, codexReady, normalizePayload } = require('./codex-screen');
const { launcherName } = require('./hooks-settings');
const { Library } = require('./library');
const { Activity } = require('./activity');
const { External } = require('./external');
const { StatusLine } = require('./statusline');
const { Worktrees } = require('./orchestrate/worktree');
const { Tasks } = require('./orchestrate/tasks');
const { Review } = require('./orchestrate/review');
const { Loadout } = require('./loadout');
const { Dashboards } = require('./dashboards');
const { CodeBurn } = require('./codeburn');
const { parsePrompt } = require('./prompt');

/**
 * @typedef {import('./types').AgentStatus} AgentStatus
 * @typedef {import('./types').Runtime} Runtime
 * @typedef {{id:string, name:string, path:string, createdAt:number}} Space
 * @typedef {{id:string, spaceId:string, name:string, cwd:string, sessionId:string, model?:string, effort?:string,
 *            mode?:string, prompt?:string, worktree?:string, branch?:string, taskId?:string, role:Role, createdAt:number}} Agent
 * @typedef {{id:string, label:string, emoji:string}} Role
 */

/**
 * A role as the core stores it. Built-in ids get their label and emoji filled in (a custom label
 * or emoji the user typed wins); 'custom' needs a label. Returns null for anything else.
 * @param {any} role @returns {Role|null}
 */
function normalizeRole(role) {
  if (!role || typeof role !== 'object' || typeof role.id !== 'string') return null;
  const clean = (/** @type {any} */ v, max) => (typeof v === 'string' ? v.replace(/[\u0000-\u001f]/g, '').trim().slice(0, max) : '');
  const builtin = ROLES.find((r) => r.id === role.id);
  if (builtin) return { id: builtin.id, label: clean(role.label, 24) || builtin.label, emoji: role.emoji === undefined ? builtin.emoji : clean(role.emoji, 8) };
  if (role.id !== 'custom') return null;
  const label = clean(role.label, 24);
  return label ? { id: 'custom', label, emoji: clean(role.emoji, 8) } : null;
}
const roleOf = (/** @type {string} */ id) => /** @type {Role} */ (normalizeRole({ id }));

/** Set by a running Claude Code session for the processes it starts; never meant for our agents. */
const PARENT_SESSION_VARS = ['CLAUDECODE', 'CLAUDE_CODE_ENTRYPOINT', 'CLAUDE_CODE_CHILD_SESSION', 'CLAUDE_CODE_SESSION_ID', 'CLAUDE_PID', 'CLAUDE_CODE_SSE_PORT'];
const STUCK_MESSAGE = 'Claude is showing a screen that needs you. Open it to check.';
/** In lower case: Claude has written both "Esc" and "esc". */
const PROMPT_MARKERS = ['esc to cancel', 'do you want', 'would you like to'];
/** A custom command is idle after this long without output, and working after this much steady output. */
const CUSTOM_QUIET_MS = 2000;
const CUSTOM_BUSY_MS = 1500;
const CODEX_STUCK_MESSAGE = 'Codex is waiting at a start screen. Open it and answer: sign in if it asks, trust this folder if it is yours, and trust the Helmio hooks (once) so its status shows here.';
/** After terminal output, read the prompt this much later (output comes in bursts). */
const PROMPT_READ_MS = 40;
const APPROVE_CHOICES = ['allow', 'allow_always'];

const { RpcError } = require('./errors');

/** The id names the worktree folder and its branch: a Windows device name (con, nul, com1 ...) cannot be a file name. @param {string} id */
function deviceSafe(id) {
  return /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/.test(id) ? `${id}-agent` : id;
}

/** @param {string} text */
function slug(text) {
  return String(text || '').toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
}

/**
 * v5: one Space.settings value, checked. @param {string} key @param {any} v
 * @returns {any} the value to store
 */
function validSpaceSetting(key, v) {
  const bad = (msg) => new RpcError(ERRORS.BAD_REQUEST, `settings.${key}: ${msg}`);
  switch (key) {
    case 'testCommand':
      if (typeof v !== 'string') throw bad('must be a string');
      return v.trim().slice(0, 500);
    case 'maxAgents':
      if (!Number.isInteger(v) || v < 1 || v > 10) throw bad('must be a whole number from 1 to 10');
      return v;
    case 'difficulty':
      if (!Array.isArray(v) || v.length !== 5) throw bad('must be 5 rows (◆1..◆5)');
      return v.map((r, i) => {
        if (!r || typeof r !== 'object') throw bad(`row ${i + 1} must be an object`);
        const row = { model: String(r.model || ''), effort: String(r.effort || ''), worktree: r.worktree === true, reviewer: String(r.reviewer || '') };
        if (!row.model) throw bad(`row ${i + 1} needs a model`);
        // Codex in the table (orchestrate/choose.js); a row without them is an older one.
        const numbers = (/** @type {any} */ from, /** @type {any} */ to) => {
          for (const [k, min] of /** @type {const} */ ([['use', 0.01], ['pass', 1]])) {
            if (from[k] === undefined) continue;
            if (typeof from[k] !== 'number' || !(from[k] >= min && from[k] <= 100)) throw bad(`row ${i + 1}: ${k} must be a number from ${min} to 100`);
            to[k] = from[k];
          }
          return to;
        };
        numbers(r, row);
        if (r.pick !== undefined) {
          if (!PICKS.includes(r.pick)) throw bad(`row ${i + 1}: unknown pick ${r.pick}`);
          Object.assign(row, { pick: r.pick });
        }
        if (r.codex !== undefined) {
          const c = r.codex && typeof r.codex === 'object' ? r.codex : {};
          if (typeof c.model !== 'string' || !/^[A-Za-z0-9][\w.:-]{0,79}$/.test(c.model)) throw bad(`row ${i + 1} needs a Codex model`);
          if (!['low', 'medium', 'high', 'xhigh', 'max'].includes(c.effort)) throw bad(`row ${i + 1}: unknown Codex effort ${c.effort}`);
          Object.assign(row, { codex: numbers(c, { model: c.model, effort: c.effort }) });
        }
        if (row.effort && !['low', 'medium', 'high', 'xhigh', 'max'].includes(row.effort)) throw bad(`row ${i + 1}: unknown effort ${row.effort}`);
        return row;
      });
    case 'createdAgents': { // agents started by agents (delegate.js)
      if (!v || typeof v !== 'object' || Array.isArray(v)) throw bad('must be an object');
      if (v.max !== undefined && (!Number.isInteger(v.max) || v.max < 1 || v.max > 10)) throw bad('max must be a whole number from 1 to 10');
      return { on: v.on !== false, ask: v.ask !== false, max: v.max === undefined ? DEFAULT_MAX : v.max };
    }
    case 'mcp': {
      if (typeof v !== 'object' || Array.isArray(v)) throw bad('must be an object of servers');
      /** @type {Record<string, any>} */
      const out = {};
      for (const [name, srv] of Object.entries(v)) {
        if (!/^[A-Za-z0-9_-]{1,64}$/.test(name)) throw bad(`bad server name ${name}`);
        if (!srv || typeof srv !== 'object' || (typeof srv.command !== 'string' && typeof srv.url !== 'string')) throw bad(`${name} needs a command or a url`);
        out[name] = srv;
      }
      return out;
    }
    default:
      throw bad('unknown setting');
  }
}

function envNumber(env, name, fallback) {
  const v = Number(env[name]);
  return Number.isFinite(v) && v >= 0 && env[name] !== '' && env[name] !== undefined ? v : fallback;
}

/** Where real Claude Code keeps a session's transcript. */
function defaultTranscriptPath(cwd, sessionId, env = process.env) {
  const base = env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
  return path.join(base, 'projects', cwd.replace(/[^a-zA-Z0-9]/g, '-'), `${sessionId}.jsonl`);
}

class Core extends EventEmitter {
  /**
   * @param {{home:string, version:string, env?:NodeJS.ProcessEnv}} opts
   *   Timings can be tuned with env (tests): CC_STUCK_MS, CC_PROMPT_GONE_MS, CC_LONG_TURN_MS, CC_TICK_MS.
   */
  constructor(opts) {
    super();
    this.home = opts.home;
    this.version = opts.version;
    this.env = opts.env || process.env;
    this.stuckMs = envNumber(this.env, 'CC_STUCK_MS', 12_000);
    this.promptGoneMs = envNumber(this.env, 'CC_PROMPT_GONE_MS', 3_000);
    this.longTurnMs = envNumber(this.env, 'CC_LONG_TURN_MS', 60_000);
    this.tickMs = envNumber(this.env, 'CC_TICK_MS', Math.max(50, Math.min(1000, Math.floor(this.stuckMs / 4))));
    this.store = new StateStore(this.home);
    this.usage = new UsageReader();
    /** @type {Map<string, Space>} */ this.spaces = new Map();
    /** @type {Map<string, Agent>} */ this.agents = new Map();
    /** @type {Map<string, AgentStatus>} */ this.status = new Map();
    /** @type {Map<string, Runtime>} */ this.rt = new Map();
    /** @type {Map<string, AgentTerminal>} */ this.terms = new Map();
    /** @type {Map<string, Scrollback>} */ this.scrollbacks = new Map();
    /** @type {Map<string, {cols:number, rows:number}>} */ this.sizes = new Map();
    /** @type {Set<string>} agents the user stopped (their late hooks are ignored) */
    this.userStopped = new Set();
    this.coreUrl = '';
    this.token = '';
    this.settingsPath = '';
    /** @type {NodeJS.Timeout|null} */ this.ticker = null;
    this.lastUsageScan = 0;
    /** @type {Set<string>} agents to resume as soon as their process has exited (agents.restart) */
    this.restartPending = new Set();
    this.library = new Library(this);
    this.dashboards = new Dashboards(this);
    this.codeburn = new CodeBurn({ home: this.home, env: this.env, uiSettings: () => this.uiSettings() }); // v7
    this.activity = new Activity(this);
    this.external = new External(this);
    this.statusline = new StatusLine(this); // v4: status-line relay -> usage (track A)
    // v5 (M5): worktrees (track A), tasks + routing (B), review gate (C), loadout (D)
    this.worktrees = new Worktrees(this);
    this.tasks = new Tasks(this);
    this.review = new Review(this);
    this.loadout = new Loadout(this);
    this.delegate = new Delegate(this); // agents that start agents
    this.toolState = new ToolStates(this); // can Claude and Codex be started (orchestrate/choose.js)
    /** @type {Map<string, NodeJS.Timeout>} pending screen reads for status.prompt */
    this.promptTimers = new Map();
    /** @type {Map<string, {at: number, tool: string, input: any, payload: any}>} the PermissionRequest the status shows, per agent */
    this.lastPermission = new Map();
    /** @type {Map<string, Array<{sid: string, key: string, payload: any, answered?: boolean}>>} permission prompts, oldest first; answered: in the app, its tool has not ended yet */
    this.waiting = new Map();
    /** Whether a claude.ai login exists (login.js); asked once in the background, see checkLogin(). */
    /** @type {Map<string, {since: number, last: number}>} output times of custom commands */
    this.customOut = new Map();
    this.login = new LoginCheck({ env: this.env, command: () => baseCommand(this.env) });
  }

  /** Load saved state. Agents whose process is gone (all of them, after a restart) become stopped. */
  start() {
    fs.mkdirSync(this.home, { recursive: true });
    this.settingsPath = ensureSettings(this.home);
    const data = this.store.load();
    for (const s of data.spaces) if (s && s.id) this.spaces.set(s.id, s);
    const now = Date.now();
    for (const a of data.agents) {
      if (!a || !a.id) continue;
      this.agents.set(a.id, a);
      let st = data.status[a.id] || newStatus(a.id, now);
      st = { ...newStatus(a.id, now), ...st, agentId: a.id };
      if (st.state !== 'exited' && st.state !== 'stopped') st = withState(st, 'stopped', { tool: '' }, now);
      this.status.set(a.id, st);
      this.rt.set(a.id, { ...newRuntime(), ...(data.runtime[a.id] || {}), stuck: false });
    }
    this.fixRoles();
    this.store.bind(() => this.snapshot());
    this.store.saveNow();
    this.ticker = setInterval(() => this.tick(), this.tickMs);
    this.ticker.unref();
    this.activity.start();
    this.external.start();
    this.statusline.start();
    this.worktrees.start();
    this.review.start();
    this.tasks.start();
    this.checkLogin();
  }

  /** @param {string} url @param {string} token */
  setEndpoint(url, token) {
    this.coreUrl = url;
    this.token = token;
  }

  snapshot() {
    const status = {};
    const runtime = {};
    for (const [id, s] of this.status) status[id] = s;
    for (const [id, r] of this.rt) runtime[id] = { ...r, stuck: undefined };
    return { spaces: [...this.spaces.values()], agents: [...this.agents.values()], status, runtime };
  }

  // ---- events ------------------------------------------------------------------------------

  /** @param {string} event @param {any} data */
  broadcast(event, data) { this.emit('broadcast', event, data); }

  /** @param {string} title @param {string} body @param {string} agentId @param {'needs_you'|'done'|'exited'|'info'} kind */
  notify(title, body, agentId, kind) { this.broadcast('notify', { title, body, agentId, kind }); }

  /**
   * The one place an agent's status changes.
   * @param {string} id
   * @param {(s: AgentStatus, r: Runtime) => {status: AgentStatus, rt?: Runtime}|null} fn  return null for no change
   * @param {{event?: string}} [info]
   */
  update(id, fn, info = {}) {
    const before = this.status.get(id);
    const rtBefore = this.rt.get(id);
    if (!before || !rtBefore) return null;
    const out = fn(before, rtBefore);
    if (!out) return before;
    const rt = out.rt || rtBefore;
    // status.prompt always matches the screen at the moment the status changes.
    const after = this.withPrompt(id, out.status, rt);
    this.status.set(id, after);
    this.rt.set(id, rt);
    // A state change (working → idle, → needs_you, …) is on disk before anyone hears of it. On
    // Windows every stop of the core is a hard kill (no SIGTERM), so a debounced save would lose
    // the last turn. Tool details and usage still come in bursts: those are saved soon after.
    let saved = false;
    if (after.state !== before.state) {
      try { this.store.saveNow(); saved = true; } catch { /* file held open: retried below */ }
    }
    if (!saved) this.store.saveSoon();
    this.broadcast('agent.status', after);
    this.alert(id, before, after, rtBefore, info.event);
    return after;
  }

  /** Native notifications: an agent starts needing you, or a long turn ends. */
  alert(id, before, after, rtBefore, event) {
    const agent = this.agents.get(id);
    const tool = agent && agent.provider && PROVIDERS.find((x) => x.id === agent.provider);
    const name = agent ? `${agent.name}${tool ? ` (${tool.label})` : ''}` : id;
    if (after.state === 'needs_you' && before.state !== 'needs_you') {
      this.notify(`${name} needs you`, after.message || 'Waiting for you', id, 'needs_you');
    } else if ((event === 'Stop' || event === 'SubagentStop') && after.state === 'idle'
      && (rtBefore.doneFrom || rtBefore.turnStartedAt)) {
      // A turn whose background subagents still ran at Stop is done when the last one ends.
      const took = after.updatedAt - (rtBefore.doneFrom || rtBefore.turnStartedAt);
      if (took >= this.longTurnMs) {
        const secs = Math.floor(took / 1000);
        const m = Math.floor(secs / 60);
        const s = String(secs % 60).padStart(2, '0');
        this.notify(`${name} is done (${m}m${s}s)`, after.lastPrompt || 'Finished its turn', id, 'done');
      }
    }
  }

  // ---- hooks -------------------------------------------------------------------------------

  /**
   * A hook event from hook.js. Applied synchronously, before the HTTP response is sent.
   * @param {string} id @param {string} event @param {any} payload
   * @returns {boolean} false if the agent is unknown
   */
  handleHook(id, event, payload) {
    if (!this.agents.has(id)) return false;
    const term = this.terms.get(id);
    const live = term && term.running;
    // Late hooks from a process that is gone must not resurrect it. A natural exit's
    // SessionEnd can race the process exit, so that one is still accepted.
    if (!live && (event !== 'SessionEnd' || this.userStopped.has(id))) return true;
    this.takeSessionId(id, event, payload);
    if (/** @type {Agent} */ (this.agents.get(id)).provider === 'codex') payload = normalizePayload(payload);
    /** @type {any} */
    let ctx = {};
    try { ctx = this.activity.onHook(id, event, payload) || {}; } catch { /* the log never breaks status */ }
    // One of Claude's hidden helpers ended (see Activity): it changes nothing the user sees.
    if (ctx.internal) return true;
    try { this.tasks.onHook(id, event, payload); } catch { /* v5 (track B): tasks never break status */ }
    try { this.delegate.onHook(id, event, payload); } catch { /* nor does this */ }
    try { this.review.onHook(id, event, payload); } catch { /* v5 (track C): the review gate never breaks status */ }
    this.update(id, (s, r) => {
      const out = this.applyHook(id, s, r, event, payload, ctx);
      out.rt.stuck = false;
      if (event === 'Stop') out.rt.turnStartedAt = 0;
      const u = out.rt.transcriptPath ? this.readUsage(id, out.rt.transcriptPath) : null;
      if (u) out.status.usage = u;
      // Keep the turn start for alert(), which reads it from the "before" runtime.
      return out;
    }, { event });
    if (event === 'Stop') { try { this.worktrees.onStop(id); } catch { /* git status is best effort */ } }
    return true;
  }

  /**
   * Output of a custom command. It is working once output has kept coming for a while; a short burst is only the
   * echo of a key or one redraw.
   * @param {string} id
   */
  customOutput(id) {
    const now = Date.now();
    const o = this.customOut.get(id);
    const since = o && now - o.last < CUSTOM_QUIET_MS ? o.since : now;
    this.customOut.set(id, { since, last: now });
    const s = this.status.get(id);
    if (s && s.state === 'idle' && now - since > CUSTOM_BUSY_MS) this.update(id, (st) => ({ status: withState(st, 'working', {}, now) }));
  }

  /** Codex makes its own session id (a new one after /clear or a fork): keep it, to resume the same conversation. */
  takeSessionId(/** @type {string} */ id, /** @type {string} */ event, /** @type {any} */ payload) {
    const a = this.agents.get(id);
    const sid = payload && payload.session_id;
    if (!a || a.provider !== 'codex' || event !== 'SessionStart' || typeof sid !== 'string' || !/^[0-9a-f-]{36}$/i.test(sid) || sid === a.sessionId) return;
    a.sessionId = sid;
    this.store.saveNow();
    this.broadcast('agent.updated', { agent: a });
  }

  /**
   * v4: a status-line update from the relay (POST /statusline). Never throws into the relay.
   * @param {string} id @param {any} payload
   * @returns {boolean} false if the agent is unknown
   */
  handleStatusLine(id, payload) {
    if (!this.agents.has(id)) return false;
    try { this.statusline.handle(id, payload); } catch { /* the status line never breaks the core */ }
    return true;
  }

  // ---- timers ------------------------------------------------------------------------------

  tick() {
    const now = Date.now();
    const scanUsage = now - this.lastUsageScan > 5000;
    if (scanUsage) this.lastUsageScan = now;
    for (const [id, term] of this.terms) {
      if (!term.running) continue;
      // Output may have stopped before the last redraw was read (no more data events to trigger it).
      const st0 = this.status.get(id);
      if (st0 && st0.state === 'needs_you') this.refreshPrompt(id);
      const s = this.status.get(id);
      const r = this.rt.get(id);
      if (!s || !r) continue;
      const agent = this.agents.get(id);
      if (agent && agent.provider === 'custom') {
        // No hooks: quiet for a moment means it is done or waits for input.
        const out = this.customOut.get(id);
        if (s.state !== 'idle' && now - (out ? out.last : r.launchAt) > CUSTOM_QUIET_MS) this.update(id, (st) => ({ status: withState(st, 'idle', {}, now) }));
        continue;
      }
      if (agent && agent.provider === 'codex' && !r.hookSinceLaunch && (r.stuck || s.state === 'starting' && !agent.prompt)
        && codexReady(term.screenText())) {
        // Codex sends its first hook with the first prompt: until then its input line says it is ready.
        this.update(id, (st, rt) => ({ status: withState(st, 'idle', {}, now), rt: { ...rt, stuck: false } }));
      } else if (s.state === 'starting' && !r.hookSinceLaunch && now - r.launchAt > this.stuckMs) {
        // No hook since launch: Claude is probably on a screen (trust folder, login, update).
        this.update(id, (st, rt) => ({
          status: withState(st, 'needs_you', { message: /** @type {Agent} */ (this.agents.get(id)).provider === 'codex' ? CODEX_STUCK_MESSAGE : STUCK_MESSAGE, needsSince: rt.launchAt || now }, now),
          rt: { ...rt, stuck: true },
        }));
      } else if (s.state === 'needs_you' && s.permission && now - (r.permAt || s.needsSince || 0) > this.promptGoneMs
        && this.promptGone(term)) {
        // Answered inside the terminal (e.g. Esc): no hook fires for that.
        const subs = this.activity.onPromptGone(id);
        this.waiting.delete(id);
        this.update(id, (st, rt) => ({ status: restingStatus(st, subs, now), rt: { ...rt, answeredAt: now, turnStartedAt: 0 } }));
      } else if (scanUsage && r.transcriptPath && s.state === 'working') {
        const u = this.readUsage(id, r.transcriptPath);
        if (u && JSON.stringify(u) !== JSON.stringify(s.usage)) {
          this.update(id, (st) => ({ status: { ...st, usage: u, updatedAt: now } }));
        }
      }
    }
  }

  // ---- the permission prompt on screen (status.prompt) -------------------------------------

  /** Waiting on a permission prompt: a PermissionRequest, or (older Claude) a "needs your permission" Notification. @param {AgentStatus} s */
  static permissionStatus(s) {
    return Boolean(s && s.state === 'needs_you' && (s.permission || /permission/i.test(s.message || '')));
  }

  /**
   * The prompt on the agent's screen right now, or null (none, or one the parser can't read).
   * The fingerprint is salted with the agent and its last PermissionRequest, so the same prompt
   * asked again, or by another agent, gets another id.
   * @param {string} id @param {AgentStatus} s @param {Runtime} r
   */
  promptFor(id, s, r) {
    if (!Core.permissionStatus(s)) return null;
    const term = this.terms.get(id);
    if (!term || !term.running) return null;
    const agent = this.agents.get(id);
    if (agent && agent.provider === 'codex') {
      const h = this.lastPermission.get(id);
      const hook = h && r && h.at === r.permAt ? h : undefined;
      return friendlyPrompt(parseCodexPrompt(term.screenText(), { salt: `${id}:${(r && r.permAt) || 0}`, hook }), hook && hook.input);
    }
    const p = parsePrompt(term.screenText(), { salt: `${id}:${(r && r.permAt) || 0}`, fallback: this.hookPromptFallback(id, r) });
    const h = this.lastPermission.get(id);
    return friendlyPrompt(p, h && r && h.at === r.permAt && h.tool === CREATE ? h.input : null);
  }

  /**
   * applyEvent, plus the order of permission prompts. Subagents can ask at the same time: Claude shows
   * the oldest prompt and queues the rest, and sends no new hook when the next one comes up. So the status
   * stays on the first, and the next takes its place once that one is answered, or when Claude's "needs your
   * permission" notice says a prompt is still up.
   * @param {string} id @param {AgentStatus} s @param {Runtime} r @param {string} event @param {any} payload @param {any} ctx
   */
  applyHook(id, s, r, event, payload, ctx) {
    const now = Date.now();
    const p = payload && typeof payload === 'object' ? payload : {};
    const sid = typeof p.agent_id === 'string' ? p.agent_id : '';
    const key = `${sid}\n${p.tool_name || ''}\n${JSON.stringify(p.tool_input) || ''}`;
    let list = this.waiting.get(id) || [];
    const before = list.length;
    if (event === 'PermissionRequest') list = [...list.filter((w) => w.key !== key), { sid, key, payload: p }];
    else if (event === 'PostToolUse') list = list.filter((w) => w.key !== key);
    else if (event === 'SubagentStop') list = list.filter((w) => w.sid !== sid);
    else if (event === 'Stop') list = list.filter((w) => w.sid);
    else if (event === 'SessionStart' || event === 'SessionEnd') list = [];
    this.waiting.set(id, list);

    if (event === 'PermissionRequest' && s.state === 'needs_you' && s.permission && (s.askedBy || '') !== sid) {
      return { status: { ...s, ...(ctx.subagents ? { subagents: ctx.subagents } : {}), updatedAt: now }, rt: { ...r, hookSinceLaunch: true } };
    }
    let out = applyEvent(s, r, event, p, now, ctx);
    if (event === 'PermissionRequest') this.rememberPermission(id, out.rt.permAt, p);
    const notice = event === 'Notification' && /permission/i.test(p.message || '');
    const up = list.find((w) => !w.answered);
    if (up && out.status.state !== 'needs_you' && (notice || list.length < before)) {
      const next = up.payload;
      out = applyEvent(out.status, out.rt, 'PermissionRequest', next, now, ctx);
      this.rememberPermission(id, out.rt.permAt, next);
    }
    return out;
  }

  /** The prompt the status shows was answered in the app. @param {string} id */
  markAnswered(id) {
    const h = this.lastPermission.get(id);
    for (const w of this.waiting.get(id) || []) if (h && w.payload === h.payload) w.answered = true;
  }

  /** Keep the last PermissionRequest payload (see hookPromptFallback). @param {string} id @param {number} at @param {any} payload */
  rememberPermission(id, at, payload) {
    const p = payload && typeof payload === 'object' ? payload : {};
    this.lastPermission.set(id, { at, tool: String(p.tool_name || ''), input: p.tool_input, payload });
  }

  /**
   * Tool and detail from the last PermissionRequest hook, for a screen whose header scrolled away.
   * Only while that request is the current one (r.permAt). `others`: the tools of the other prompts waiting,
   * so the parser refuses when the one on screen could be one of them ("Allow" would approve a command the
   * user never saw).
   * @param {string} id @param {Runtime} r @returns {{tool: string, detail: string, others: string[]}|undefined}
   */
  hookPromptFallback(id, r) {
    const h = this.lastPermission.get(id);
    if (!h || !r || h.at !== r.permAt || !h.tool) return undefined;
    const ti = h.input && typeof h.input === 'object' ? h.input : {};
    const key = ['command', 'file_path', 'notebook_path', 'url'].find((k) => typeof ti[k] === 'string' && ti[k]);
    const detail = h.tool === CREATE ? describe(ti) : key ? ti[key] : /^mcp__/.test(h.tool) ? JSON.stringify(ti) : '';
    const others = (this.waiting.get(id) || []).filter((w) => !w.answered && w.payload !== h.payload).map((w) => String(w.payload.tool_name || ''));
    return detail ? { tool: h.tool, detail: String(detail).slice(0, 2000), others } : undefined;
  }

  /** s with prompt (and permission) set from the screen, or prompt removed. Returns s itself when nothing changes. */
  withPrompt(id, s, r) {
    const p = this.promptFor(id, s, r);
    if (!p) {
      if (!s.prompt) return s;
      const out = { ...s };
      delete out.prompt;
      return out;
    }
    if (s.prompt && s.prompt.id === p.id && s.permission) return s;
    return { ...s, prompt: p, permission: true };
  }

  /** Re-read the prompt and publish a status change if it differs. @param {string} id */
  refreshPrompt(id) {
    const s = this.status.get(id);
    const r = this.rt.get(id);
    if (!s || !r) return;
    if (this.withPrompt(id, s, r) === s) return;
    this.update(id, (st) => ({ status: { ...st, updatedAt: Date.now() } }));
  }

  /** Terminal output while the agent needs you: read the screen once the burst is parsed. @param {string} id @param {AgentTerminal} term */
  schedulePromptRead(id, term) {
    const s = this.status.get(id);
    if (!s || s.state !== 'needs_you' || this.promptTimers.has(id)) return;
    const t = setTimeout(() => {
      this.promptTimers.delete(id);
      if (this.terms.get(id) !== term || !term.running) return;
      this.flushScreen(term).then(() => { if (this.terms.get(id) === term) this.refreshPrompt(id); });
    }, PROMPT_READ_MS);
    t.unref();
    this.promptTimers.set(id, t);
  }

  /**
   * Resolves true once the headless screen has parsed every byte received so far; false if it
   * didn't within a moment (huge backlog, terminal gone).
   * @param {AgentTerminal} term @returns {Promise<boolean>}
   */
  flushScreen(term) {
    return new Promise((resolve) => {
      const t = setTimeout(() => resolve(false), 1000);
      t.unref();
      try { term.screen.write('', () => { clearTimeout(t); resolve(true); }); } catch { clearTimeout(t); resolve(false); }
    });
  }

  /** @param {AgentTerminal} term */
  promptGone(term) {
    const screen = term.screenText().toLowerCase();
    return Boolean(screen.trim()) && !PROMPT_MARKERS.some((m) => screen.includes(m));
  }

  // ---- spaces ------------------------------------------------------------------------------

  spacesList() { return [...this.spaces.values()]; }

  spacesAdd(params) {
    const p = params && params.path;
    if (typeof p !== 'string' || !p.trim()) throw new RpcError(ERRORS.BAD_REQUEST, 'path is required');
    const abs = path.resolve(p);
    let st;
    try { st = fs.statSync(abs); } catch { throw new RpcError(ERRORS.BAD_REQUEST, `folder not found: ${abs}`); }
    if (!st.isDirectory()) throw new RpcError(ERRORS.BAD_REQUEST, `not a folder: ${abs}`);
    const same = (a, b) => (process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b);
    for (const s of this.spaces.values()) if (same(s.path, abs)) return s;
    const name = typeof params.name === 'string' && params.name.trim() ? params.name.trim() : path.basename(abs) || abs;
    const id = this.uniqueId(slug(name) || 'space', this.spaces);
    const space = { id, name, path: abs, createdAt: Date.now() };
    this.spaces.set(id, space);
    this.store.saveNow();
    this.broadcast('space.changed', { spaces: this.spacesList() });
    return space;
  }

  /**
   * v5 spaces.update: merge settings (a key set to null is removed). Validated here; tracks read them.
   * @param {any} params
   */
  spacesUpdate(params) {
    const space = this.spaces.get(params && params.id);
    if (!space) throw new RpcError(ERRORS.NOT_FOUND, `no space ${params && params.id}`);
    const patch = params.settings;
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw new RpcError(ERRORS.BAD_REQUEST, 'settings must be an object');
    const next = { ...(space.settings || {}) };
    for (const [k, v] of Object.entries(patch)) {
      if (v === null) { delete next[k]; continue; }
      next[k] = validSpaceSetting(k, v);
    }
    const updated = { ...space, settings: next };
    if (!Object.keys(next).length) delete updated.settings;
    this.spaces.set(space.id, updated);
    this.store.saveNow();
    this.broadcast('space.changed', { spaces: this.spacesList() });
    return updated;
  }

  spacesRemove(params) {
    const id = params && params.id;
    if (!this.spaces.has(id)) throw new RpcError(ERRORS.NOT_FOUND, `no space ${id}`);
    this.spaces.delete(id);
    this.store.saveNow();
    this.broadcast('space.changed', { spaces: this.spacesList() });
    return true;
  }

  /** @param {string} base @param {Map<string, any>} map */
  uniqueId(base, map) {
    let id = base;
    for (let n = 2; map.has(id); n++) id = `${base}-${n}`;
    return id;
  }

  // ---- agents ------------------------------------------------------------------------------

  agentsList() {
    return [...this.agents.values()].map((agent) => ({ agent, status: this.status.get(agent.id), running: this.isRunning(agent.id) }));
  }

  isRunning(id) {
    const t = this.terms.get(id);
    return Boolean(t && t.running);
  }

  /** @param {string} id */
  getAgent(id) {
    const a = typeof id === 'string' ? this.agents.get(id) : undefined;
    if (!a) throw new RpcError(ERRORS.NOT_FOUND, `no agent ${id}`);
    return a;
  }

  /** @param {string} id */
  runningTerm(id) {
    this.getAgent(id);
    const t = this.terms.get(id);
    if (!t || !t.running) throw new RpcError(ERRORS.NOT_RUNNING, `agent ${id} is not running`);
    return t;
  }

  /**
   * @param {any} params agents.create
   * @param {{createdBy?: string, picked?: any}} [opts] only from inside the core: the agent that asked for it, '' for the
   *   task queue; picked: why this tool (orchestrate/choose.js)
   */
  agentsCreate(params, opts = {}) {
    params = params || {};
    const space = this.spaces.get(params.spaceId);
    if (!space) throw new RpcError(ERRORS.NOT_FOUND, `no space ${params.spaceId}`);
    const provider = params.provider === undefined || params.provider === null ? 'claude' : params.provider;
    if (!PROVIDERS.some((x) => x.id === provider)) throw new RpcError(ERRORS.BAD_REQUEST, `unknown provider ${provider}`);
    const command = typeof params.command === 'string' ? params.command.trim() : '';
    if (provider === 'custom' && !command) throw new RpcError(ERRORS.BAD_REQUEST, 'command must not be empty');
    for (const k of ['name', 'prompt', 'model', 'effort', 'mode']) {
      if (params[k] !== undefined && params[k] !== null && typeof params[k] !== 'string') throw new RpcError(ERRORS.BAD_REQUEST, `${k} must be a string`);
    }
    // v5: worktree true = the core makes one (track A); a string = an existing folder (v1)
    if (params.worktree !== undefined && params.worktree !== null && params.worktree !== false && params.worktree !== true && typeof params.worktree !== 'string') {
      throw new RpcError(ERRORS.BAD_REQUEST, 'worktree must be true or a path');
    }
    let role = null;
    if (params.role !== undefined && params.role !== null) {
      role = normalizeRole(params.role);
      if (!role) throw new RpcError(ERRORS.BAD_REQUEST, 'role must be { id } with a known id, or { id: "custom", label }');
    }
    // The first agent of a space is its Main unless another role was asked for.
    const hasMain = [...this.agents.values()].some((a) => a.spaceId === space.id && a.role && a.role.id === 'main');
    if (!role) role = roleOf(hasMain ? 'worker' : 'main');
    let cwd = space.path;
    const name = (params.name || '').trim() || 'agent';
    const id = this.uniqueId(deviceSafe(slug(name) || 'agent'), this.agents);
    /** @type {{cwd: string, branch: string, base: string}|null} */
    let made = null;
    if (params.worktree === true) {
      made = this.worktrees.create(id, space);
      cwd = made.cwd;
    } else if (params.worktree) {
      cwd = path.resolve(params.worktree);
      if (!fs.existsSync(cwd)) throw new RpcError(ERRORS.BAD_REQUEST, `worktree not found: ${cwd}`);
    }
    /** @type {Agent} */
    const agent = {
      id,
      spaceId: space.id,
      name,
      cwd,
      ...(provider === 'claude' ? {} : { provider }),
      ...(provider === 'custom' ? { command } : {}),
      sessionId: provider === 'claude' ? crypto.randomUUID() : '',
      model: params.model || '',
      effort: params.effort || '',
      mode: params.mode || '',
      prompt: params.prompt || '',
      role,
      createdAt: Date.now(),
      ...(opts.createdBy === undefined ? {} : { createdBy: opts.createdBy }),
      ...(opts.picked ? { picked: opts.picked } : {}),
    };
    if (params.worktree) agent.worktree = cwd;
    if (made) agent.branch = made.branch;
    const demoted = role.id === 'main' ? this.demoteMain(space.id) : [];
    this.agents.set(agent.id, agent);
    this.status.set(agent.id, newStatus(agent.id));
    this.rt.set(agent.id, newRuntime());
    this.store.saveNow();
    this.broadcast('agent.created', { agent, status: this.status.get(agent.id) });
    for (const a of demoted) this.broadcast('agent.updated', { agent: a });
    this.launch(agent, { resume: false });
    return agent;
  }

  /**
   * v3 external.takeOver: a conversation started outside the app becomes an agent here, resumed
   * with `claude --resume <sessionId>` in its own cwd. The caller has already ended the outside process.
   * @param {{spaceId: string, name: string, cwd: string, sessionId: string, transcriptPath?: string, log?: {entries?: any[], subagents?: any[]}}} p  log: what the app showed for it outside (carried over)
   * @returns {Agent}
   */
  adoptSession(p) {
    const space = this.spaces.get(p.spaceId);
    if (!space) throw new RpcError(ERRORS.NOT_FOUND, `no space ${p.spaceId}`);
    const hasMain = [...this.agents.values()].some((a) => a.spaceId === space.id && a.role && a.role.id === 'main');
    const name = String(p.name || '').trim().slice(0, 80) || 'agent';
    /** @type {Agent} */
    const agent = {
      id: this.uniqueId(slug(name) || 'agent', this.agents),
      spaceId: space.id, name, cwd: path.resolve(p.cwd), sessionId: p.sessionId,
      model: '', effort: '', mode: '', prompt: '', role: roleOf(hasMain ? 'worker' : 'main'), createdAt: Date.now(),
    };
    this.agents.set(agent.id, agent);
    this.status.set(agent.id, newStatus(agent.id));
    // launch() resumes only when it can find the transcript: tell it where the outside session kept it.
    this.rt.set(agent.id, { ...newRuntime(), transcriptPath: p.transcriptPath || '' });
    // Its activity log so far (what the app showed while it ran outside) carries over.
    if (p.log) {
      try {
        this.activity.adopt(agent.id, p.log);
        const st = this.status.get(agent.id);
        if (st) this.status.set(agent.id, { ...st, subagents: this.activity.load(agent.id).counts() });
      } catch { /* the log is a convenience */ }
    }
    this.store.saveNow();
    this.broadcast('agent.created', { agent, status: this.status.get(agent.id) });
    this.launch(agent, { resume: true });
    return agent;
  }

  // ---- roles ------------------------------------------------------------------------------------

  /** Make every agent of a space that is Main a Worker. @param {string} spaceId @returns {Agent[]} the changed agents */
  demoteMain(spaceId) {
    const out = [];
    for (const a of this.agents.values()) {
      if (a.spaceId !== spaceId || !a.role || a.role.id !== 'main') continue;
      a.role = roleOf('worker');
      out.push(a);
    }
    return out;
  }

  /**
   * Every agent has a role, and every space with agents has exactly one Main (the oldest wins).
   * Run on load (state from before roles existed) and after an agent is removed.
   * @returns {Agent[]} agents whose role changed
   */
  fixRoles() {
    const changed = new Set();
    const bySpace = new Map();
    for (const a of this.agents.values()) {
      const r = normalizeRole(a.role);
      if (!r) { a.role = roleOf('worker'); changed.add(a); } else if (JSON.stringify(r) !== JSON.stringify(a.role)) { a.role = r; changed.add(a); }
      if (!bySpace.has(a.spaceId)) bySpace.set(a.spaceId, []);
      bySpace.get(a.spaceId).push(a);
    }
    for (const list of bySpace.values()) {
      list.sort((x, y) => (x.createdAt || 0) - (y.createdAt || 0));
      const mains = list.filter((a) => a.role.id === 'main');
      const keep = mains.length ? mains[0] : list[0];
      for (const a of list) {
        const want = a === keep ? 'main' : (a.role.id === 'main' ? 'worker' : a.role.id);
        if (want !== a.role.id) { a.role = roleOf(want); changed.add(a); }
      }
    }
    return [...changed];
  }

  agentsUpdate(params) {
    const agent = this.getAgent(params && params.id);
    let name = agent.name;
    if (params.name !== undefined) {
      if (typeof params.name !== 'string' || !params.name.trim()) throw new RpcError(ERRORS.BAD_REQUEST, 'name must be a non-empty string');
      name = params.name.trim().slice(0, 80);
    }
    let role = agent.role;
    if (params.role !== undefined) {
      const r = normalizeRole(params.role);
      if (!r) throw new RpcError(ERRORS.BAD_REQUEST, 'role must be { id } with a known id, or { id: "custom", label }');
      role = r;
    }
    const others = [];
    if (role.id === 'main' && agent.role.id !== 'main') others.push(...this.demoteMain(agent.spaceId));
    agent.name = name;
    agent.role = role;
    // Taking Main away from the only Main gives it to the oldest other agent (one Main per space).
    others.push(...this.fixRoles().filter((a) => a !== agent));
    this.store.saveNow();
    this.broadcast('agent.updated', { agent });
    for (const a of new Set(others)) if (a !== agent) this.broadcast('agent.updated', { agent: a });
    return agent;
  }

  /** Stop and resume the same conversation, e.g. so it picks up changed plugins. */
  agentsRestart(params) {
    const agent = this.getAgent(params && params.id);
    const term = this.terms.get(agent.id);
    if (!term || !term.running) {
      this.launch(agent, { resume: true });
      return true;
    }
    this.restartPending.add(agent.id);
    this.agentsStop({ id: agent.id });
    return true;
  }

  /** Stop every agent and ask the process to exit (index.js listens for 'shutdown-request'). */
  coreShutdown() {
    setImmediate(() => this.emit('shutdown-request'));
    return true;
  }

  /** @param {Agent} agent @param {{resume: boolean, prompt?: string}} opts prompt: with resume, the next message */
  launch(agent, opts) {
    const r = this.rt.get(agent.id) || newRuntime();
    const transcript = r.transcriptPath && fs.existsSync(r.transcriptPath) ? r.transcriptPath
      : fs.existsSync(defaultTranscriptPath(agent.cwd, agent.sessionId, this.env)) ? defaultTranscriptPath(agent.cwd, agent.sessionId, this.env) : '';
    // Resume only with a transcript; otherwise (e.g. closed on a setup screen) start fresh with the same id and resend the task.
    const resume = opts.resume && Boolean(transcript);
    this.checkLogin();
    const codex = agent.provider === 'codex';
    const custom = agent.provider === 'custom';
    // A Codex that never started has no conversation to resume: start it again with its prompt.
    const before = this.status.get(agent.id);
    const neverRan = codex && !agent.sessionId && /^Could not start /.test((before && before.detail) || '');
    const sl = this.statusLineLaunch(agent); // also writes the hook launcher, which Codex uses too
    let more = { args: /** @type {string[]} */ ([]), settingsPath: sl.settingsPath };
    try { more = this.delegate.launchFor(agent, sl.settingsPath); } catch { /* the agent starts without the tools */ }
    const prompt = resume ? opts.prompt || '' : [agent.prompt, opts.prompt].filter(Boolean).join('\n\n');
    const args = custom ? [] : codex
      ? codexArgs(agent, { resume: opts.resume && !neverRan, launcher: path.join(this.home, launcherName()), prompt: agent.prompt, followUp: opts.prompt, extra: more.args })
      : claudeArgs(agent, { resume, settingsPath: more.settingsPath, prompt });
    // Extra flags go before the prompt, which stays the last argument.
    const at = !custom && prompt ? args.length - 1 : args.length;
    if (!codex && !custom) args.splice(at, 0, ...more.args);
    if (!codex && !custom) try { args.splice(at, 0, ...this.loadout.launchArgs(agent)); } catch { /* a broken loadout never blocks a launch */ }
    // Main starts with our ready-made subagents.
    const crew = !codex && !custom && agent.role && agent.role.id === 'main' ? crewArgs(this.spaces.get(agent.spaceId), this.uiSettings()) : [];
    const now = Date.now();
    this.userStopped.delete(agent.id);
    this.update(agent.id, (s, rt) => ({
      status: withState(s, 'starting', { tool: '', detail: '' }, now),
      rt: { ...rt, launchAt: now, hookSinceLaunch: false, stuck: false, turnStartedAt: 0 },
    }));
    let spec;
    let term;
    try {
      const base = custom ? splitCommand(agent.command || '') : codex ? codexCommand(this.env) : baseCommand(this.env);
      const o = { env: this.env, cwd: agent.cwd, custom };
      spec = spawnSpec(base, [...args.slice(0, at), ...crew, ...args.slice(at)], o);
      // With a long prompt the subagents may not fit on a Windows command line: Main then starts without them.
      if (crew.length && spec.tooLong) spec = spawnSpec(base, args, o);
      let sb = this.scrollbacks.get(agent.id);
      if (!sb) { sb = new Scrollback(); this.scrollbacks.set(agent.id, sb); }
      const size = this.sizes.get(agent.id) || { cols: 120, rows: 32 };
      term = new AgentTerminal({ file: spec.file, args: spec.args, cwd: agent.cwd, env: this.agentEnv(agent, sl.env), scrollback: sb, ...size });
    } catch (e) {
      const msg = `Could not start ${custom ? agent.command : codex ? 'Codex' : 'Claude'}: ${/** @type {Error} */ (e).message}`;
      this.update(agent.id, (s) => ({ status: withState(s, 'exited', { detail: msg }) }));
      // Its terminal would stay empty: say there too what went wrong.
      const line = `\r\n${msg}\r\n`;
      const sb = this.scrollbacks.get(agent.id) || new Scrollback();
      this.scrollbacks.set(agent.id, sb);
      sb.push(line);
      this.emit('output', agent.id, line);
      this.broadcast('agent.exit', { id: agent.id, code: -1 });
      return;
    }
    this.terms.set(agent.id, term);
    term.on('data', (data) => { this.emit('output', agent.id, data); if (custom) this.customOutput(agent.id); this.schedulePromptRead(agent.id, term); });
    term.on('exit', (code) => this.onExit(agent.id, term, code));
  }

  /**
   * v4 (track A): the settings file for this agent (ours, with the user's status-line display options) and
   * the env the status-line relay needs to run the user's own status line. Never stops a launch.
   * @param {Agent} agent @returns {{settingsPath: string, env: Record<string, string>}}
   */
  statusLineLaunch(agent) {
    try { return this.statusline.prepare(agent, this.env); } catch { return { settingsPath: this.settingsPath, env: {} }; }
  }

  /**
   * v4 (track A): an agent's usage from its transcript, with what its status line reported folded in.
   * @param {string} id @param {string} file @returns {AgentStatus['usage']|null}
   */
  readUsage(id, file) {
    const a = this.agents.get(id);
    if (a && a.provider === 'codex') {
      const c = readCodexUsage(file);
      if (c && c.limits) this.statusline.codexLimits(id, c.limits);
      return c ? { ...c.usage, model: c.usage.model || a.model || '' } : null;
    }
    const u = this.usage.read(file, { windowFor: (model) => this.statusline.windowFor(id, model) });
    if (!u) return null;
    try { return this.statusline.merge(id, u); } catch { return u; }
  }

  /** The app's settings (<CC_HOME>/ui-settings.json), read on every launch; {} without a file. @returns {Record<string, any>} */
  uiSettings() {
    const s = readJson(path.join(this.home, 'ui-settings.json'));
    return s && typeof s === 'object' ? s : {};
  }

  /** "Use my Claude subscription". A missing file or key means on. */
  subscriptionOn() {
    return this.uiSettings().useSubscription !== false;
  }

  /**
   * Ask (in the background, never awaited) whether a claude.ai login exists, when a login key is set and no
   * gateway replaces Claude's login. LoginCheck runs one check at a time and keeps a known login.
   */
  checkLogin() {
    if (hasLoginKeys(this.env) && !gatewayInUse(this.env)) this.login.refresh();
  }

  /** @param {Agent} agent @param {Record<string, string>} [extra] (v4) the status-line relay's env */
  agentEnv(agent, extra = {}) {
    /** @type {NodeJS.ProcessEnv} */
    const env = { ...this.env };
    // Started from inside a Claude Code session (e.g. the app opened from a Claude Code terminal):
    // drop what that session sets for its own children, or every agent would think it is a
    // nested child session (no transcript, so no resume and no usage). User settings such as
    // CLAUDE_CODE_USE_BEDROCK pass through untouched.
    for (const k of PARENT_SESSION_VARS) delete env[k];
    // "Use my Claude subscription" (on by default): with a claude.ai login, the API key and auth token would make
    // Claude bill the API and disable /rc, so they are dropped. Not behind a gateway, and not without a login
    // (then the key is the only login, and it stays). The setting is read on every launch.
    if (this.subscriptionOn() && !gatewayInUse(this.env) && this.login.loggedIn === true) {
      for (const k of LOGIN_KEYS) delete env[k];
    }
    // The installed core runs on Electron with ELECTRON_RUN_AS_NODE=1. Claude must not inherit
    // it (it would break any Electron app Claude starts); the hook launcher sets it for hook.js.
    delete env.ELECTRON_RUN_AS_NODE;
    env.CC_AGENT_ID = agent.id;
    env.CC_CORE_URL = this.coreUrl;
    env.CC_TOKEN = this.token;
    // v4: what the status-line relay runs for the user; never inherited from whoever started the core.
    delete env.CC_STATUSLINE;
    delete env.CC_STATUSLINE_DEPTH;
    Object.assign(env, extra);
    // Another program sends no hooks: it gets no access to the core.
    if (agent.provider === 'custom') for (const k of ['CC_AGENT_ID', 'CC_CORE_URL', 'CC_TOKEN', 'CC_STATUSLINE']) delete env[k];
    return env;
  }

  /** @param {string} id @param {AgentTerminal} term @param {number} code */
  onExit(id, term, code) {
    if (this.terms.get(id) !== term) return; // an older process of a resumed agent
    this.terms.delete(id);
    term.dispose();
    this.broadcast('agent.exit', { id, code });
    const stopped = this.userStopped.has(id);
    this.update(id, (s) => {
      if (stopped) return s.state === 'stopped' ? null : { status: withState(s, 'stopped', { tool: '' }) };
      return s.state === 'exited' ? null : { status: withState(s, 'exited', { tool: '' }) };
    });
    if (this.restartPending.delete(id)) {
      const agent = this.agents.get(id);
      if (agent) this.launch(agent, { resume: true });
    }
    const gone = this.agents.get(id);
    if (gone) try { this.loadout.onSpaceIdle(gone.spaceId); } catch { /* best effort */ }
  }

  agentsStop(params) {
    const agent = this.getAgent(params && params.id);
    const term = this.terms.get(agent.id);
    this.userStopped.add(agent.id);
    if (term && term.running) {
      term.kill();
      if (process.platform !== 'win32') {
        // Something that ignores SIGHUP still has to go.
        setTimeout(() => { if (term.running) try { process.kill(term.pid, 'SIGKILL'); } catch { /* gone */ } }, 3000).unref();
      }
    }
    this.update(agent.id, (s) => (s.state === 'stopped' || s.state === 'exited' && !(term && term.running) ? null
      : { status: withState(s, 'stopped', { tool: '' }) }));
    return true;
  }

  agentsResume(params) {
    const agent = this.getAgent(params && params.id);
    if (this.isRunning(agent.id)) return true;
    this.launch(agent, { resume: true });
    return true;
  }

  agentsRemove(params) {
    const agent = this.getAgent(params && params.id);
    // v5: unmerged work in its worktree needs discard (track A throws UNMERGED); the worktree goes with the agent.
    this.worktrees.beforeRemove(agent, Boolean(params && params.discard));
    const term = this.terms.get(agent.id);
    this.userStopped.add(agent.id);
    if (term) {
      this.terms.delete(agent.id);
      term.kill();
      term.dispose();
    }
    this.agents.delete(agent.id);
    this.status.delete(agent.id);
    const r = this.rt.get(agent.id);
    if (r && r.transcriptPath) this.usage.forget(r.transcriptPath);
    this.rt.delete(agent.id);
    this.lastPermission.delete(agent.id);
    this.customOut.delete(agent.id);
    this.waiting.delete(agent.id);
    this.scrollbacks.delete(agent.id);
    this.sizes.delete(agent.id);
    const promoted = [...new Set([...this.fixRoles(), ...this.delegate.onAgentRemoved(agent.id)])];
    this.store.saveNow();
    try { this.activity.onRemove(agent.id); } catch { /* best effort */ }
    try { this.statusline.onRemove(agent.id); } catch { /* best effort */ }
    try { this.tasks.onAgentRemoved(agent.id); } catch { /* best effort */ }
    try { this.loadout.onSpaceIdle(agent.spaceId); } catch { /* best effort */ }
    this.broadcast('agent.removed', { id: agent.id });
    for (const a of promoted) this.broadcast('agent.updated', { agent: a });
    return true;
  }

  agentsInput(params) {
    if (!params || typeof params.data !== 'string') throw new RpcError(ERRORS.BAD_REQUEST, 'data must be a string');
    this.runningTerm(params.id).write(params.data);
    return true;
  }

  agentsSend(params) {
    if (!params || typeof params.text !== 'string') throw new RpcError(ERRORS.BAD_REQUEST, 'text must be a string');
    this.runningTerm(params.id).send(params.text);
    return true;
  }

  agentsResize(params) {
    params = params || {};
    const agent = this.getAgent(params.id);
    const cols = Number(params.cols);
    const rows = Number(params.rows);
    if (!Number.isInteger(cols) || !Number.isInteger(rows) || cols < 2 || rows < 1 || cols > 1000 || rows > 1000) {
      throw new RpcError(ERRORS.BAD_REQUEST, 'cols and rows must be whole numbers');
    }
    this.sizes.set(agent.id, { cols, rows });
    const t = this.terms.get(agent.id);
    if (t && t.running) t.resize(cols, rows);
    return true;
  }

  /** @returns {{replay: string}} */
  agentsAttach(params) {
    const agent = this.getAgent(params && params.id);
    const sb = this.scrollbacks.get(agent.id);
    return { replay: sb ? sb.toString() : '' };
  }

  /** Is a permission prompt on screen? Older Claude versions only send a Notification for it. */
  permissionPending(id) {
    return Core.permissionStatus(/** @type {AgentStatus} */ (this.status.get(id)));
  }

  /**
   * v2: the prompt the user answered (promptId) must still be the one on screen, read NOW; then
   * act(prompt) presses the key. The check and act run in one synchronous step after the screen
   * flush: nothing (another approve, a hook) can run in between.
   * @template T @param {string} id @param {AgentTerminal} term @param {string} promptId
   * @param {(p: import('./prompt').PermissionPrompt) => T} act @returns {Promise<T>}
   */
  async checkedPrompt(id, term, promptId, act) {
    const flushed = await this.flushScreen(term);
    if (this.terms.get(id) !== term || !term.running) throw new RpcError(ERRORS.NOT_RUNNING, `agent ${id} is not running`);
    if (!flushed) throw new RpcError(ERRORS.PROMPT_CHANGED, 'the screen is still changing; check the prompt again');
    if (!this.permissionPending(id)) throw new RpcError(ERRORS.NO_PERMISSION_PENDING, 'no permission prompt is waiting');
    const p = this.promptFor(id, /** @type {AgentStatus} */ (this.status.get(id)), /** @type {Runtime} */ (this.rt.get(id)));
    if (!p || p.id !== promptId) {
      this.refreshPrompt(id); // let the app see what is there now
      throw new RpcError(ERRORS.PROMPT_CHANGED, 'the prompt on screen is not the one you answered; check it again');
    }
    return act(p);
  }

  /** @param {any} params */
  answerParams(params) {
    if (!params || typeof params !== 'object') throw new RpcError(ERRORS.BAD_REQUEST, 'params required');
    if (params.promptId !== undefined && params.promptId !== null && (typeof params.promptId !== 'string' || !params.promptId)) {
      throw new RpcError(ERRORS.BAD_REQUEST, 'promptId must be a non-empty string');
    }
    return { id: params.id, promptId: typeof params.promptId === 'string' ? params.promptId : '' };
  }

  agentsApprove(params) {
    const { id, promptId } = this.answerParams(params);
    const choice = params.choice === undefined || params.choice === null ? 'allow' : params.choice;
    if (!APPROVE_CHOICES.includes(choice)) throw new RpcError(ERRORS.BAD_REQUEST, `choice must be one of ${APPROVE_CHOICES.join(', ')}`);
    const term = this.runningTerm(id);
    if (!this.permissionPending(id)) throw new RpcError(ERRORS.NO_PERMISSION_PENDING, 'no permission prompt is waiting');
    const answered = () => {
      const now = Date.now();
      this.markAnswered(id);
      this.update(id, (s, r) => ({ status: withState(s, 'working', {}, now), rt: { ...r, answeredAt: now } }));
      return true;
    };
    if (!promptId) {
      // v1: "1. Yes" is the first option. Anything else needs to know which prompt is on screen.
      if (choice !== 'allow') throw new RpcError(ERRORS.BAD_REQUEST, `choice ${choice} needs promptId`);
      term.write('1');
      return answered();
    }
    return this.checkedPrompt(id, term, promptId, (p) => {
      // By wording, never by position; no fallback to another option.
      const opts = p.options.filter((o) => o.kind === choice);
      if (opts.length !== 1) throw new RpcError(ERRORS.BAD_REQUEST, `this prompt has no ${choice === 'allow' ? '"Yes"' : '"don\'t ask again"'} option`);
      term.rawWrite(opts[0].key); // now, ahead of anything queued: the screen was checked a moment ago
      return answered();
    });
  }

  agentsDeny(params) {
    const { id, promptId } = this.answerParams(params);
    const term = this.runningTerm(id);
    if (!this.permissionPending(id)) throw new RpcError(ERRORS.NO_PERMISSION_PENDING, 'no permission prompt is waiting');
    const denied = () => {
      const now = Date.now();
      this.markAnswered(id);
      // Esc ends the turn; background subagents go on (the session stays working while they run).
      const subs = this.activity.onPromptGone(id);
      this.update(id, (s, r) => ({ status: restingStatus(s, subs, now), rt: { ...r, answeredAt: now, turnStartedAt: 0 } }));
      return true;
    };
    if (!promptId) {
      term.write('\x1b'); // Esc cancels; Claude then waits for instructions
      return denied();
    }
    return this.checkedPrompt(id, term, promptId, () => {
      term.rawWrite('\x1b');
      return denied();
    });
  }

  hello() { return { version: this.version, protocol: PROTOCOL_VERSION }; }

  /** Save, then end every agent process. */
  shutdown() {
    if (this.ticker) clearInterval(this.ticker);
    try { this.dashboards.shutdown(); } catch { /* best effort */ }
    try { this.activity.shutdown(); } catch { /* best effort */ }
    try { this.external.shutdown(); } catch { /* best effort */ }
    try { this.statusline.shutdown(); } catch { /* best effort */ }
    try { this.tasks.shutdown(); } catch { /* best effort */ }
    try { this.review.shutdown(); } catch { /* best effort */ }
    try { this.worktrees.shutdown(); } catch { /* best effort */ }
    try { this.loadout.dispose(); } catch { /* best effort */ }
    try { this.store.saveNow(); } catch { /* best effort */ }
    for (const [id, term] of this.terms) {
      this.userStopped.add(id);
      term.kill();
    }
  }
}

module.exports = { Core, RpcError, slug, defaultTranscriptPath, normalizeRole, STUCK_MESSAGE, PROMPT_MARKERS };
