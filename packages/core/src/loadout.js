// @ts-check
'use strict';
/**
 * Loadout (contract v5): MCP servers per space. Owner: track D (M5).
 *
 * Space.settings.mcp → <CC_HOME>/spaces/<spaceId>/mcp.json → `--mcp-config <file>` when an agent of that space
 * starts. Nothing is written to the user's ~/.claude.json. The Library's "Code index (codegraph)" item adds an entry
 * (libraryId "codegraph", pinned version, --no-telemetry) with spaces.update. When the last agent of a space ends,
 * the background process codegraph leaves for that folder is stopped (see docs/INDEXER.md). See docs/M5.md D.
 */
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');

/** Wait this long after the last agent ends (a restart relaunches at once) before looking for leftovers. */
const IDLE_DELAY_MS = 3000;
/** Programs Windows can only start through cmd. */
const WIN_SHIMS = /^(npx|npm|pnpm|yarn|uvx)$/i;

/** @typedef {{pid: number, command: string}} Proc */

/** The folder name a space's loadout lives in (the id is already a slug; stay safe anyway). @param {string} spaceId */
function safeId(spaceId) { return String(spaceId).replace(/[^A-Za-z0-9._-]/g, '_'); }

/**
 * The content of an --mcp-config file for these servers: our own `libraryId` marker dropped, and on Windows
 * `npx` and friends started through cmd (Claude can't run a .cmd shim directly).
 * @param {Record<string, any>} servers @param {NodeJS.Platform} [platform]
 * @returns {{mcpServers: Record<string, any>}}
 */
function mcpConfigFor(servers, platform = process.platform) {
  /** @type {Record<string, any>} */
  const out = {};
  for (const [name, srv] of Object.entries(servers || {})) {
    if (!srv || typeof srv !== 'object') continue;
    const { libraryId, ...rest } = srv;
    void libraryId;
    if (platform === 'win32' && typeof rest.command === 'string' && WIN_SHIMS.test(rest.command)) {
      rest.args = ['/c', rest.command, ...(Array.isArray(rest.args) ? rest.args : [])];
      rest.command = 'cmd';
    }
    out[name] = rest;
  }
  return { mcpServers: out };
}

/** Processes from `ps -A -o pid=,command=` output. @param {string} text @returns {Proc[]} */
function parsePs(text) {
  /** @type {Proc[]} */
  const out = [];
  for (const line of String(text || '').split(/\r?\n/)) {
    const m = /^\s*(\d+)\s+(.+?)\s*$/.exec(line);
    if (m) out.push({ pid: Number(m[1]), command: m[2] });
  }
  return out;
}

/** @param {string} p */
function normPath(p) { return String(p || '').replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase(); }

/**
 * Does the command line name this exact folder (not a longer path that starts with it, not a folder inside it)?
 * @param {string} command @param {string} folder normalised
 */
function namesFolder(command, folder) {
  const cmd = command.replace(/\\/g, '/').toLowerCase();
  for (let i = cmd.indexOf(folder); i >= 0; i = cmd.indexOf(folder, i + 1)) {
    const before = i === 0 ? ' ' : cmd[i - 1];
    const after = i + folder.length >= cmd.length ? ' ' : cmd[i + folder.length];
    if (/["']/.test(before)) { if (after === before) return true; } // quoted: the quote must close right after it
    else if (/[\s=]/.test(before) && /[\s"']/.test(after)) return true;
  }
  return false;
}

/**
 * Which of these processes are codegraph's leftovers for this space folder: its command line names codegraph and
 * the exact folder. Never one in `keep`.
 * @param {Proc[]} procs @param {string} spacePath @param {Iterable<number>} [keep]
 * @returns {Proc[]}
 */
function indexerProcesses(procs, spacePath, keep = []) {
  const skip = new Set(keep);
  const folder = normPath(spacePath);
  if (!folder) return [];
  return procs.filter((p) => !skip.has(p.pid) && /codegraph/i.test(p.command) && namesFolder(p.command, folder));
}

/** @param {string} file @param {string[]} args @param {number} timeout @returns {Promise<string>} */
function run(file, args, timeout) {
  return new Promise((resolve) => {
    execFile(file, args, { timeout, windowsHide: true, maxBuffer: 8 * 1024 * 1024 }, (err, stdout) => resolve(err ? '' : String(stdout)));
  });
}

/** All processes whose command line mentions codegraph. @returns {Promise<Proc[]>} */
async function listProcesses() {
  if (process.platform === 'win32') {
    const script = "Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -like '*codegraph*' } | ForEach-Object { @{ p = $_.ProcessId; c = $_.CommandLine } } | ConvertTo-Json -Compress";
    const out = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], 20000);
    try {
      const j = JSON.parse(out.trim() || '[]');
      return (Array.isArray(j) ? j : [j]).filter((x) => x && Number.isInteger(x.p) && typeof x.c === 'string').map((x) => ({ pid: x.p, command: x.c }));
    } catch { return []; }
  }
  return parsePs(await run('ps', ['-A', '-o', 'pid=,command='], 10000));
}

/** @param {number} pid */
async function killProcess(pid) {
  if (process.platform === 'win32') await run('taskkill', ['/PID', String(pid), '/T', '/F'], 10000);
  else { try { process.kill(pid, 'SIGTERM'); } catch { /* gone */ } }
}

class Loadout {
  /**
   * @param {import('./core').Core|any} core
   * @param {{list?: () => Promise<Proc[]>, kill?: (pid: number) => Promise<void>, delayMs?: number, platform?: NodeJS.Platform}} [opts] test hooks
   */
  constructor(core, opts = {}) {
    this.core = core;
    this.list = opts.list || listProcesses;
    this.kill = opts.kill || killProcess;
    this.delayMs = opts.delayMs === undefined ? IDLE_DELAY_MS : opts.delayMs;
    this.platform = opts.platform || process.platform;
    /** @type {Map<string, any>} */
    this.timers = new Map();
  }

  /** @param {string} spaceId */
  file(spaceId) { return path.join(this.core.home, 'spaces', safeId(spaceId), 'mcp.json'); }

  /** @param {string} spaceId @returns {Record<string, any>} */
  servers(spaceId) {
    const space = this.core.spaces.get(spaceId);
    const mcp = space && space.settings && space.settings.mcp;
    return mcp && typeof mcp === 'object' ? mcp : {};
  }

  /**
   * Extra claude arguments for an agent's launch (core.launch appends them): `--mcp-config <file>` when the
   * agent's space has MCP servers (core.launch puts them before the prompt). The file is rewritten when its content changed.
   * @param {any} agent @returns {string[]}
   */
  launchArgs(agent) {
    const servers = this.servers(agent.spaceId);
    const file = this.file(agent.spaceId);
    if (!Object.keys(servers).length) {
      try { fs.rmSync(file, { force: true }); } catch { /* nothing to remove */ }
      return [];
    }
    const text = JSON.stringify(mcpConfigFor(servers, this.platform), null, 2) + '\n';
    let cur = '';
    try { cur = fs.readFileSync(file, 'utf8'); } catch { /* new */ }
    if (cur !== text) {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, text);
    }
    // `--mcp-config` is variadic in Claude's CLI: in this one-word form it never swallows the prompt that follows.
    return [`--mcp-config=${file}`];
  }

  /** Is any agent of the space still running? @param {string} spaceId */
  hasRunning(spaceId) {
    for (const a of this.core.agents.values()) {
      if (a.spaceId === spaceId && this.core.terms.has(a.id)) return true;
    }
    return false;
  }

  /**
   * The last agent of a space ended: stop the background indexer its MCP servers left behind (after a short wait,
   * and only if no agent of the space started again).
   * @param {string} spaceId
   */
  onSpaceIdle(spaceId) {
    if (!Object.keys(this.servers(spaceId)).length) return;
    clearTimeout(this.timers.get(spaceId));
    const t = setTimeout(() => { this.timers.delete(spaceId); this.stopIndexer(spaceId).catch(() => { /* best effort */ }); }, this.delayMs);
    t.unref();
    this.timers.set(spaceId, t);
  }

  /**
   * Only when the space uses the code index, only processes whose command line names codegraph and this space's
   * folder, and not while an agent of the space runs or an outside Claude session works in that folder.
   * @param {string} spaceId @returns {Promise<number[]>} the pids stopped
   */
  async stopIndexer(spaceId) {
    const space = this.core.spaces.get(spaceId);
    const uses = Object.values(this.servers(spaceId)).some((s) => s && (s.libraryId === 'codegraph' || /codegraph/i.test(`${s.command || ''} ${(s.args || []).join(' ')}`)));
    if (!space || !uses || this.hasRunning(spaceId)) return [];
    const outside = this.core.external && typeof this.core.external.list === 'function' ? this.core.external.list() : [];
    if (outside.some((/** @type {any} */ x) => x && x.spaceId === spaceId)) return [];
    const procs = indexerProcesses(await this.list(), space.path, [process.pid, process.ppid]);
    for (const p of procs) await this.kill(p.pid);
    return procs.map((p) => p.pid);
  }

  dispose() { for (const t of this.timers.values()) clearTimeout(t); this.timers.clear(); }
}

module.exports = { Loadout, mcpConfigFor, parsePs, indexerProcesses };
