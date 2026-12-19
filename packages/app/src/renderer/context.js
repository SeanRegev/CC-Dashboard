// @ts-check
/**
 * The context every view and component gets from app.js (owner: lead). Views read state through it
 * and act through it; they never import app.js. Add to it only through the lead.
 *
 * @typedef {Object} ViewContext
 * @property {() => any} state              the app state S (read-only by convention): spaces, entries (Map), currentSpace, tabs, layout, view, conn,
 *                                          subagents (Map), external, activityFor (v3), usage (v4), tasks (Map, v5)
 * @property {import('./client.js').CoreClient} client
 * @property {(method: string, params?: any) => Promise<any>} rpc   client.call that shows a toast on failure and resolves undefined
 * @property {(id: string) => void} openAgent        show the agent in the Terminals view (tab + focused pane)
 * @property {(params: {spaceId: string, name: string, prompt?: string, model?: string, mode?: string, effort?: string, worktree?: boolean, role?: any}) => Promise<any>} createAgent
 *                                          agents.create, then opens the new agent (tab + pane); rejects when the core refuses
 * @property {(spaceId?: string, preset?: {prompt?: string}) => void} newAgent   the New agent dialog (optionally preset to a space and a first prompt)
 * @property {(id: string) => void} editAgent        rename / change role (Settings track's dialog)
 * @property {(name: ViewName) => void} setView
 * @property {(id: string|null) => void} selectSpace
 * @property {() => void} render                     schedule a re-render of the chrome and the current view
 * @property {(text: string, kind?: 'info'|'error') => void} toast
 * @property {(spaceId: string) => string} spaceName
 * @property {any} bridge                            window.cc from preload.js
 * @property {string} mod                            'Ctrl' or '⌘'
 * @property {string} platform
 * @property {(id: string) => import('./terminal.js').TerminalView} terminal  the agent's live TerminalView (created and attached on demand)
 * @property {(id: string) => void} releaseTerminal  detach a TerminalView no tab, pane or tile shows any more
 * @property {(agentId: string) => any[]} subagents  (v3) Subagent[] of an agent or an outside session ("ext:…"), kept live
 * @property {() => any[]} external                 (v3) ExternalSession[], kept live
 * @property {(agentId: string, subagentId?: string) => void} openActivity  (v3) show that session's activity drawer (S.activityFor)
 * @property {() => void} closeActivity              (v3)
 * @property {(fn: (agentId: string, entries: any[]) => void) => () => void} onActivity  (v3) new activity lines; returns unsubscribe
 * @property {() => any} usage                      (v4) the latest Usage (protocol.js), null until loaded; kept live by usage.changed
 * @property {(spaceId?: string) => any[]} tasks    (v5) Task[] (of one space, or all), oldest first; kept live by task.changed
 * @property {(fn: (agentId: string, subagentId: string, lines: any[]) => void) => () => void} onSubagentOutput  (v6) new
 *                                          TranscriptLines of a subagent (subagent.output); returns unsubscribe. Older lines: subagents.transcript
 * @property {(agentId: string, subagentId: string) => void} openSubagent  (v6) open a subagent like an agent: its read-only
 *                                          conversation in a tab / pane (track B)
 *
 * @typedef {'terminals'|'grid'|'board'|'inbox'|'library'|'dashboards'|'tasks'|'tools'} ViewName
 *
 * @typedef {Object} View
 * @property {HTMLElement} el
 * @property {() => void} update     called on every render while the view is shown
 * @property {() => void} [show]
 * @property {() => void} [hide]
 */
export {};
