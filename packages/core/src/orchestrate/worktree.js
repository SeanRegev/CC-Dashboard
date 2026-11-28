// @ts-check
'use strict';
/**
 * Git worktrees per agent (contract v5). Owner: track A (M5). See docs/M5.md "A. Worktrees".
 *
 * Where: <space>/.cc-dashboard/worktrees/<agentId>, branch cc/<agentId> from the space's current branch (its name is
 * kept in the repo config as branch.cc/<id>.ccbase so it survives a restart), the worktrees folder added to
 * .git/info/exclude.
 *
 * Core calls:
 *   create(agentId, space)        → { cwd, branch, base }   agents.create { worktree: true } (sync; throws RpcError)
 *   beforeRemove(agent, discard)  agents.remove: throw RpcError(UNMERGED) when the worktree has work not merged and
 *                                 !discard; otherwise remove the worktree and branch
 *   status(agentId)               → GitStatus | null (cached; refreshed in the background, never blocks)
 *   onStop(agentId)               the agent's turn ended (Stop hook): refresh its GitStatus soon
 * RPC (server.js): diff(p), merge(p), discard(p).
 *
 * Choices:
 *  - Uncommitted files in the agent's worktree are committed ("<agent>: uncommitted work") right before a merge, so
 *    the merge carries everything the diff showed.
 *  - After a merge the worktree and branch stay until the agent is removed (or discarded), so the agent can go on.
 *    "Merged" is remembered per branch tip in memory: after a squash the branch still has commits base lacks, so
 *    agents.remove treats a tip that was merged (and a clean tree) as nothing to lose. After a core restart a
 *    squash-merged branch asks for discard once more; a --no-ff merge never does (the commits are on base).
 *  - A worktree is rooted at the repo top, even when the space is a sub-folder of the repo.
 */
const fs = require('fs');
const path = require('path');
const { ERRORS } = require('../../../shared/protocol');
const { RpcError } = require('../errors');
const { git, gitSync } = require('../git');

const PATCH_CAP = 512 * 1024;
const REFRESH_MS = 4000;
const EXCLUDE_LINE = '.cc-dashboard/worktrees/';

/** @param {string} s */
const lines = (s) => s.split(/\r?\n/).filter(Boolean);
/** @param {string} s */
const tail = (s) => lines(s).slice(-3).join(' ').slice(0, 300);

class Worktrees {
  /** @param {import('../core').Core} core */
  constructor(core) {
    this.core = core;
    /** @type {Map<string, any>} agentId → last GitStatus */
    this.cache = new Map();
    /** @type {Map<string, string>} agentId → base branch (from the repo config, once read) */
    this.bases = new Map();
    /** @type {Set<string>} refreshes running now (one git sequence per agent at a time) */
    this.inflight = new Set();
    /** @type {Set<string>} refresh asked for while one was running */
    this.again = new Set();
    /** @type {Map<string, string>} agentId → branch tip that was merged into base */
    this.merged = new Map();
    /** @type {Promise<any>} merges run one after another */
    this.mergeChain = Promise.resolve();
    /** @type {NodeJS.Timeout|null} */
    this.timer = null;
    this.closed = false;
    /** @type {Set<string>} agents whose worktree was discarded (a refresh in flight must not bring git back) */
    this.dropped = new Set();
  }

  start() {
    this.timer = setInterval(() => this.refreshAll(), REFRESH_MS);
    this.timer.unref();
    setTimeout(() => this.refreshAll(true), 50).unref();
  }

  shutdown() {
    this.closed = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  // ---- helpers -------------------------------------------------------------------------------

  /** @param {any} agent */
  hasWorktree(agent) { return Boolean(agent && agent.worktree && agent.branch && String(agent.branch).startsWith('cc/')); }

  /** @param {any} agent @returns {string} the space's folder (the main checkout) */
  repoDir(agent) {
    const space = this.core.spaces.get(agent.spaceId);
    if (!space) throw new RpcError(ERRORS.NOT_FOUND, `no space ${agent.spaceId}`);
    return space.path;
  }

  /** The base branch of an agent's worktree. @param {any} agent @returns {Promise<string>} */
  async baseOf(agent) {
    const known = this.bases.get(agent.id);
    if (known) return known;
    const r = await git(['config', '--get', `branch.${agent.branch}.ccbase`], { cwd: this.repoDir(agent) });
    let base = r.stdout.trim();
    if (!base) {
      const h = await git(['symbolic-ref', '--short', '-q', 'HEAD'], { cwd: this.repoDir(agent) });
      base = h.stdout.trim();
    }
    if (!base) throw new RpcError(ERRORS.INTERNAL, 'cannot tell which branch this worktree was made from');
    this.bases.set(agent.id, base);
    return base;
  }

  /** @param {any} agent @returns {string} */
  baseOfSync(agent) {
    const known = this.bases.get(agent.id);
    if (known) return known;
    const r = gitSync(['config', '--get', `branch.${agent.branch}.ccbase`], { cwd: this.repoDir(agent) });
    return r.stdout.trim() || gitSync(['symbolic-ref', '--short', '-q', 'HEAD'], { cwd: this.repoDir(agent) }).stdout.trim();
  }

  // ---- create / remove -----------------------------------------------------------------------

  /** @param {string} agentId @param {any} space @returns {{cwd: string, branch: string, base: string}} */
  create(agentId, space) {
    const dir = space.path;
    const top = gitSync(['rev-parse', '--show-toplevel'], { cwd: dir });
    if (top.code !== 0) throw new RpcError(ERRORS.BAD_REQUEST, `${dir} is not a git repository, so the agent cannot get its own worktree`);
    const head = gitSync(['symbolic-ref', '--short', '-q', 'HEAD'], { cwd: dir });
    const base = head.stdout.trim();
    if (!base) throw new RpcError(ERRORS.BAD_REQUEST, 'the space is on a detached HEAD; check out a branch first');
    if (gitSync(['rev-parse', '--verify', '-q', 'HEAD'], { cwd: dir }).code !== 0) {
      throw new RpcError(ERRORS.BAD_REQUEST, 'the repository has no commits yet; commit once before using worktrees');
    }
    const branch = `cc/${agentId}`;
    const wt = path.join(dir, '.cc-dashboard', 'worktrees', agentId);
    this.excludeFolder(dir);
    fs.mkdirSync(path.dirname(wt), { recursive: true });
    const r = gitSync(['worktree', 'add', '-b', branch, wt, base], { cwd: dir });
    if (r.code !== 0) throw new RpcError(ERRORS.BAD_REQUEST, `git worktree add failed: ${tail(r.stderr) || tail(r.stdout)}`);
    gitSync(['config', `branch.${branch}.ccbase`, base], { cwd: dir });
    this.bases.set(agentId, base);
    setTimeout(() => this.refresh(agentId), 150).unref();
    return { cwd: wt, branch, base };
  }

  /** @param {string} dir */
  excludeFolder(dir) {
    try {
      const r = gitSync(['rev-parse', '--git-path', 'info/exclude'], { cwd: dir });
      if (r.code !== 0) return;
      const file = path.resolve(dir, r.stdout.trim());
      let text = '';
      try { text = fs.readFileSync(file, 'utf8'); } catch { /* none yet */ }
      if (lines(text).some((l) => l.trim() === EXCLUDE_LINE || l.trim() === '/' + EXCLUDE_LINE)) return;
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.appendFileSync(file, (text && !text.endsWith('\n') ? '\n' : '') + EXCLUDE_LINE + '\n');
    } catch { /* worktree add still works; the folder just shows as untracked */ }
  }

  /** @param {any} agent @param {boolean} discard */
  beforeRemove(agent, discard) {
    if (!this.hasWorktree(agent)) return;
    const wt = agent.worktree;
    if (!discard && fs.existsSync(wt)) {
      const why = this.unmergedReason(agent);
      if (why) throw new RpcError(ERRORS.UNMERGED, `${agent.name} has ${why} not merged yet`);
    }
    this.dropWorktree(agent);
  }

  /** @param {any} agent @returns {string} '' when there is nothing to lose */
  unmergedReason(agent) {
    const wt = agent.worktree;
    const st = gitSync(['status', '--porcelain', '--untracked-files=all'], { cwd: wt });
    const dirty = lines(st.stdout).length;
    if (dirty) return `${dirty} uncommitted file${dirty === 1 ? '' : 's'}`;
    const tip = gitSync(['rev-parse', '--verify', '-q', agent.branch], { cwd: wt }).stdout.trim();
    if (!tip) return '';
    if (this.merged.get(agent.id) === tip) return '';
    const ahead = gitSync(['rev-list', '--count', `${this.baseOfSync(agent)}..${agent.branch}`], { cwd: wt });
    const n = parseInt(ahead.stdout.trim(), 10) || 0;
    return n > 0 ? `${n} commit${n === 1 ? '' : 's'}` : '';
  }

  /** Stop the agent's process, then remove the worktree and branch. Never throws. @param {any} agent */
  dropWorktree(agent) {
    const repo = this.repoDir(agent);
    const wt = agent.worktree;
    try { this.core.agentsStop({ id: agent.id }); } catch { /* not running */ }
    this.cache.delete(agent.id);
    this.merged.delete(agent.id);
    this.dropped.add(agent.id);
    const attempt = () => {
      if (fs.existsSync(wt)) {
        gitSync(['worktree', 'remove', '--force', wt], { cwd: repo });
        if (fs.existsSync(wt)) {
          try { fs.rmSync(wt, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch { /* the process may still hold it */ }
        }
      }
      gitSync(['worktree', 'prune'], { cwd: repo });
      gitSync(['branch', '-D', agent.branch], { cwd: repo });
      gitSync(['config', '--unset', `branch.${agent.branch}.ccbase`], { cwd: repo });
      return !fs.existsSync(wt);
    };
    if (!attempt()) {
      // Windows keeps the folder while the killed process still holds it: finish in the background.
      let tries = 0;
      const t = setInterval(() => {
        if (attempt() || ++tries >= 120 || this.closed) clearInterval(t);
      }, 500); // up to a minute: a slow machine can hold the folder well past the kill
      t.unref();
    }
    this.bases.delete(agent.id);
  }

  // ---- status --------------------------------------------------------------------------------

  /** @param {string} agentId @returns {any} */
  status(agentId) { return this.cache.get(agentId) || null; }

  /** @param {string} agentId */
  onStop(agentId) { setTimeout(() => this.refresh(agentId), 100).unref(); }

  /** @param {boolean} [all] also agents that are not running */
  refreshAll(all = false) {
    if (this.closed) return;
    for (const agent of this.core.agents.values()) {
      if (!this.hasWorktree(agent)) continue;
      if (all || this.core.isRunning(agent.id)) this.refresh(agent.id);
    }
  }

  /** @param {string} agentId */
  refresh(agentId) {
    if (this.closed || this.dropped.has(agentId)) return;
    if (this.inflight.has(agentId)) { this.again.add(agentId); return; }
    const agent = this.core.agents.get(agentId);
    if (!agent || !this.hasWorktree(agent)) return;
    this.inflight.add(agentId);
    this.compute(agent).then((g) => {
      if (!g || this.dropped.has(agentId)) return;
      const prev = this.cache.get(agentId);
      this.cache.set(agentId, g);
      const same = prev && ['branch', 'base', 'ahead', 'behind', 'dirty', 'files'].every((k) => prev[k] === g[k]);
      if (same) return;
      this.core.update(agentId, (s) => ({ status: { ...s, git: g } }));
    }).catch(() => { /* a failed refresh keeps the last status */ }).finally(() => {
      this.inflight.delete(agentId);
      if (this.again.delete(agentId)) setTimeout(() => this.refresh(agentId), 50).unref();
    });
  }

  /** @param {any} agent @returns {Promise<any|null>} */
  async compute(agent) {
    const wt = agent.worktree;
    if (!fs.existsSync(wt)) return null;
    const base = await this.baseOf(agent);
    const st = await git(['status', '--porcelain=v2', '-b', '--untracked-files=all'], { cwd: wt });
    if (st.code !== 0) return null;
    const rows = lines(st.stdout).filter((l) => !l.startsWith('#'));
    const untracked = rows.filter((l) => l.startsWith('? ')).map((l) => l.slice(2));
    const lr = await git(['rev-list', '--left-right', '--count', `${base}...${agent.branch}`], { cwd: wt });
    const [behind, ahead] = lr.code === 0 ? lr.stdout.trim().split(/\s+/).map((n) => parseInt(n, 10) || 0) : [0, 0];
    const files = new Set(untracked);
    const mb = await git(['merge-base', base, agent.branch], { cwd: wt });
    if (mb.code === 0) {
      const d = await git(['diff', '--name-only', mb.stdout.trim()], { cwd: wt });
      for (const f of lines(d.stdout)) files.add(f);
    }
    return { branch: agent.branch, base, ahead, behind, dirty: rows.length, files: files.size, updatedAt: Date.now() };
  }

  // ---- RPC -----------------------------------------------------------------------------------

  /** @param {any} p @returns {any} */
  needWorktree(p) {
    const agent = this.core.getAgent(p && p.agentId);
    if (!this.hasWorktree(agent)) throw new RpcError(ERRORS.BAD_REQUEST, `${agent.name} has no worktree of its own`);
    if (!fs.existsSync(agent.worktree)) throw new RpcError(ERRORS.NOT_FOUND, `the worktree of ${agent.name} is gone`);
    return agent;
  }

  /** worktree.diff @param {any} p */
  async diff(p) {
    const agent = this.needWorktree(p);
    const wt = agent.worktree;
    const file = p && typeof p.file === 'string' && p.file ? p.file : '';
    const base = await this.baseOf(agent);
    // Seen once with real Claude on Windows: merge-base gave nothing, so git diff got '' and the review failed.
    // Ask again once; then diff against the base branch itself (same result while the base has not moved).
    let mb = await git(['merge-base', base, agent.branch], { cwd: wt });
    if (!diffFrom(mb, '')) mb = await git(['merge-base', base, agent.branch], { cwd: wt });
    const from = diffFrom(mb, base);
    const tailArgs = file ? ['--', file] : [];
    // base...branch plus uncommitted changes of tracked files = the work tree against the merge base
    const [num, patch, st] = await Promise.all([
      git(['diff', '--numstat', from, ...tailArgs], { cwd: wt }),
      git(['diff', '--no-color', from, ...tailArgs], { cwd: wt, timeout: 15000 }),
      git(['status', '--porcelain', '--untracked-files=all'], { cwd: wt }),
    ]);
    if (num.code !== 0 && !patch.stdout) throw new RpcError(ERRORS.INTERNAL, `git diff ${from} failed: ${tail(num.stderr)}`);
    /** @type {Array<{file: string, added: number, removed: number}>} */
    const stat = lines(num.stdout).map((l) => {
      const [a, r, ...f] = l.split('\t');
      return { file: f.join('\t'), added: parseInt(a, 10) || 0, removed: parseInt(r, 10) || 0 };
    });
    let text = patch.stdout;
    let truncated = patch.truncated;
    // New files the agent has not added yet
    const untracked = lines(st.stdout).filter((l) => l.startsWith('?? ')).map((l) => l.slice(3).replace(/^"|"$/g, ''))
      .filter((f) => !file || f === file || f.startsWith(file.replace(/[\\/]+$/, '') + '/')).slice(0, 50);
    for (const f of untracked) {
      if (text.length > PATCH_CAP) break;
      const [n, d] = await Promise.all([
        git(['diff', '--no-index', '--numstat', '--', os_null(), f], { cwd: wt }),
        git(['diff', '--no-index', '--no-color', '--', os_null(), f], { cwd: wt }),
      ]);
      const m = lines(n.stdout)[0];
      stat.push({ file: f, added: m ? parseInt(m.split('\t')[0], 10) || 0 : 0, removed: 0 });
      text += (text && !text.endsWith('\n') ? '\n' : '') + d.stdout;
    }
    if (text.length > PATCH_CAP) { text = text.slice(0, PATCH_CAP); truncated = true; }
    return { base, branch: agent.branch, stat, patch: text, truncated };
  }

  /** worktree.merge @param {any} p */
  merge(p) {
    const agent = this.needWorktree(p);
    const run = this.mergeChain.then(() => this.doMerge(agent, p));
    this.mergeChain = run.catch(() => {});
    return run;
  }

  /** @param {any} agent @param {any} p */
  async doMerge(agent, p) {
    const strategy = p && p.strategy !== undefined && p.strategy !== null ? p.strategy : 'merge';
    if (strategy !== 'merge' && strategy !== 'squash') throw new RpcError(ERRORS.BAD_REQUEST, "strategy must be 'merge' or 'squash'");
    const repo = this.repoDir(agent);
    const wt = agent.worktree;
    const base = await this.baseOf(agent);
    const title = (p && typeof p.message === 'string' && p.message.trim()) || agent.name || agent.id;
    const ident = await this.identity(repo);

    const head = await git(['symbolic-ref', '--short', '-q', 'HEAD'], { cwd: repo });
    if (head.stdout.trim() !== base) {
      throw new RpcError(ERRORS.BAD_REQUEST, `The space folder is on ${head.stdout.trim() ? `"${head.stdout.trim()}"` : 'a detached HEAD'}, not on ${base}. Check out ${base} first.`);
    }
    const dirty = await git(['status', '--porcelain', '--untracked-files=no'], { cwd: repo });
    if (lines(dirty.stdout).length) {
      const n = lines(dirty.stdout).length;
      throw new RpcError(ERRORS.DIRTY, `The space folder has uncommitted changes (${n} file${n === 1 ? '' : 's'}). Commit or stash them first.`);
    }
    // The agent's loose files go into a commit so the merge carries them.
    const wtDirty = await git(['status', '--porcelain', '--untracked-files=all'], { cwd: wt });
    if (lines(wtDirty.stdout).length) {
      const add = await git(['add', '-A'], { cwd: wt, timeout: 30000 });
      const c = await git([...ident, 'commit', '-m', `${agent.name}: uncommitted work`], { cwd: wt, timeout: 30000 });
      if (add.code !== 0 || c.code !== 0) throw new RpcError(ERRORS.INTERNAL, `could not commit the worktree: ${tail(c.stderr || add.stderr)}`);
    }
    const tipBefore = (await git(['rev-parse', agent.branch], { cwd: repo })).stdout.trim();
    const msg = strategy === 'squash' ? title : `Merge ${agent.branch}: ${title}`;
    const m = strategy === 'squash'
      ? await git([...ident, 'merge', '--squash', agent.branch], { cwd: repo, timeout: 60000 })
      : await git([...ident, 'merge', '--no-ff', '-m', msg, agent.branch], { cwd: repo, timeout: 60000 });
    if (m.code !== 0) {
      const u = await git(['diff', '--name-only', '--diff-filter=U'], { cwd: repo });
      const conflicted = lines(u.stdout);
      if (strategy === 'squash') await git(['reset', '--merge'], { cwd: repo });
      else await git(['merge', '--abort'], { cwd: repo });
      if (!conflicted.length) throw new RpcError(ERRORS.INTERNAL, `git merge failed: ${tail(m.stderr || m.stdout)}`);
      const shown = conflicted.slice(0, 5).join(', ') + (conflicted.length > 5 ? ` and ${conflicted.length - 5} more` : '');
      throw new RpcError(ERRORS.CONFLICT, `Merge conflict in ${shown}. Nothing was merged.`);
    }
    if (strategy === 'squash') {
      const staged = await git(['diff', '--cached', '--quiet'], { cwd: repo });
      if (staged.code !== 0) {
        const c = await git([...ident, 'commit', '-m', msg], { cwd: repo, timeout: 30000 });
        if (c.code !== 0) {
          await git(['reset', '--merge'], { cwd: repo });
          throw new RpcError(ERRORS.INTERNAL, `squash commit failed: ${tail(c.stderr || c.stdout)}`);
        }
      }
    }
    const commit = (await git(['rev-parse', 'HEAD'], { cwd: repo })).stdout.trim();
    this.merged.set(agent.id, tipBefore);
    this.refresh(agent.id);
    return { ok: true, commit };
  }

  /** `-c user.name/user.email` only when git has no identity of its own. @param {string} cwd @returns {Promise<string[]>} */
  async identity(cwd) {
    const [n, e] = await Promise.all([git(['config', 'user.name'], { cwd }), git(['config', 'user.email'], { cwd })]);
    const out = [];
    if (!n.stdout.trim()) out.push('-c', 'user.name=CC-Dashboard');
    if (!e.stdout.trim()) out.push('-c', 'user.email=cc-dashboard@localhost');
    return out;
  }

  /** worktree.discard @param {any} p */
  async discard(p) {
    const agent = this.core.getAgent(p && p.agentId);
    if (!this.hasWorktree(agent)) throw new RpcError(ERRORS.BAD_REQUEST, `${agent.name} has no worktree of its own`);
    this.dropWorktree(agent);
    // The record stays (its chat is kept); it just has no worktree any more.
    this.core.update(agent.id, (s) => {
      if (!s.git) return null;
      const { git: _g, ...rest } = s;
      return { status: /** @type {any} */ (rest) };
    });
    return true;
  }
}

/** The "empty side" of a no-index diff: git understands /dev/null on every platform. */
function os_null() { return '/dev/null'; }

/**
 * The revision a worktree diff starts from: the merge base git printed, else the fallback (the base branch).
 * Never '' (git would answer "ambiguous argument ''").
 * @param {{code: number, stdout: string}} mb a merge-base result @param {string} fallback
 */
function diffFrom(mb, fallback) {
  const sha = mb && mb.code === 0 ? String(mb.stdout || '').trim().split(/\s+/)[0] || '' : '';
  return /^[0-9a-f]{7,64}$/i.test(sha) ? sha : fallback;
}

module.exports = { Worktrees, diffFrom };
