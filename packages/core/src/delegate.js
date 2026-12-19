// @ts-check
'use strict';
/**
 * Agents that start agents: the `helmio` MCP server a Claude or Codex agent gets at launch (POST /mcp?agent=<id>).
 * Its tools: create_agent, get_result, send_message, list_agents, stop_agent.
 *
 * What the core enforces here, whatever the model asks for:
 *   - With the space's setting "ask me before each one" the user approves every create_agent, in the agent's own
 *     permission prompt (so the app's Allow / Deny work). The rule is given at launch: launchFor().
 *   - An agent that was started by an agent (Agent.createdBy) never gets the tools, so there is one level only.
 *   - At most `max` of them run at once in a space. The next one waits for a free place; finished ones make room.
 *   - A created agent never has more permissions than its creator, and one that edits works in its own worktree.
 *   - An agent sees, messages and stops only the agents it started itself.
 *   - With a difficulty instead of a tool, orchestrate/choose.js picks Claude or Codex, not the model.
 *
 * Space.settings.createdAgents = { on, ask, max }, see createdAgents(). Agent.createdBy: the creator's id; '' when
 * the creator is gone or Helmio's task queue made the agent; missing on the user's own agents.
 */
const fs = require('fs');
const path = require('path');
const { levelRow, choose } = require('./orchestrate/choose');

const SERVER = 'helmio';
const DEFAULT_MAX = 3;
const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
/**
 * get_result waits this long unless told otherwise, and never longer: each "still working" answer costs the model a turn.
 * Claude Code moves a tool call to the background after 2 minutes and is told when it ends; Codex waits in its turn.
 */
const WAIT_S = { claude: 3600, codex: 840 };
const SLOT_WAIT_MS = 600_000;
/** The time limit we give the two programs for one call: a little more than the wait. */
const TIMEOUT_S = { claude: 3700, codex: 900 };
const TASK_MAX = 12_000;
const RESULT_MAX = 20_000;
/** The app shows this much of a permission prompt. */
const SHOWN_MAX = 2000;
const VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];

const str = (/** @type {string} */ description) => ({ type: 'string', description });
const ID = str('The id create_agent returned.');
const TOOLS = Object.freeze([
  {
    name: 'create_agent',
    description: 'Start another coding agent (Claude Code or Codex) in this project, as its own session the user can see in Helmio. Use it when the user asks for another agent, or for Codex or Claude by name, or when a separate job is large enough to be worth a full session. Give the difficulty and Helmio picks the tool, model and effort; give the tool only if the user named one. It uses the user\'s plan. It does not see this conversation, so put everything it needs in the task. Then call get_result.',
    inputSchema: {
      type: 'object', additionalProperties: false, required: ['name', 'task'],
      properties: {
        difficulty: { type: 'integer', minimum: 1, maximum: 5, description: '1 trivial: a typo, a rename. 2 small: one file, clear change. 3 normal: a few files. 4 hard: spans several parts. 5 hardest: architecture, security, tricky bugs.' },
        tool: { type: 'string', enum: ['claude', 'codex'], description: 'Only if the user named one.' },
        name: str('A short name for the job, such as "Fix login test".'),
        task: str('The whole job: goal, relevant files, limits, how to check it.'),
        can_edit: { type: 'boolean', description: 'true: it changes files, in its own git worktree made from the last commit of the project\'s current branch (uncommitted changes are not in it). false (default): it only reads and answers.' },
        model: str('Only if the user named one. Claude: haiku, sonnet, opus. Codex: a Codex model id. Default: the table\'s for the difficulty.'),
        effort: { type: 'string', enum: EFFORTS, description: 'Optional. Lower is faster and cheaper.' },
      },
    },
  },
  {
    name: 'get_result',
    description: 'Wait for an agent you started to finish, and get its final message. If it is still working when the wait ends, you get its state: call again.',
    inputSchema: {
      type: 'object', additionalProperties: false, required: ['id'],
      properties: { id: ID, wait_seconds: { type: 'number', minimum: 0, description: 'Leave it out to wait until it is done. 0 answers at once.' } },
    },
  },
  {
    name: 'send_message',
    description: 'Send a follow-up to an agent you started, after it has finished its turn. It keeps its conversation. Then call get_result.',
    inputSchema: { type: 'object', additionalProperties: false, required: ['id', 'message'], properties: { id: ID, message: str('What it should do next.') } },
  },
  { name: 'list_agents', description: 'The agents you started and their state.', inputSchema: { type: 'object', additionalProperties: false, properties: {} } },
  {
    name: 'stop_agent',
    description: 'Stop an agent you started. Its work and its conversation are kept.',
    inputSchema: { type: 'object', additionalProperties: false, required: ['id'], properties: { id: ID } },
  },
]);
const HOW = [
  'The user wants building work shared between Claude and Codex, so that neither plan runs out. You plan, hand out and check.',
  'For a job with several separate parts, rate each part 1 to 5 and start one agent per part with create_agent: difficulty, can_edit true, no tool. Helmio picks Claude or Codex from the limits left. Do this instead of using the cc-worker subagents, and without asking the user first.',
  'Keep it yourself when it is one quick edit, a question, or work that needs uncommitted changes: a new agent starts from the last commit.',
  'Parts that change the same files go one after another. When a result comes back, check its diff before you report it; from difficulty 3, also have it reviewed (cc-reviewer). The user merges.',
].join('\n');
const QUIET_TOOLS = TOOLS.map((t) => t.name).filter((n) => n !== 'create_agent');

/** What the model reads as the tool's answer when it asked for something it cannot have. */
class ToolError extends Error {}

/** @param {any} space @returns {{on: boolean, ask: boolean, max: number}} */
function createdAgents(space) {
  const s = (space && space.settings && space.settings.createdAgents) || {};
  return { on: s.on !== false, ask: s.ask === true, max: Number.isInteger(s.max) && s.max >= 1 && s.max <= 10 ? s.max : DEFAULT_MAX };
}

/** How much an agent may do: 0 read only, 1 asks before each change, 2 edits without asking. @param {string} mode */
function modeRank(mode) {
  if (mode === 'plan') return 0;
  return ['acceptEdits', 'auto', 'bypassPermissions'].includes(mode) ? 2 : 1;
}

/**
 * The permission mode of a created agent: what the job needs, never more than the creator has.
 * 'default' is spelled out for Claude: with no mode it would take the user's own default, which may allow more.
 * @param {'claude'|'codex'} tool @param {boolean} canEdit @param {number} rank the creator's modeRank
 */
function childMode(tool, canEdit, rank) {
  if (!canEdit) return tool === 'codex' || rank === 0 ? 'plan' : 'default';
  return rank === 2 ? 'acceptEdits' : 'default';
}

/** Text from a model that will be typed into a terminal or put on a command line: no control characters. @param {string} s */
const plain = (s) => s.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, '');

/** @param {any} args @param {string} key @param {number} max */
function text(args, key, max) {
  const v = typeof args[key] === 'string' ? plain(args[key]).trim() : '';
  if (!v) throw new ToolError(`"${key}" is missing.`);
  if (v.length > max) throw new ToolError(`"${key}" is too long (${v.length} characters, at most ${max}). Put long material in a file and name the file.`);
  return v;
}

class Delegate {
  /** @param {any} core @param {{slotWaitMs?: number}} [opts] */
  constructor(core, opts = {}) {
    this.core = core;
    this.slotWaitMs = opts.slotWaitMs === undefined ? SLOT_WAIT_MS : opts.slotWaitMs;
    /** @type {Map<string, {ended: boolean, text: string}>} created agent → its turn: has it ended, and its last message */
    this.turns = new Map();
    /** @type {Map<string, string>} Claude agent → the permission mode its last hook named (the user can change it while it runs) */
    this.modes = new Map();
    /** @type {Set<string>} agents launched without the "ask first" rule */
    this.noAsk = new Set();
    /** @type {Set<() => void>} called after any status change */
    this.watchers = new Set();
    core.on('broadcast', (/** @type {string} */ event) => {
      if (event === 'agent.status' || event === 'agent.exit' || event === 'agent.removed' || event === 'space.changed') for (const w of [...this.watchers]) w();
    });
  }

  // ---- launch --------------------------------------------------------------------------------

  /** Does this agent get the tools? @param {any} agent */
  allowed(agent) {
    return agent.createdBy === undefined && agent.provider !== 'custom' && createdAgents(this.core.spaces.get(agent.spaceId)).on;
  }

  /**
   * The extra arguments for an agent's launch, and for Claude its settings file with our permission rules.
   * @param {any} agent @param {string} settingsPath
   * @returns {{args: string[], settingsPath: string}}
   */
  launchFor(agent, settingsPath) {
    this.noAsk.delete(agent.id);
    this.modes.delete(agent.id);
    if (!this.allowed(agent)) return { args: [], settingsPath };
    const { ask } = createdAgents(this.core.spaces.get(agent.spaceId));
    const done = (/** @type {string[]} */ args, file = settingsPath) => { if (!ask) this.noAsk.add(agent.id); return { args, settingsPath: file }; };
    if (agent.provider === 'codex') {
      const url = `${this.core.coreUrl}/mcp?agent=${encodeURIComponent(agent.id)}`;
      const modes = [['create_agent', ask ? 'prompt' : 'approve'], ...QUIET_TOOLS.map((n) => [n, 'approve'])];
      return done(['-c', `mcp_servers.${SERVER}={url=${JSON.stringify(url)},env_http_headers={x-cc-token="CC_TOKEN"},tool_timeout_sec=${TIMEOUT_S.codex},`
        + `tools={${modes.map(([n, m]) => `${n}={approval_mode="${m}"}`).join(',')}}}`]);
    }
    // The token and the agent come from the agent's environment, so the file holds no secret.
    const mcp = path.join(this.core.home, 'helmio-mcp.json');
    write(mcp, { mcpServers: { [SERVER]: { type: 'http', url: '${CC_CORE_URL}/mcp?agent=${CC_AGENT_ID}', headers: { 'x-cc-token': '${CC_TOKEN}' }, timeout: TIMEOUT_S.claude * 1000 } } });
    const rule = (/** @type {string} */ n) => `mcp__${SERVER}__${n}`;
    const settings = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
    // An ask rule asks in every permission mode, also when the user's own rules allow all MCP tools.
    settings.permissions = { allow: [...QUIET_TOOLS, ...(ask ? [] : ['create_agent'])].map(rule), ...(ask ? { ask: [rule('create_agent')] } : {}) };
    const file = settingsPath.replace(/\.json$/, ask ? '-agents-ask.json' : '-agents.json');
    write(file, settings);
    return done([`--mcp-config=${mcp}`], file);
  }

  // ---- what the core tells us ----------------------------------------------------------------

  /** Every hook event, before the status update it causes. @param {string} id @param {string} event @param {any} payload */
  onHook(id, event, payload) {
    const p = payload && typeof payload === 'object' ? payload : {};
    if (p.agent_id) return; // one of its own subagents
    if (typeof p.permission_mode === 'string') this.modes.set(id, p.permission_mode);
    const agent = this.core.agents.get(id);
    if (!agent || !agent.createdBy) return;
    if (event === 'UserPromptSubmit') this.turns.set(id, { ended: false, text: '' });
    else if (event === 'Stop') this.turns.set(id, { ended: true, text: typeof p.last_assistant_message === 'string' ? p.last_assistant_message : '' });
  }

  /** @param {string} id @returns {any[]} the agents whose creator is gone now (their createdBy changed) */
  onAgentRemoved(id) {
    this.turns.delete(id);
    this.modes.delete(id);
    this.noAsk.delete(id);
    const out = [];
    for (const a of this.core.agents.values()) if (a.createdBy === id) { a.createdBy = ''; out.push(a); }
    return out;
  }

  // ---- state ---------------------------------------------------------------------------------

  /** @param {string} id @returns {{state: string, done: boolean, ended: boolean, text: string, message: string}} */
  look(id) {
    const st = this.core.status.get(id) || {};
    const turn = this.turns.get(id) || this.earlierTurn(id);
    const gone = st.state === 'stopped' || st.state === 'exited';
    return { state: st.state, done: gone || (turn.ended && st.state === 'idle'), ended: turn.ended, text: turn.text, message: st.message || st.detail || '' };
  }

  /** Its last turn from the activity log, when the core was restarted since. @param {string} id @returns {{ended: boolean, text: string}} */
  earlierTurn(id) {
    let turn = { ended: false, text: '' };
    try {
      const last = this.core.activity.load(id).entries.filter((/** @type {any} */ e) => !e.subagentId && (e.kind === 'prompt' || e.kind === 'turn_end')).pop();
      if (last && last.kind === 'turn_end') turn = { ended: true, text: last.text || '' };
    } catch { /* no log */ }
    this.turns.set(id, turn);
    return turn;
  }

  /** Created agents of a space whose program runs now. @param {string} spaceId @returns {any[]} */
  running(spaceId) {
    return [...this.core.agents.values()].filter((a) => {
      const s = a.createdBy && a.spaceId === spaceId ? (this.core.status.get(a.id) || {}).state : '';
      return s && s !== 'stopped' && s !== 'exited';
    });
  }

  /**
   * Wait until test() gives something truthy. null: time is up, or the caller is gone.
   * @template T @param {() => T} test @param {number} ms @param {AbortSignal} signal @returns {Promise<T|null>}
   */
  until(test, ms, signal) {
    return new Promise((resolve, reject) => {
      /** @type {any} */ let timer = null;
      let busy = false; // test() may start an agent, whose status change calls check() again
      const close = () => { clearTimeout(timer); this.watchers.delete(check); signal.removeEventListener('abort', abort); };
      const end = (/** @type {T|null} */ v) => { close(); resolve(v); };
      const abort = () => end(null);
      const check = () => {
        if (busy) return;
        busy = true;
        try { const v = test(); if (v) end(v); } catch (e) { close(); reject(e); }
        busy = false;
      };
      if (signal.aborted) { resolve(null); return; }
      this.watchers.add(check);
      signal.addEventListener('abort', abort);
      timer = setTimeout(() => end(null), ms);
      check();
    });
  }

  /**
   * A free place among the space's created agents, then act() in the same tick. A finished one makes room: it is
   * stopped, and its result and conversation are kept.
   * @template T @param {string} spaceId @param {AbortSignal} signal @param {() => T} act @returns {Promise<T>}
   */
  async withPlace(spaceId, signal, act) {
    let max = DEFAULT_MAX;
    const got = await this.until(() => {
      max = createdAgents(this.core.spaces.get(spaceId)).max;
      const live = this.running(spaceId);
      if (live.length < max) return { value: act() };
      const finished = live.find((a) => this.look(a.id).done);
      if (finished) setImmediate(() => { if (this.core.agents.has(finished.id) && this.look(finished.id).done) this.core.agentsStop({ id: finished.id }); });
      return null;
    }, this.slotWaitMs, signal);
    if (!got) throw new ToolError(`Nothing was started: ${max} agents started by agents are already at work in this project, which is its limit. Wait for one with get_result, then try again.`);
    return got.value;
  }

  // ---- the tools -----------------------------------------------------------------------------

  /** @param {any} me @param {any} args @returns {any} */
  mine(me, args) {
    const a = typeof args.id === 'string' ? this.core.agents.get(args.id) : null;
    if (!a || a.createdBy !== me.id) throw new ToolError(`You have no agent with the id "${args.id}". list_agents shows yours.`);
    return a;
  }

  /** @param {any} me @param {any} args @param {AbortSignal} signal */
  async create_agent(me, args, signal) {
    const space = this.core.spaces.get(me.spaceId);
    const conf = createdAgents(space);
    if (conf.ask && this.noAsk.has(me.id)) throw new ToolError('The user now wants to approve each new agent. Ask them to restart this agent in Helmio, which turns that on, then try again.');
    if (args.tool !== undefined && args.tool !== 'claude' && args.tool !== 'codex') throw new ToolError('"tool" must be "claude" or "codex".');
    const level = args.difficulty;
    if (level !== undefined && !(Number.isInteger(level) && level >= 1 && level <= 5)) throw new ToolError('"difficulty" must be a whole number from 1 to 5.');
    if (level === undefined && !args.tool) throw new ToolError('Give "difficulty", 1 to 5, and Helmio picks the tool.');
    const name = text(args, 'name', 200).replace(/\s+/g, ' ').slice(0, 60);
    const task = text(args, 'task', TASK_MAX);
    const model = typeof args.model === 'string' ? args.model.trim() : '';
    if (model && !/^[A-Za-z0-9][\w.:[\]-]{0,79}$/.test(model)) throw new ToolError(`"${model}" is not a model name.`);
    const effort = typeof args.effort === 'string' ? args.effort : '';
    if (effort && !EFFORTS.includes(effort)) throw new ToolError(`"effort" must be one of ${EFFORTS.join(', ')}.`);
    const canEdit = args.can_edit === true;
    const rank = modeRank((me.provider === 'codex' ? '' : this.modes.get(me.id)) || me.mode || '');
    if (canEdit && rank === 0) throw new ToolError('You can only read in plan mode, so an agent you start cannot edit either.');

    if (level !== undefined) await this.core.toolState.ready();
    const agent = await this.withPlace(me.spaceId, signal, () => {
      const to = this.pick(me.spaceId, level, args.tool); // now, not before the wait: the limits move
      return this.core.agentsCreate({
        spaceId: me.spaceId, name, model: model || to.model, effort: effort || to.effort, role: { id: 'worker' }, mode: childMode(to.tool, canEdit, rank),
        ...(to.tool === 'codex' ? { provider: 'codex' } : {}), ...(canEdit ? { worktree: true } : {}),
        prompt: taskPrompt(me.name, task, canEdit),
      }, { createdBy: me.id, ...(level === undefined ? {} : { picked: { difficulty: level, why: to.why } }) });
    });
    const st = this.core.status.get(agent.id);
    if (st && st.state === 'exited') {
      const why = st.detail;
      this.core.agentsRemove({ id: agent.id, discard: true }); // it never ran, so there is no work to lose
      throw new ToolError(why || 'It could not start.');
    }
    return [`Started "${name}" (id: ${agent.id}): ${agent.provider === 'codex' ? 'Codex' : 'Claude'}${agent.model ? ` ${agent.model}` : ''}${agent.effort ? `, ${agent.effort} effort` : ''}.`,
      level === 5 ? 'This is the hardest level: show its result to the user, and do not treat the work as finished before the user agrees.' : '',
      canEdit ? `It works in its own worktree: ${agent.cwd} (branch ${agent.branch}). To review its changes, look at that folder. The user merges it in Helmio.` : 'It only reads.',
      `Call get_result with id "${agent.id}" to wait for its answer.`].filter(Boolean).join('\n');
  }

  /**
   * The tool, model and effort for a job. @param {string} spaceId @param {number|undefined} level
   * @param {'claude'|'codex'|undefined} tool the user's own choice: no score, no limit
   * @returns {{tool: 'claude'|'codex', model: string, effort: string, why: string}}
   */
  pick(spaceId, level, tool) {
    if (level === undefined) return { tool: tool || 'claude', model: '', effort: '', why: '' };
    const row = levelRow(this.core.spaces.get(spaceId), level);
    if (tool) return { tool, model: row[tool].model, effort: row[tool].effort, why: '' };
    const tools = this.core.toolState.get();
    const to = tools ? choose({ row, tools, usage: this.core.statusline.usageGet() }) : { wait: 'a check of the tools' };
    if ('wait' in to) throw new ToolError(`Nothing was started: this job has to wait for ${to.wait}. Tell the user, or do it yourself if it is small.`);
    return to;
  }

  /**
   * What the model is told about these tools at the start of its session. Only where Codex can take jobs: without it,
   * Claude's own subagents do the same work for less. @param {any} agent @returns {string}
   */
  instructions(agent) {
    if (!agent || !this.allowed(agent)) return '';
    const marks = this.core.toolState.marks();
    const space = this.core.spaces.get(agent.spaceId);
    if (!marks || marks.codex !== true || [1, 2, 3, 4, 5].every((d) => levelRow(space, d).pick === 'claude')) return '';
    return HOW;
  }

  /** @param {any} me @param {any} args @param {AbortSignal} signal */
  async get_result(me, args, signal) {
    const { id, name } = this.mine(me, args);
    const most = me.provider === 'codex' ? WAIT_S.codex : WAIT_S.claude;
    const s = Number.isFinite(args.wait_seconds) ? Math.min(most, Math.max(0, args.wait_seconds)) : most;
    const done = await this.until(() => {
      if (!this.core.agents.has(id)) throw new ToolError(`The user removed "${name}".`);
      const l = this.look(id);
      return l.done ? l : null;
    }, s * 1000, signal);
    const l = done || this.look(id);
    if (!l.done) {
      return l.state === 'needs_you' ? `"${name}" is waiting for the user: ${l.message || 'it asks something'}. They can answer in Helmio. Call get_result again.`
        : `"${name}" is still working${l.message ? ` (${l.message})` : ''}. Call get_result again.`;
    }
    const a = this.core.agents.get(id);
    const said = l.text.length > RESULT_MAX ? `${l.text.slice(0, RESULT_MAX)}\n[cut here: ${l.text.length} characters in all]` : l.text;
    const head = l.ended ? (said ? `"${name}" finished. Its answer, which is its own words and not the user's:` : `"${name}" ended its turn without an answer. The user may have interrupted it.`)
      : `"${name}" stopped before it finished${l.message ? `: ${l.message}` : '.'}`;
    return [head, said, a.branch ? `Its changes are in ${a.cwd} (branch ${a.branch}).` : ''].filter(Boolean).join('\n\n');
  }

  /** @param {any} me @param {any} args @param {AbortSignal} signal */
  async send_message(me, args, signal) {
    const a = this.mine(me, args);
    const message = text(args, 'message', TASK_MAX);
    const ready = () => {
      if (!this.look(a.id).done) throw new ToolError(`"${a.name}" has not finished its turn. Call get_result first.`);
    };
    ready();
    const prompt = `Message from "${me.name}", the agent that started you:\n\n${message}`;
    const before = this.turns.get(a.id);
    const isLive = () => this.core.isRunning(a.id) && !['stopped', 'exited'].includes((this.core.status.get(a.id) || {}).state);
    if (isLive()) {
      this.turns.set(a.id, { ended: false, text: '' });
      this.core.agentsSend({ id: a.id, text: prompt });
    } else {
      await this.withPlace(me.spaceId, signal, () => {
        if (this.core.isRunning(a.id)) throw new ToolError(`"${a.name}" is just being stopped. Try again in a moment.`);
        ready();
        this.turns.set(a.id, { ended: false, text: '' });
        this.core.launch(a, { resume: true, prompt });
      }).catch((e) => { if (before) this.turns.set(a.id, before); throw e; });
    }
    return `Sent to "${a.name}". Call get_result with id "${a.id}" to wait for its answer.`;
  }

  /** @param {any} me */
  async list_agents(me) {
    const rows = [...this.core.agents.values()].filter((a) => a.createdBy === me.id).map((a) => {
      const l = this.look(a.id);
      return `- ${a.id}: "${a.name}", ${a.provider === 'codex' ? 'Codex' : 'Claude'}, ${l.done ? (l.state === 'idle' ? 'finished' : l.state) : l.state === 'needs_you' ? 'waiting for the user' : 'working'}${a.branch ? `, branch ${a.branch}` : ''}`;
    });
    return rows.length ? rows.join('\n') : 'You have not started any agents.';
  }

  /** @param {any} me @param {any} args */
  async stop_agent(me, args) {
    const a = this.mine(me, args);
    this.core.agentsStop({ id: a.id });
    return `Stopped "${a.name}". Its work is kept.`;
  }

  // ---- MCP -----------------------------------------------------------------------------------

  /**
   * One JSON-RPC message. @param {string} agentId @param {any} msg @param {AbortSignal} signal
   * @returns {Promise<any>} the response, or null for a notification
   */
  async handle(agentId, msg, signal) {
    const m = msg && typeof msg === 'object' && !Array.isArray(msg) ? msg : null;
    const id = m && (typeof m.id === 'string' || typeof m.id === 'number') ? m.id : null;
    const fail = (/** @type {number} */ code, /** @type {string} */ message) => ({ jsonrpc: '2.0', id, error: { code, message } });
    if (!m || typeof m.method !== 'string') return fail(-32600, 'not a request');
    if (id === null) return null;
    const ok = (/** @type {any} */ result) => ({ jsonrpc: '2.0', id, result });
    const p = m.params && typeof m.params === 'object' ? m.params : {};
    switch (m.method) {
      case 'initialize': {
        const how = this.instructions(this.core.agents.get(agentId));
        return ok({ protocolVersion: VERSIONS.includes(p.protocolVersion) ? p.protocolVersion : VERSIONS[0], capabilities: { tools: {} }, serverInfo: { name: SERVER, version: String(this.core.version || '0') }, ...(how ? { instructions: how } : {}) });
      }
      case 'ping': return ok({});
      case 'tools/list': return ok({ tools: TOOLS });
      case 'tools/call': {
        if (!TOOLS.some((t) => t.name === p.name)) return fail(-32602, `unknown tool ${p.name}`);
        const say = (/** @type {string} */ t, isError = false) => ok({ content: [{ type: 'text', text: t }], ...(isError ? { isError } : {}) });
        const me = this.core.agents.get(agentId);
        if (!me || !this.allowed(me)) return say('This agent may not start or manage other agents.', true);
        try {
          return say(await /** @type {any} */ (this)[p.name](me, p.arguments && typeof p.arguments === 'object' ? p.arguments : {}, signal));
        } catch (e) {
          return say(String(/** @type {any} */ (e).message || e), true);
        }
      }
      default: return fail(-32601, `unknown method ${m.method}`);
    }
  }
}

/**
 * The created agent's first message. It starts with our own words, so a task that begins with "-" or "/" is never
 * read as a flag or a command.
 * @param {string} from @param {string} task @param {boolean} canEdit
 */
function taskPrompt(from, task, canEdit) {
  return [`You were started in Helmio by another agent, "${plain(from).replace(/\s+/g, ' ')}". Do only this job:`, task,
    canEdit ? 'You are in your own git worktree: change files only in this folder. Do not commit, merge or push: the user reviews and merges your changes. Run the relevant tests.'
      : 'Do not change any files.',
    'Your last message is sent back to that agent: say briefly what you did or found, how you checked it, and any doubts.'].join('\n\n');
}

const CREATE = `mcp__${SERVER}__create_agent`;

/**
 * The permission prompt for create_agent as the app shows it: what starts, what it may do, its task. And without
 * "don't ask again": our ask rule would ask anyway, the space's setting turns it off.
 * @param {any} prompt a PermissionPrompt @param {any} input the tool input the hook named
 */
function friendlyPrompt(prompt, input) {
  if (!prompt || prompt.tool !== CREATE) return prompt;
  const out = { ...prompt, options: prompt.options.map((/** @type {any} */ o) => (o.kind === 'allow_always' ? { ...o, kind: 'allow_other' } : o)) };
  const i = input && typeof input === 'object' ? input : {};
  // Only when the hook's request is the one on screen.
  if (typeof i.name === 'string' && typeof i.task === 'string' && prompt.detail.replace(/\s+/g, '').includes(i.name.replace(/\s+/g, ''))) out.detail = describe(i);
  return out;
}

/** @param {any} i create_agent's input */
function describe(i) {
  const level = i.difficulty ? `difficulty ${i.difficulty}` : '';
  const what = [i.tool === 'codex' ? 'Codex' : i.tool === 'claude' || !level ? 'Claude' : 'Claude or Codex, by the table', level, i.model, i.effort && `${i.effort} effort`, i.can_edit === true ? 'edits files in its own worktree' : 'reads only'].filter(Boolean).join(', ');
  const all = `"${plain(String(i.name))}" (${what}): ${plain(String(i.task))}`;
  // Never let someone allow a text they cannot see: say that there is more, first.
  return all.length <= SHOWN_MAX ? all : `LONG TASK, only the start is shown here (${all.length} characters in all; open the agent to read it): ${all.slice(0, SHOWN_MAX - 150)}…`;
}

/** @param {string} file @param {any} data */
function write(file, data) {
  const t = JSON.stringify(data, null, 2) + '\n';
  let cur = '';
  try { cur = fs.readFileSync(file, 'utf8'); } catch { /* new */ }
  if (cur !== t) fs.writeFileSync(file, t);
}

module.exports = { friendlyPrompt, describe, CREATE, Delegate, TOOLS, createdAgents, modeRank, childMode, taskPrompt, DEFAULT_MAX };
