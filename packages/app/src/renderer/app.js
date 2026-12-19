// @ts-check
/**
 * Renderer entry: wires the core client, the sidebar, tabs, split panes and keyboard shortcuts.
 * Terminals are TerminalView instances (one per open tab), moved between panes as tabs change.
 */
import { CoreClient } from './client.js';
import { h, mount, icon, kbd } from './dom.js';
import {
  shortcutFor, cycleIndex, toggleSplit, showInPane, closeInLayout, stateLabel, describeActivity,
  formatTokens, modelLabel, sortAgents, spaceCounts, waitingCount } from './logic.js';
import { TerminalView } from './terminal.js';
import { renderSidebar } from './views/sidebar.js';
import { openNewAgentDialog, openQuickSwitcher, isModalOpen, foreignModalOpen, modalKind, closeModal, toast } from './dialogs.js';
import { hasContext, providerBadge, providerOf } from './providers.js';
import { roleBadge, typeIcon } from './roles.js';
import { approvalButtons, updateAttention } from './components/approval.js';
import { createActivityDrawer } from './components/activity.js';
import { toggleTarget } from './components/activity-logic.js';
import { createGridView } from './views/grid.js';
import { createBoardView } from './views/board.js';
import { createInboxView } from './views/inbox.js';
import { createLibraryView } from './views/library.js';
import { createDashboardsView } from './views/dashboards.js';
import { openUsageSection } from './views/usage.js';
import { layoutSwitch, pageNav } from './components/nav.js';
import { LAYOUTS } from './components/nav-logic.js';
import { createTasksView } from './views/tasks.js';
import { createToolsView } from './views/tools.js';
import { dialogTools, settleMarks, startTools, toolsList } from './components/tools.js';
import { usageMeter, contextGauge, limitWarning } from './components/usage.js';
import { formatCost } from './components/usage-logic.js';
import { paneSubagentBar } from './components/subagent-cards.js';
import { createSubagentView, subagentHeader, subagentFooter, parentInfo } from './components/subagent-view.js'; // M6 B
import { isSubTab, parseSubTabId, subTabId, subTabValid, dotState } from './components/subagent-view-logic.js'; // M6 B
import { subagentTitle } from './components/activity-logic.js';
import { createUpdateBanner, initUpdates } from './components/update-banner.js'; // M5 D
import { createCodeburnPopup } from './components/codeburn.js'; // v7: CodeBurn suggestions
import { openSettingsDialog, openAgentEditDialog, applySettings, prepareNotification, appMenuButton } from './views/settings.js';

/** @type {{platform:string, getConnection:() => Promise<{port:number, token:string}|null>, notify:(t:string, b:string, id?:string) => Promise<any>, pickFolder:() => Promise<string|null>, onSelectAgent:(fn:(id:string)=>void) => any}} */
const bridge = /** @type {any} */ (window).cc || {
  platform: 'win32',
  getConnection: async () => null,
  notify: async () => false,
  pickFolder: async () => null,
  onSelectAgent: () => {},
};
const platform = bridge.platform;
const MOD = platform === 'darwin' ? '⌘' : 'Ctrl';
document.body.classList.add(`platform-${platform}`);

const STORE_KEY = 'cc.ui.v1';

const S = {
  /** @type {'idle'|'connecting'|'open'|'closed'} */
  conn: 'connecting',
  everConnected: false,
  version: '',
  /** @type {any[]} */
  spaces: [],
  /** @type {Map<string, {agent:any, status:any, running:boolean}>} */
  entries: new Map(),
  /** @type {string|null} */
  currentSpace: null,
  /** @type {string[]} open tabs (agent ids) */
  tabs: [],
  /** @type {{panes: Array<string|null>, focused: number}} */
  layout: { panes: [null], focused: 0 },
  /** @type {Map<string, TerminalView>} */
  views: new Map(),
  loaded: false,
  /** @type {import('./context.js').ViewName} main area: terminal panes, or one of the views */
  view: 'terminals',
  /** @type {Map<string, any[]>} v3: agentId (or "ext:<sessionId>") → Subagent[], oldest first */
  subagents: new Map(),
  /** @type {any[]} v3: ExternalSession[] (Claude sessions the app did not start) */
  external: [],
  /** @type {{agentId: string, subagentId?: string}|null} v3: whose activity log the drawer shows */
  activityFor: null,
  /** @type {any} v4: Usage (account limits, cost totals), null until usage.get answers */
  usage: null,
  /** @type {Map<string, any>} v5: Task id → Task (every space) */
  tasks: new Map(),
};
/** @type {Set<(agentId: string, entries: any[]) => void>} v3: listeners for new activity lines */
const activityListeners = new Set();
/** @type {Set<(agentId: string, subagentId: string, lines: any[]) => void>} v6: listeners for new subagent transcript lines */
const subOutputListeners = new Set();

const client = new CoreClient({ getConnection: () => bridge.getConnection(), clientName: 'cc-dashboard-app' });

// ---------- persistence (per-window convenience only) ----------
function saveUi() {
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify({ currentSpace: S.currentSpace, tabs: S.tabs, layout: S.layout, view: S.view }));
  } catch { /* storage unavailable */ }
}
function loadUi() {
  try { return JSON.parse(localStorage.getItem(STORE_KEY) || 'null'); } catch { return null; }
}

// ---------- helpers ----------
const entriesArr = () => [...S.entries.values()];
const visibleIds = () => new Set(/** @type {string[]} */ (S.layout.panes.filter(Boolean)));
const focusedId = () => S.layout.panes[S.layout.focused] || null;
/** @param {string} id */
const spaceName = (id) => (S.spaces.find((s) => s.id === id) || {}).name || id;

let renderQueued = false;
function scheduleRender() {
  if (renderQueued) return;
  renderQueued = true;
  requestAnimationFrame(() => { renderQueued = false; renderChrome(); });
}

// ---------- data ----------
async function loadAll() {
  const [spaces, list, external] = await Promise.all([client.call('spaces.list'), client.call('agents.list'),
    client.call('external.list').catch(() => [])]);
  // v4: usage loads in the background like subagents (an older core has no usage.get: stays null).
  client.call('usage.get').then((u) => { S.usage = u || null; scheduleRender(); }, () => {});
  // v5: tasks load in the background too (an older core has no tasks.list: stays empty).
  client.call('tasks.list', {}).then((list) => { S.tasks = new Map((Array.isArray(list) ? list : []).map((t) => [t.id, t])); scheduleRender(); }, () => {});
  S.spaces = spaces || [];
  S.entries = new Map((list || []).map((/** @type {any} */ e) => [e.agent.id, e]));
  S.external = Array.isArray(external) ? external : [];
  // Subagents load in the background: the first paint (and a reconnect's re-layout) must not wait for one
  // request per session. What was there before stays on screen until each list is replaced.
  const sessionIds = new Set([...S.entries.keys(), ...S.external.map((x) => x.id)]);
  for (const id of [...S.subagents.keys()]) if (!sessionIds.has(id)) S.subagents.delete(id);
  Promise.all([...sessionIds].map(loadSubagents)).then(scheduleRender, () => {});
  if (S.activityFor && !S.entries.has(S.activityFor.agentId) && !S.external.some((x) => x.id === S.activityFor?.agentId)) S.activityFor = null;
  // M6 B: a saved subagent tab needs its parent's subagent list to know whether it is still there.
  if (!S.loaded) await loadSavedSubTabParents(loadUi());
  if (!S.loaded) {
    S.loaded = true;
    const ui = loadUi();
    if (ui && S.spaces.some((s) => s.id === ui.currentSpace)) S.currentSpace = ui.currentSpace;
    if (ui && typeof ui.view === 'string' && VIEW_NAMES.includes(ui.view)) setView(ui.view, { quiet: true });
    const tabs = ui && Array.isArray(ui.tabs) ? ui.tabs.filter((/** @type {string} */ id) => (isSubTab(id) ? subTabKept(id) : S.entries.has(id))) : [];
    for (const id of tabs) { if (isSubTab(id)) ensureSubView(id); else ensureView(id); }
    if (ui && ui.layout && Array.isArray(ui.layout.panes)) {
      const panes = ui.layout.panes.slice(0, 2).map((/** @type {any} */ p) => (p && S.tabs.includes(p) ? p : null));
      S.layout = { panes: panes.length ? panes : [null], focused: Math.min(ui.layout.focused || 0, panes.length - 1) };
      if (S.layout.panes.every((p) => !p) && S.tabs.length) S.layout = { panes: [S.tabs[0]], focused: 0 };
    }
  } else {
    // after a reconnect: drop tabs whose agents are gone
    for (const id of [...S.tabs]) if (!isSubTab(id) && !S.entries.has(id)) closeTab(id); // subagent tabs: pruneSubTabs()
  }
  if (!S.currentSpace || !S.spaces.some((s) => s.id === S.currentSpace)) {
    const counts = spaceCounts(entriesArr());
    const needy = S.spaces.find((s) => counts[s.id] && counts[s.id].needs);
    S.currentSpace = (S.spaces[0] && (needy || S.spaces[0]).id) || null;
  }
  // After a reconnect the panes are put back on the page, which drops the keyboard focus: keep it where you type.
  const typing = /** @type {HTMLElement|null} */ (workspace.contains(document.activeElement) ? document.activeElement : null);
  layoutPanes();
  if (typing && typing.isConnected && document.activeElement !== typing) typing.focus({ preventScroll: true });
  renderChrome();
}

/** v3: (re)load one session's subagents. @param {string} agentId */
async function loadSubagents(agentId) {
  try {
    const list = await client.call('subagents.list', { agentId });
    S.subagents.set(agentId, Array.isArray(list) ? list : []);
  } catch {
    // A failed read (e.g. a reconnect hiccup) keeps what we had: an empty list would make open subagent tabs look
    // gone (pruneSubTabs closes them) and the cards vanish. Never loaded: stay unknown, not "none".
  }
}

client.on('connection', (/** @type {any} */ st) => {
  S.conn = st;
  if (st === 'open') S.everConnected = true;
  scheduleRender();
});
client.on('ready', (/** @type {any} */ hello) => {
  S.version = (hello && hello.version) || '';
  loadAll().then(() => { startTools(ctx); codeburnPopup.start(hello); }, (e) => toast(`Could not load agents: ${e.message}`, 'error')); // v7: the suggestions are asked for once, in the background
});
client.onReattach((id, replay) => { const v = S.views.get(id); if (v) v.reattach(replay); });
client.on('reattach-failed', (/** @type {any} */ d) => closeTab(d.id));

client.on('agent.output', (/** @type {any} */ d) => {
  const v = d && S.views.get(d.id);
  if (v) v.write(d.data);
});
client.on('agent.status', (/** @type {any} */ st) => {
  const e = st && S.entries.get(st.agentId);
  if (!e) return;
  e.status = st;
  if (st.state === 'stopped' || st.state === 'exited') e.running = false;
  else e.running = true;
  scheduleRender();
});
client.on('agent.created', (/** @type {any} */ d) => {
  if (!d || !d.agent) return;
  S.entries.set(d.agent.id, { agent: d.agent, status: d.status, running: true });
  // A taken-over session arrives with the subagents it already had.
  loadSubagents(d.agent.id).then(scheduleRender);
  scheduleRender();
});
client.on('agent.removed', (/** @type {any} */ d) => {
  if (!d) return;
  closeTab(d.id);
  S.entries.delete(d.id);
  S.subagents.delete(d.id);
  if (S.activityFor && S.activityFor.agentId === d.id) S.activityFor = null;
  scheduleRender();
});
// ---- v3: subagents, activity, outside sessions ----
client.on('subagent.updated', (/** @type {any} */ d) => {
  if (!d || !d.agentId || !d.subagent) return;
  const list = S.subagents.get(d.agentId) || [];
  const i = list.findIndex((s) => s.id === d.subagent.id);
  if (i >= 0) list[i] = d.subagent; else list.push(d.subagent);
  S.subagents.set(d.agentId, list);
  scheduleRender();
});
client.on('activity', (/** @type {any} */ d) => {
  if (!d || !d.agentId || !Array.isArray(d.entries)) return;
  for (const fn of activityListeners) { try { fn(d.agentId, d.entries); } catch (e) { console.error(e); } }
});
client.on('external.changed', (/** @type {any} */ d) => {
  const before = new Set(S.external.map((x) => x.id));
  S.external = (d && Array.isArray(d.sessions)) ? d.sessions : [];
  const now = new Set(S.external.map((x) => x.id));
  for (const id of before) if (!now.has(id)) {
    S.subagents.delete(id);
    if (S.activityFor && S.activityFor.agentId === id) S.activityFor = null;
  }
  for (const id of now) if (!before.has(id)) loadSubagents(id).then(scheduleRender);
  scheduleRender();
});
// ---- v6: subagent transcripts ----
client.on('subagent.output', (/** @type {any} */ d) => {
  if (!d || !d.agentId || !d.subagentId || !Array.isArray(d.lines)) return;
  for (const fn of subOutputListeners) { try { fn(d.agentId, d.subagentId, d.lines); } catch (e) { console.error(e); } }
});
// ---- v5: tasks ----
client.on('task.changed', (/** @type {any} */ d) => {
  if (!d || !d.task || !d.task.id) return;
  S.tasks.set(d.task.id, d.task);
  scheduleRender();
});
// ---- v4: usage ----
client.on('usage.changed', (/** @type {any} */ d) => {
  if (!d || !d.usage) return;
  S.usage = d.usage;
  scheduleRender();
});
client.on('agent.exit', (/** @type {any} */ d) => {
  const e = d && S.entries.get(d.id);
  if (!e) return;
  e.running = false;
  if (e.status && !['stopped', 'exited'].includes(e.status.state)) e.status = { ...e.status, state: 'exited', updatedAt: Date.now() };
  scheduleRender();
});
client.on('agent.updated', (/** @type {any} */ d) => {
  const e = d && d.agent && S.entries.get(d.agent.id);
  if (!e) return;
  e.agent = d.agent;
  scheduleRender();
});
client.on('space.changed', (/** @type {any} */ d) => {
  const had = S.spaces.length;
  S.spaces = (d && d.spaces) || [];
  if (S.loaded && Boolean(had) !== Boolean(S.spaces.length)) layoutPanes(); // the welcome screen goes or comes
  if (S.currentSpace && !S.spaces.some((s) => s.id === S.currentSpace)) S.currentSpace = S.spaces[0] ? S.spaces[0].id : null;
  scheduleRender();
});
client.on('notify', (/** @type {any} */ n) => {
  if (!n) return;
  // Don't ping about an agent you are looking at right now.
  if (n.agentId && document.hasFocus() && visibleIds().has(n.agentId)) return;
  if (!prepareNotification(n)) return; // Settings → Notifications / Sound
  bridge.notify(n.title || 'Helmio', n.body || '', n.agentId, { kind: n.kind, silent: true }); // sound: Settings' chime
});
bridge.onSelectAgent((id) => { if (S.entries.has(id)) openAgent(id); });

// ---------- tabs & panes ----------
/** @param {string} id @param {{tab?: boolean}} [opts] tab: false for a terminal shown by a view (grid tile) */
function ensureView(id, opts = {}) {
  const wantTab = opts.tab !== false;
  let v = S.views.get(id);
  if (v && wantTab && !S.tabs.includes(id)) S.tabs.push(id);
  if (!v) {
    v = new TerminalView({
      id, client, platform,
      onFocus: () => {
        const i = S.layout.panes.indexOf(id);
        if (i >= 0 && i !== S.layout.focused) { S.layout = { ...S.layout, focused: i }; markFocus(); scheduleRender(); }
      },
      onError: (m) => toast(m, 'error'),
    });
    S.views.set(id, v);
    if (wantTab && !S.tabs.includes(id)) S.tabs.push(id);
    v.attach();
  }
  return v;
}

// ---------- M6 B: subagent tabs (id "sub:<agentId>/<subagentId>"); agent tabs never reach these ----------
/** @type {Map<string, ReturnType<typeof createSubagentView>>} */
const subViews = new Map();
const parentExists = (/** @type {string} */ a) => S.entries.has(a) || S.external.some((x) => x.id === a);
/** Is this saved/open subagent tab still valid (parent there, subagent in its loaded list)? @param {string} id */
const subTabKept = (id) => subTabValid(id, parentExists, (a) => S.subagents.get(a));

/** @param {any} ui the saved UI state */
async function loadSavedSubTabParents(ui) {
  const tabs = ui && Array.isArray(ui.tabs) ? ui.tabs : [];
  const parents = new Set(tabs.map((/** @type {string} */ id) => parseSubTabId(id)).filter(Boolean).map((/** @type {any} */ p) => p.agentId));
  await Promise.all([...parents].filter(parentExists).map(loadSubagents));
}

/** @param {string} id */
function ensureSubView(id) {
  const p = parseSubTabId(id);
  if (!p) return null;
  let v = subViews.get(id);
  if (!v) { v = createSubagentView(ctx, p.agentId, p.subagentId); subViews.set(id, v); }
  if (!S.tabs.includes(id)) S.tabs.push(id);
  return v;
}

/** Open a subagent like an agent: tab + focused pane. Unknown to us (not listed yet): its activity drawer. @param {string} agentId @param {string} subagentId */
function openSubagent(agentId, subagentId) {
  const id = subTabId(agentId, subagentId);
  if (!subTabKept(id)) { S.activityFor = { agentId, subagentId }; scheduleRender(); return; }
  closeModal();
  ensureSubView(id);
  S.layout = showInPane(S.layout, id);
  const space = parentInfo(ctx, agentId).spaceId;
  if (space) S.currentSpace = space;
  if (S.view !== 'terminals') setView('terminals', { quiet: true });
  layoutPanes();
  renderChrome();
  saveUi();
  focusTerminal();
}

/** Drop subagent tabs whose subagent or parent is gone. */
function pruneSubTabs() {
  for (const id of [...S.tabs]) if (isSubTab(id) && !subTabKept(id)) closeTab(id);
}

/** @param {string} id @param {number} i @param {string|null} focused @param {Set<string>} visible */
function subTabEl(id, i, focused, visible) {
  const p = parseSubTabId(id);
  const s = p ? ctx.subagents(p.agentId).find((x) => x.id === p.subagentId) : null;
  const st = s ? dotState(s) : 'stopped';
  const title = s ? subagentTitle(s) : 'Subagent';
  const parent = p ? parentInfo(ctx, p.agentId).name : '';
  return h('div', {
    class: `tab sub-tab st-${st}${id === focused ? ' active' : ''}${visible.has(id) && id !== focused ? ' shown' : ''}`,
    role: 'tab', 'aria-selected': String(id === focused), tabindex: '-1',
    title: `${title} · subagent of ${parent}${i < 9 ? `  (${MOD}+${i + 1})` : ''}`,
    dataset: { agent: id, subagent: p ? p.subagentId : '' },
    onmousedown: (/** @type {MouseEvent} */ ev) => { if (ev.button === 1) { ev.preventDefault(); closeTab(id); } },
    onclick: () => selectTab(id),
  },
  h('span', { class: `dot st-${st}` }),
  icon(typeIcon(s ? s.type : '')),
  h('span', { class: 'tab-name' }, title),
  h('button', { class: 'tab-close', title: `Close tab (${MOD}+W)`, onclick: (/** @type {Event} */ ev) => { ev.stopPropagation(); closeTab(id); } }, icon('close')));
}

/** The pane header and footer of a subagent tab. @param {number} i @param {string} id @param {HTMLElement|null} closePane */
function renderSubPaneChrome(i, id, closePane) {
  const p = paneEl(i);
  const sp = parseSubTabId(id);
  if (!sp) return;
  p.root.classList.remove('is-empty');
  mount(p.head, subagentHeader(ctx, sp.agentId, sp.subagentId, closePane));
  mount(p.sub);
  mount(p.foot, subagentFooter(ctx, sp.agentId, sp.subagentId));
  const sv = subViews.get(id);
  if (sv) sv.update();
}

/** A view no longer shows this agent's terminal: detach it unless a tab or pane still uses it. @param {string} id */
function releaseTerminal(id) {
  if (S.tabs.includes(id) || S.layout.panes.includes(id)) return;
  const v = S.views.get(id);
  if (!v) return;
  v.dispose();
  S.views.delete(id);
}

/** Open an agent: tab + focused pane + keyboard focus. @param {string} id */
function openAgent(id) {
  const e = S.entries.get(id);
  if (!e) return;
  closeModal();
  ensureView(id);
  S.layout = showInPane(S.layout, id);
  S.currentSpace = e.agent.spaceId;
  if (S.view !== 'terminals') setView('terminals', { quiet: true });
  layoutPanes();
  renderChrome();
  saveUi();
  focusTerminal();
}

/** Close a tab: detach its terminal; the agent keeps running in the core. @param {string} id */
function closeTab(id) {
  const v = S.views.get(id);
  if (!v && !S.tabs.includes(id)) return;
  if (v) v.dispose();
  S.views.delete(id);
  const sv = subViews.get(id); // M6 B
  if (sv) { sv.dispose(); subViews.delete(id); }
  S.tabs = S.tabs.filter((t) => t !== id);
  S.layout = closeInLayout(S.layout, id, S.tabs);
  layoutPanes();
  scheduleRender();
  saveUi();
  focusTerminal();
}

/** @param {string} id */
function selectTab(id) {
  S.layout = showInPane(S.layout, id);
  const e = S.entries.get(id);
  if (e) S.currentSpace = e.agent.spaceId;
  const sp = parseSubTabId(id); // M6 B
  const space = sp && parentInfo(ctx, sp.agentId).spaceId;
  if (space) S.currentSpace = space;
  layoutPanes();
  renderChrome();
  saveUi();
  focusTerminal();
}

/** Focus the focused pane's terminal on the next frame (after layout), unless a dialog opened in between. */
function focusTerminal() {
  requestAnimationFrame(() => {
    // A shortcut like Ctrl+K can open a dialog within the same frame; taking focus back would send
    // what the user types into the dialog to the agent instead.
    if (isModalOpen()) return;
    const id = focusedId();
    const v = id && S.views.get(id);
    if (v) v.focus();
    const sv = id && subViews.get(id); // M6 B
    if (sv) sv.focus();
  });
}

function doToggleSplit() {
  S.layout = toggleSplit(S.layout, S.tabs);
  layoutPanes();
  renderChrome();
  saveUi();
  focusTerminal();
}

/** @type {Array<{root:HTMLElement, head:HTMLElement, sub:HTMLElement, host:HTMLElement, foot:HTMLElement, ro:ResizeObserver}>} */
const paneEls = [];
const workspace = /** @type {HTMLElement} */ (document.getElementById('workspace'));

/** @param {number} i */
function paneEl(i) {
  if (!paneEls[i]) {
    const head = h('div', { class: 'pane-head' });
    const sub = h('div', { class: 'pane-sub' }); // M4: the subagent bar (track C)
    const host = h('div', { class: 'term-host' });
    const foot = h('div', { class: 'pane-foot' });
    const root = h('section', { class: 'pane', dataset: { pane: String(i) } }, head, sub, host, foot);
    root.addEventListener('mousedown', () => {
      if (S.layout.focused !== i && i < S.layout.panes.length) { S.layout = { ...S.layout, focused: i }; markFocus(); scheduleRender(); }
    }, true);
    let raf = 0;
    const ro = new ResizeObserver(() => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => {
        const id = S.layout.panes[i];
        const v = id && S.views.get(id);
        if (v) v.fit();
      });
    });
    ro.observe(host);
    paneEls[i] = { root, head, sub, host, foot, ro };
  }
  return paneEls[i];
}

/** Put each pane's terminal (or the empty state) in place. Terminals are moved, never rebuilt. */
function layoutPanes() {
  // While a view (Grid, ...) is shown, its tiles may hold the TerminalView elements: don't take them
  // back. setView('terminals') calls layoutPanes() and moves every pane agent's element home.
  if (S.view !== 'terminals') return;
  const n = S.layout.panes.length;
  workspace.classList.toggle('split', n > 1);
  const keep = [];
  for (let i = 0; i < n; i++) {
    const p = paneEl(i);
    keep.push(p.root);
    const id = S.layout.panes[i];
    const v = id ? S.views.get(id) : null;
    const sv = id ? subViews.get(id) : null; // M6 B: a subagent's conversation
    if (v) {
      if (v.el.parentElement !== p.host) p.host.replaceChildren(v.el);
    } else if (sv) {
      if (sv.el.parentElement !== p.host) p.host.replaceChildren(sv.el);
    } else {
      p.host.replaceChildren(emptyState());
    }
  }
  // remove extra panes, and park terminals that are not on screen
  for (let i = n; i < paneEls.length; i++) paneEls[i].root.remove();
  for (const [id, v] of S.views) if (!S.layout.panes.includes(id) && v.el.isConnected) v.el.remove();
  const banner = workspace.querySelector('.conn-banner');
  workspace.replaceChildren(...(banner ? [banner] : []), ...keep);
  markFocus();
  requestAnimationFrame(() => {
    for (const id of S.layout.panes) {
      const v = id && S.views.get(id);
      if (v) v.fit(true);
      const sv = id && subViews.get(id);
      if (sv) sv.show();
    }
  });
}

function markFocus() {
  paneEls.forEach((p, i) => p.root.classList.toggle('focused', i === S.layout.focused && S.layout.panes.length > 1));
}

function emptyState() {
  if (!S.spaces.length && S.loaded) {
    return h('div', { class: 'empty' },
      h('div', { class: 'empty-mark' }),
      h('div', { class: 'empty-title' }, 'Welcome to Helmio'),
      h('div', { class: 'empty-sub' }, 'Which tools do you have? Helmio looked for them on this computer. You can change this later under Tools.'),
      toolsList(ctx, { welcome: true }),
      h('div', { class: 'empty-actions' }, h('button', { class: 'btn primary', id: 'welcome-go', onclick: () => settleMarks(ctx, true).then(addSpace) }, icon('folder'), 'Continue: add a project folder')),
      h('div', { class: 'hint' }, 'Agents work in that folder and keep running when you close this window.'));
  }
  const needy = sortAgents(entriesArr()).filter((e) => e.status && e.status.state === 'needs_you').slice(0, 3);
  return h('div', { class: 'empty' },
    h('div', { class: 'empty-icon' }, icon('terminal')),
    h('div', { class: 'empty-title' }, 'No agent in this pane'),
    h('div', { class: 'empty-sub' }, 'Open one from the sidebar, or start a new one.'),
    h('div', { class: 'empty-actions' },
      h('button', { class: 'btn primary', onclick: newAgent, disabled: !S.spaces.length }, icon('plus'), 'New agent', kbd(MOD, 'T')),
      h('button', { class: 'btn', onclick: quickSwitch }, icon('search'), 'Jump to agent', kbd(MOD, 'K'))),
    needy.length ? h('div', { class: 'empty-needs' },
      h('div', { class: 'empty-needs-title' }, 'Waiting for you'),
      needy.map((e) => h('button', { class: 'empty-need', onclick: () => openAgent(e.agent.id) },
        h('span', { class: 'dot st-needs_you' }),
        h('span', { class: 'empty-need-name' }, e.agent.name),
        h('span', { class: 'empty-need-msg' }, describeActivity(e.status)),
        h('span', { class: 'empty-need-space' }, spaceName(e.agent.spaceId))))) : null,
    h('div', { class: 'shortcuts' },
      shortcutRow([MOD, 'T'], 'New agent'), shortcutRow([MOD, 'K'], 'Jump to agent'),
      shortcutRow([MOD, 'Tab'], 'Next tab'), shortcutRow([MOD, '1–9'], 'Go to tab'),
      shortcutRow([MOD, '\\'], 'Split / unsplit'), shortcutRow([MOD, 'W'], 'Close tab')));
}
/** @param {string[]} keys @param {string} label */
function shortcutRow(keys, label) {
  return h('div', { class: 'shortcut' }, kbd(...keys), h('span', null, label));
}

// ---------- chrome rendering ----------
const els = {
  crumb: /** @type {HTMLElement} */ (document.getElementById('crumb')),
  tabs: /** @type {HTMLElement} */ (document.getElementById('tabs')),
  actions: /** @type {HTMLElement} */ (document.getElementById('top-actions')),
  sidebar: /** @type {HTMLElement} */ (document.getElementById('sidebar')),
};

let renderCount = 0;
function renderChrome() {
  renderCount++;
  const at = document.activeElement; // the sidebar and the top bar are rebuilt: keep the keyboard on the same button
  const atId = at && (els.sidebar.contains(at) || els.actions.contains(at)) ? at.id : '';
  pruneSubTabs(); // M6 B
  const visible = visibleIds();
  const focused = focusedId();
  const entries = entriesArr();

  // top bar: current space + tabs
  const space = S.spaces.find((s) => s.id === S.currentSpace);
  mount(els.crumb, space
    ? h('span', { class: 'crumb-space', title: space.path }, icon('folder'), h('span', { class: 'crumb-name' }, space.name))
    : h('span', { class: 'crumb-space muted' }, S.loaded ? 'No space' : '…'));

  mount(els.tabs,
    ...S.tabs.map((id, i) => {
      if (isSubTab(id)) return subTabEl(id, i, focused, visible); // M6 B
      const e = S.entries.get(id);
      const st = e && e.status ? e.status.state : 'stopped';
      const tab = h('div', {
        class: `tab st-${st}${id === focused ? ' active' : ''}${visible.has(id) && id !== focused ? ' shown' : ''}`,
        role: 'tab', 'aria-selected': String(id === focused), tabindex: '-1',
        title: `${e ? e.agent.name : id} · ${e ? spaceName(e.agent.spaceId) : ''}${i < 9 ? `  (${MOD}+${i + 1})` : ''}`,
        dataset: { agent: id },
        onmousedown: (/** @type {MouseEvent} */ ev) => { if (ev.button === 1) { ev.preventDefault(); closeTab(id); } },
        onclick: () => selectTab(id),
      },
      h('span', { class: `dot st-${st}` }),
      e ? providerBadge(e.agent) : null,
      e ? roleBadge(e.agent, { compact: true }) : null,
      h('span', { class: 'tab-name' }, e ? e.agent.name : id),
      h('button', { class: 'tab-close', title: `Close tab (${MOD}+W); the agent keeps running`, onclick: (/** @type {Event} */ ev) => { ev.stopPropagation(); closeTab(id); } }, icon('close')));
      return tab;
    }),
    h('button', { class: 'tab-new', title: `New agent (${MOD}+T)`, onclick: newAgent, disabled: !S.spaces.length }, icon('plus')));
  const activeTab = els.tabs.querySelector('.tab.active');
  if (activeTab && /** @type {any} */ (activeTab).scrollIntoView) /** @type {any} */ (activeTab).scrollIntoView({ block: 'nearest', inline: 'nearest' });

  const split = S.layout.panes.length > 1;
  const needs = waitingCount(entries, S.external);
  const nav = { names: VIEW_NAMES, labels: VIEW_LABELS, current: S.view, lastLayout, needs, mod: MOD, pick: (/** @type {string} */ name) => setView(/** @type {any} */ (name)) };
  mount(els.actions,
    h('span', { class: 'top-sep', 'aria-hidden': 'true' }),
    usageMeter(ctx), // M4 track B
    layoutSwitch(nav),
    needs ? h('button', { class: 'needs-pill', title: 'Open the agent that has waited longest', onclick: openNextNeedy }, `${needs} need${needs === 1 ? 's' : ''} you`) : null,
    h('button', { class: `icon-btn${split ? ' on' : ''}`, id: 'btn-split', title: `${split ? 'Unsplit' : 'Split'} (${MOD}+\\)`, onclick: doToggleSplit }, icon(split ? 'unsplit' : 'split')),
    appMenuButton(ctx));
  document.title = needs ? `(${needs}) Helmio` : 'Helmio';
  activityDrawer.update(); // M3 Activity UI
  updateAttention(ctx); // taskbar badge + window flash (Approvals track)

  renderSidebar(els.sidebar, {
    spaces: S.spaces, entries, currentSpace: S.currentSpace, visible, openTabs: new Set(S.tabs),
    conn: S.conn, version: S.version, mod: MOD, nav: pageNav(nav), view: S.view,
  }, {
    // Picking a space shows its agents as the Grid (the Board filters by space itself, so stay on it).
    selectSpace: (id) => { ctx.selectSpace(id); if (S.view !== 'grid' && S.view !== 'board') setView('grid'); },
    addSpace, openAgent, newAgent, quickSwitch,
  }, ctx);

  S.layout.panes.forEach((id, i) => renderPaneChrome(i, id));
  renderBanner();
  updateBanner.update(); // M5 D
  codeburnPopup.update(); // v7
  const cur = S.view !== 'terminals' ? viewInstance(S.view) : null;
  if (cur) cur.update();
  const again = atId && document.activeElement === document.body ? document.getElementById(atId) : null;
  if (again) again.focus({ preventScroll: true });
}

// ---------- views (Grid, Board, Tasks, Inbox, Library, Dashboards); components/nav.js draws the buttons ----------
/** @type {import('./context.js').ViewName[]} */
const VIEW_NAMES = ['terminals', 'grid', 'board', 'inbox', 'tasks', 'library', 'tools', 'dashboards'];
/** Terminals, Grid or Board: where the Agents page returns to. */
let lastLayout = 'terminals';
const VIEW_FACTORIES = /** @type {Record<string, (ctx: any) => import('./context.js').View>} */ ({
  grid: createGridView, board: createBoardView, inbox: createInboxView, library: createLibraryView, dashboards: createDashboardsView,
  tasks: createTasksView, tools: createToolsView,
});
const VIEW_LABELS = /** @type {Record<string, [string, string]>} */ ({
  terminals: ['Terminals', 'T'], grid: ['Grid', 'G'], board: ['Board', 'B'], inbox: ['Inbox', 'A'], library: ['Library', 'L'], dashboards: ['Dashboards', 'D'], tasks: ['Tasks', 'K'], tools: ['Tools', 'O'],
});
/** @type {Map<string, import('./context.js').View>} */
const viewInstances = new Map();
const viewHost = /** @type {HTMLElement} */ (document.getElementById('view-host'));

/** @param {string} name */
function viewInstance(name) {
  let v = viewInstances.get(name);
  if (!v && VIEW_FACTORIES[name]) {
    v = VIEW_FACTORIES[name](ctx);
    v.el.hidden = true;
    viewHost.append(v.el);
    viewInstances.set(name, v);
  }
  return v || null;
}

/** @param {import('./context.js').ViewName} name @param {{quiet?: boolean}} [opts] quiet: no render/save (caller does it) */
function setView(name, opts = {}) {
  if (!VIEW_NAMES.includes(name)) return;
  const prev = S.view;
  if (prev !== name && prev !== 'terminals') {
    const pv = viewInstances.get(prev);
    if (pv) { pv.el.hidden = true; if (pv.hide) pv.hide(); }
  }
  S.view = name;
  if (LAYOUTS.includes(name)) lastLayout = name;
  const terminals = name === 'terminals';
  workspace.hidden = !terminals;
  viewHost.hidden = terminals;
  if (!terminals) {
    const v = viewInstance(name);
    if (v && (prev !== name || v.el.hidden)) { v.el.hidden = false; if (v.show) v.show(); }
  }
  if (opts.quiet) return;
  saveUi();
  if (terminals) { layoutPanes(); focusTerminal(); }
  renderChrome();
}

/** @type {import('./context.js').ViewContext} */
const ctx = {
  state: () => S,
  client,
  rpc: (method, params) => rpc(method, params),
  openAgent: (id) => openAgent(id),
  createAgent: (params) => createAgent(params),
  newAgent: (spaceId, preset) => { if (spaceId) S.currentSpace = spaceId; newAgent(preset || {}); },
  editAgent: (id) => openAgentEditDialog(ctx, id),
  setView: (name) => setView(name),
  selectSpace: (id) => { S.currentSpace = id; saveUi(); scheduleRender(); },
  render: () => scheduleRender(),
  toast: (text, kind) => toast(text, kind),
  spaceName: (id) => spaceName(id),
  bridge,
  mod: MOD,
  platform,
  terminal: (id) => ensureView(id, { tab: false }),
  releaseTerminal: (id) => releaseTerminal(id),
  subagents: (agentId) => S.subagents.get(agentId) || [],
  external: () => S.external,
  openActivity: (agentId, subagentId) => { S.activityFor = { agentId, ...(subagentId ? { subagentId } : {}) }; scheduleRender(); },
  closeActivity: () => { S.activityFor = null; scheduleRender(); },
  onActivity: (fn) => { activityListeners.add(fn); return () => { activityListeners.delete(fn); }; },
  usage: () => S.usage,
  tasks: (spaceId) => [...S.tasks.values()].filter((t) => !spaceId || t.spaceId === spaceId),
  onSubagentOutput: (fn) => { subOutputListeners.add(fn); return () => { subOutputListeners.delete(fn); }; },
  // v6 (M6 B): open a subagent like an agent: a read-only conversation in a tab / pane
  openSubagent: (agentId, subagentId) => openSubagent(agentId, subagentId),
};

// M5 D: core-version banner + update notice state
const updateBanner = createUpdateBanner(ctx, document.body);
initUpdates(bridge, scheduleRender);
const codeburnPopup = createCodeburnPopup(ctx); // v7: CodeBurn suggestions (core/codeburn.js)

// M3 Activity UI: the drawer lives in the app grid, next to the main area.
const activityDrawer = createActivityDrawer(ctx);
/** @type {HTMLElement} */ (document.getElementById('app')).append(activityDrawer.el);

/** The session Ctrl+Shift+Y acts on: the tile / card under keyboard focus, else the focused pane's agent. @returns {string|null} */
function activityTarget() {
  const at = document.activeElement && document.activeElement.closest('[data-agent]');
  const id = at && /** @type {HTMLElement} */ (at).dataset.agent;
  if (id && (S.entries.has(id) || S.external.some((x) => x.id === id))) return id;
  return editTarget();
}

/** @param {number} i @param {string|null} id */
function renderPaneChrome(i, id) {
  const p = paneEl(i);
  const e = id ? S.entries.get(id) : null;
  const split = S.layout.panes.length > 1;
  const closePane = split ? h('button', { class: 'icon-btn small', title: `Close this pane (${MOD}+\\ unsplits)`, onclick: () => { S.layout = { panes: S.layout.panes.filter((_, j) => j !== i), focused: 0 }; layoutPanes(); renderChrome(); saveUi(); } }, icon('close')) : null;
  if (id && isSubTab(id) && subViews.has(id)) { renderSubPaneChrome(i, id, closePane); return; } // M6 B
  if (!e) {
    p.root.classList.add('is-empty');
    mount(p.head, h('span', { class: 'pane-title muted' }, split ? `Pane ${i + 1}` : ''), h('span', { class: 'grow' }), closePane);
    mount(p.foot);
    mount(p.sub);
    if (S.loaded && !p.host.querySelector('.empty')) p.host.replaceChildren(emptyState());
    return;
  }
  p.root.classList.remove('is-empty');
  const st = e.status ? e.status.state : 'stopped';
  const running = e.running && !['stopped', 'exited'].includes(st);
  mount(p.head,
    h('span', { class: `dot st-${st}` }),
    providerBadge(e.agent),
    roleBadge(e.agent),
    h('span', { class: 'pane-title' }, e.agent.name),
    h('span', { class: 'pane-path', title: e.agent.cwd }, `${spaceName(e.agent.spaceId)}  ·  ${e.agent.cwd}`),
    h('span', { class: 'grow' }),
    approvalButtons(ctx, e),
    running
      ? h('button', { class: 'btn ghost small', title: e.agent.provider === 'custom' ? 'Stop this program' : `Stop the ${providerOf(e.agent).label} process (the chat is kept)`, onclick: () => rpc('agents.stop', { id: e.agent.id }) }, icon('stop'), 'Stop')
      : h('button', { class: 'btn primary small', title: e.agent.provider === 'custom' ? 'Start this program again' : 'Resume this session', onclick: () => rpc('agents.resume', { id: e.agent.id }) }, icon('play'), 'Resume'),
    closePane);

  mount(p.sub, paneSubagentBar(ctx, e.agent.id)); // M4 track C
  const usage = (e.status && e.status.usage) || {};
  const mode = e.agent.mode === 'acceptEdits' ? 'Accept edits' : e.agent.mode === 'plan' ? 'Plan' : '';
  mount(p.foot,
    h('span', { class: `state-chip st-${st}` }, h('span', { class: `dot st-${st}` }), stateLabel(st)),
    h('span', { class: 'foot-activity', title: describeActivity(e.status) }, describeActivity(e.status).replace(/^Done · /, '')),
    h('span', { class: 'grow' }),
    mode ? h('span', { class: 'foot-item mode' }, mode) : null,
    !hasContext(e.agent, usage) ? null : contextGauge(usage), // M4 track B; another tool's is shown once known
    !hasContext(e.agent, usage) ? null : h('span', { class: 'foot-item foot-total', title: `${usage.total || 0} tokens used in this whole session (input + output + cache writes), not the context size${usage.costUsd ? `. API-equivalent estimate: ${formatCost(usage.costUsd)}` : ''}` }, h('span', { class: 'foot-num' }, formatTokens(usage.total)), ' session total'),
    h('span', { class: 'foot-item model' }, e.agent.provider === 'custom' ? e.agent.command : modelLabel(usage.model || e.agent.model)));
}

function renderBanner() {
  let b = workspace.querySelector('.conn-banner');
  const show = S.everConnected && S.conn !== 'open';
  if (!show) { if (b) b.remove(); return; }
  if (!b) {
    b = h('div', { class: 'conn-banner' }, h('span', { class: 'spinner' }), 'Reconnecting to the core… your agents keep running.');
    workspace.prepend(b);
  }
}

// ---------- actions ----------
/** @param {string} method @param {any} params */
async function rpc(method, params) {
  try {
    return await client.call(method, params);
  } catch (e) {
    toast(`${method} failed: ${/** @type {any} */ (e).message}`, 'error');
    return undefined;
  }
}

/** @param {{prompt?: string}} [preset] e.g. the Library's "Try it" fills in "/skill-name " */
function newAgent(preset = {}) {
  if (!S.spaces.length) { addSpace(); return; }
  openNewAgentDialog({ tools: dialogTools(ctx), spaces: S.spaces, entries: entriesArr(), spaceId: S.currentSpace, mod: MOD, prompt: preset.prompt, warning: (provider) => limitWarning(ctx, provider) }, async (p) => {
    /** @type {any} */
    const params = { spaceId: p.spaceId, name: p.name };
    if (p.prompt) params.prompt = p.prompt;
    if (p.model) params.model = p.model;
    if (p.mode) params.mode = p.mode;
    if (p.worktree) params.worktree = true;
    if (p.role) params.role = p.role;
    if (p.provider) params.provider = p.provider;
    if (p.command) params.command = p.command;
    await createAgent(params);
  });
}

/**
 * agents.create, then show the new agent (tab + pane). The New agent dialog and the CodeBurn pop-up both start agents here.
 * @param {any} params agents.create params @returns {Promise<any>} the Agent
 */
async function createAgent(params) {
  const agent = await client.call('agents.create', params, { timeout: 60000 }); // slow launches (worktree, shell lookup) must not time out and get retried into a duplicate
  if (!S.entries.has(agent.id)) {
    S.entries.set(agent.id, { agent, status: { agentId: agent.id, state: 'starting', counts: { tools: 0, turns: 0, errors: 0, subagents: 0 }, files: [], usage: { total: 0, context: 0, contextPct: 0, model: agent.model || '' }, history: [], updatedAt: Date.now() }, running: true });
  }
  openAgent(agent.id);
  return agent;
}

async function addSpace() {
  const folder = await bridge.pickFolder();
  if (!folder) return;
  const space = await rpc('spaces.add', { path: folder });
  if (space) {
    if (!S.spaces.some((s) => s.id === space.id)) S.spaces = [...S.spaces, space];
    S.currentSpace = space.id;
    settleMarks(ctx);
    saveUi();
    layoutPanes();
    renderChrome();
  }
}

function quickSwitch() {
  if (modalKind() === 'quick-switch') { closeModal(); return; }
  /** M6 B: subagents are listed after the agents. */
  const subagents = [];
  for (const [agentId, list] of S.subagents) {
    if (!parentExists(agentId)) continue;
    const parent = parentInfo(ctx, agentId);
    for (const sub of list) subagents.push({ agentId, parentName: parent.name, spaceId: parent.spaceId, sub });
  }
  openQuickSwitcher({ entries: entriesArr(), spaces: S.spaces, subagents }, openAgent, openSubagent);
}

function openNextNeedy() {
  const next = sortAgents(entriesArr()).find((e) => e.status && e.status.state === 'needs_you');
  if (next) openAgent(next.agent.id);
  else setView('inbox'); // only sessions outside the app wait: the Inbox lists them
}

// ---------- keyboard ----------
/**
 * The agent F2 edits: the one under keyboard focus (a Grid tile, Board card or sidebar card), else the
 * focused pane's agent while Terminals is shown. Never a hidden pane's agent behind another view.
 * @returns {string|null}
 */
function editTarget() {
  const at = document.activeElement && document.activeElement.closest('.tile[data-agent], .board-card[data-agent], .agent-card[data-agent], .inbox-row[data-agent], .term-slot[data-agent]');
  const id = at && /** @type {HTMLElement} */ (at).dataset.agent;
  if (id && S.entries.has(id)) return id;
  if (S.view === 'terminals') { const f = focusedId(); return f && S.entries.has(f) ? f : null; } // a subagent tab is not an agent
  // focus is on a list or the page, not on an agent: the selected Inbox row, the last focused Grid tile
  const sel = document.querySelector(S.view === 'inbox' ? '.inbox-row.sel' : S.view === 'grid' ? '.tile.focused' : '.none');
  const sid = sel && /** @type {HTMLElement} */ (sel).dataset.agent;
  return sid && S.entries.has(sid) ? sid : null;
}

window.addEventListener('keydown', (ev) => {
  const sc = shortcutFor(ev, platform);
  if (!sc) return;
  const inTerminal = !!(document.activeElement && document.activeElement.closest('.term-slot'));
  if ((sc.action === 'copy' || sc.action === 'paste') && !inTerminal && document.activeElement && document.activeElement.closest('.subagent-view')) {
    // M6 B: a subagent's conversation is read-only text: Ctrl+Shift+C copies the selection, paste does nothing
    ev.preventDefault();
    ev.stopPropagation();
    const sv = subViews.get(focusedId() || '');
    const text = sc.action === 'copy' && sv ? sv.getSelection() : '';
    if (text) navigator.clipboard.writeText(text).catch(() => {});
    return;
  }
  if (sc.action === 'copy' || sc.action === 'paste') {
    if (!inTerminal) return; // native copy/paste in inputs
    ev.preventDefault();
    ev.stopPropagation();
    const id = focusedId();
    const v = id && S.views.get(id);
    if (!v) return;
    if (sc.action === 'copy' && v.hasSelection()) navigator.clipboard.writeText(v.getSelection()).catch(() => {});
    if (sc.action === 'paste') navigator.clipboard.readText().then((t) => t && v.paste(t)).catch(() => {});
    return;
  }
  if (isModalOpen() && (sc.action !== 'quickSwitch' || foreignModalOpen())) return;
  ev.preventDefault();
  ev.stopPropagation();
  if (sc.action === 'view' && sc.view === 'usage') { openUsageSection(ctx); return; }
  if (sc.action === 'view' && sc.view) { setView(/** @type {any} */ (sc.view)); return; }
  if (sc.action === 'settings') { openSettingsDialog(ctx); return; }
  if (sc.action === 'activity') { S.activityFor = toggleTarget(S.activityFor, activityTarget()); scheduleRender(); return; }
  if (sc.action === 'editAgent') { const id = editTarget(); if (id) openAgentEditDialog(ctx, id); return; }
  const cur = focusedId();
  const idx = cur ? S.tabs.indexOf(cur) : -1;
  switch (sc.action) {
    case 'newAgent': newAgent(); break;
    case 'quickSwitch': quickSwitch(); break;
    case 'toggleSplit': doToggleSplit(); break;
    case 'closeTab':
      if (cur) closeTab(cur);
      else if (S.layout.panes.length > 1) doToggleSplit();
      break;
    case 'nextTab':
    case 'prevTab': {
      const n = cycleIndex(idx, S.tabs.length, sc.action === 'nextTab' ? 1 : -1);
      if (n >= 0) selectTab(S.tabs[n]);
      break;
    }
    case 'gotoTab':
      if (sc.index !== undefined && S.tabs[sc.index]) selectTab(S.tabs[sc.index]);
      break;
  }
}, true);

// relative times in the sidebar
setInterval(scheduleRender, 20000);

// ---------- debug hook for e2e tests and screenshots (read-only) ----------
/** @type {any} */ (window).__cc = {
  snapshot: () => ({ conn: S.conn, tabs: [...S.tabs], layout: JSON.parse(JSON.stringify(S.layout)), currentSpace: S.currentSpace, view: S.view, agents: entriesArr().map((e) => e.agent.id) }),
  /** Text of an open terminal's buffer. @param {string} id */
  termText: (id) => {
    const v = S.views.get(id);
    if (!v) return null;
    const buf = v.term.buffer.active;
    const out = [];
    for (let i = 0; i < buf.length; i++) out.push(buf.getLine(i).translateToString(true));
    return out.join('\n');
  },
  /** Agents that have a TerminalView right now (tabs, panes and live grid tiles). */
  liveTerminals: () => [...S.views.keys()],
  /** M6 B: tab ids of the subagent views alive right now. */
  subViews: () => [...subViews.keys()],
  openSubagent: (/** @type {string} */ a, /** @type {string} */ s) => ctx.openSubagent(a, s),
  /** How many times renderChrome ran (to catch render loops). */
  renders: () => renderCount,
  /** M3: what the activity drawer shows, and a way to open it for a session without a tile (tests). */
  activityFor: () => (S.activityFor ? { ...S.activityFor } : null),
  openActivity: (/** @type {string} */ id, /** @type {string} [sub] */ sub) => ctx.openActivity(id, sub),
  termSize: (/** @type {string} */ id) => { const v = S.views.get(id); return v ? { cols: v.term.cols, rows: v.term.rows } : null; },
};

applySettings(ctx);
renderChrome();
layoutPanes();
client.start();
