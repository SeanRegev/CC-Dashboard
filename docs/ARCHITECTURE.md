# Helmio architecture

A desktop app that shows all your Claude Code sessions in one window. Windows first, then macOS and Linux.
Every agent is a real `claude` process in a real terminal; Helmio never re-implements Claude Code.

```
┌──────────────────────────── Electron app (packages/app) ────────────────────────────┐
│  main process: window, native notifications, starts/finds the core, menus           │
│  renderer:  sidebar (spaces · agents · inbox)  │  tabs + split panes of xterm.js      │
└───────────────▲──────────────────────────────────────────────────────────────────────┘
                │  WebSocket JSON-RPC on 127.0.0.1:<port>, token auth (packages/shared/protocol.js)
┌───────────────┴────────────── cc-core (packages/core) ──────────────────────────────┐
│  a long-lived local service: keeps agents alive when the window closes or updates    │
│  • PTY manager: node-pty (ConPTY on Windows) runs each `claude`                     │
│  • status engine: Claude Code hooks → POST /hook → working / needs_you / idle …      │
│  • store: ~/.cc-dashboard/state.json (spaces, agents), status in memory + snapshot   │
│  • scrollback ring buffer per agent, replayed when a window attaches                 │
└──────────────────────────────────────────────────────────────────────────────────────┘
```

## Layers and owners

| Layer | Folder | Owner (subagent) |
|---|---|---|
| Contracts | `packages/shared` | lead (changes need the lead) |
| Core service | `packages/core` | Core |
| Desktop shell | `packages/app/src/main`, `packages/app/src/renderer` (panes, tabs, keys, themes) | Shell |
| Views | `packages/app/src/renderer/views` (sidebar, inbox, board, allow/deny) | Views (milestone 2) |
| Orchestration | `packages/core/src/orchestrate` (`tasks.js` queue and done rule, `router.js` difficulty routing, `worktree.js` git worktrees, `review.js` review gate) | Orchestration (milestone 5, 0.5) |
| Loadout | `packages/core/src/loadout.js` (per-space MCP servers, `mcp.json`) | Core (milestone 5, 0.5) |
| Agents that start agents | `packages/core/src/delegate.js` (the `helmio` MCP server) | Core |
| Main's subagents | `packages/core/src/crew.js` (the `--agents` JSON) | Core |
| Updates | `packages/app/src/main/updates.js` (update notice), `renderer/components/update-banner.js` (core version banner) | Shell (milestone 5, 0.5) |
| Insight | `packages/core/src/insight` (usage, loadout, timeline) | Insight (milestone 3) |
| Activity and outside sessions | `packages/core/src/activity.js`, `external.js`, `transcript.js` | Core (milestone 3, 0.3) |
| Subagent transcripts | `packages/core/src/subagent-transcript.js` | Core (milestone 6, 0.6) |
| Subagent view and cards | `packages/app/src/renderer/components/subagent-view.js`, `subagent-cards.js` | Shell (milestone 6, 0.6) |
| Status line and usage | `packages/core/src/statusline.js`, `statusline-relay.js`, `usage.js` | Core (milestone 4, 0.4) |
| Tests, CI, installers | `tests/`, `.github/workflows`, `electron-builder.yml` | QA & Release |

## Decisions

- **Plain JavaScript (CommonJS in main/core, ES modules in the renderer), no bundler.** Type hints with JSDoc and `// @ts-check`. Fewer moving parts on Windows.
- **The core runs on Electron's own Node** in the installed app (`ELECTRON_RUN_AS_NODE=1`), so users install nothing else. In development and tests it runs on system Node. `node-pty` (1.1+) is a Node-API addon with prebuilt Windows binaries, so the same binary works under both and nothing is compiled or rebuilt.
- **Discovery:** the core writes `~/.cc-dashboard/core.json` = `{ "port", "token", "pid", "version" }` (file mode 600). The app reads it; if missing or the pid is dead, it starts the core detached.
- **Security:** the core listens on 127.0.0.1 only; every WebSocket and HTTP request must carry the token.
- **Status comes from Claude Code hooks**, passed with `claude --settings <file>`; the user's own settings are never edited.
- **Session identity:** each agent gets `--session-id <uuid>` at start, so it can be resumed with `--resume <uuid>`.
- **Claude executable:** `CC_CLAUDE` env var if set (tests point it at `tests/fake-claude.js`), else `claude` found on PATH (`claude.exe` / `claude.cmd` on Windows).
- **Worktrees** (0.5, see below) live in `<repo>/.cc-dashboard/worktrees/<agent>` so Claude treats them as trusted, hidden via `.git/info/exclude`.
- **The activity log costs no tokens.** It is built from hook events and, for outside sessions, from Claude's transcript files. No model is called to write or read it.

## Activity, subagents and outside sessions (0.3)

**`activity.js` (hooks → log).** `core.js` calls `activity.onHook()` before each hook is applied to the status. Each
event becomes one `ActivityEntry` (kinds in `protocol.js`), with `subagentId` taken from the payload's `agent_id`
(or `''` for the session itself). Detail and text are capped (300 and 500 characters); tool responses and file
contents are never stored.

- **Titles:** Agent and Task `PreToolUse` calls are queued with their description and type. On `SubagentStart` the
  oldest queued call of the same type is paired with the subagent. If none is queued, the title comes from the
  subagent's `meta.json`, then from `background_tasks` in a later `Stop`, then from the type's label.
- **Persistence:** `<CC_HOME>/activity/<agentId>.jsonl`, appended in batches (≤ 250 ms) and flushed on shutdown.
  Sequence numbers continue across restarts. Past 2 MB the file is rewritten atomically with its newest lines.
  `agents.remove` deletes the files.
- **Events:** `activity` (batched, ≤ 100 ms) and `subagent.updated` (coalesced).

**`external.js` + `transcript.js` (outside sessions).** `external.js` watches `<claude config dir>/sessions/` for
running-session files (polled every 2 s; `CC_EXTERNAL_POLL_MS` for tests). A session is kept only if its pid is
alive and it is not one of our agents. `transcript.js` is pure parsing plus a small tailer: it reads
`<config>/projects/*/<sessionId>.jsonl` from a byte offset, tolerates a half-written last line, and reads subagents
from `subagents/agent-*.meta.json` and their own transcripts. Transcript entries stay in memory (the file is the
record), the last 2000 per session. Live sessions are read every second while working and every 3 s otherwise.

**`external.takeOver`.** The core re-reads the registry file and checks that the pid and session id still match. It
confirms the process is Claude (`tasklist` on Windows, `/proc/<pid>/cmdline` on Linux, `ps` on macOS). It refuses
`still_working` when the session is busy unless `force` is set, and `not_allowed` when the process cannot be
confirmed or does not exit within 10 s. It ends the process (`taskkill /T /F` on Windows, SIGTERM then SIGKILL after
3 s on other systems), then creates an agent with the same session id and starts it with `--resume` in the same
folder. The activity log carries over.

**Contract v3 (`packages/shared/protocol.js`).** Methods: `subagents.list`, `activity.list` (paged with `before`),
`external.list`, `external.takeOver`. Events: `subagent.updated`, `activity`, `external.changed`. New fields:
`AgentStatus.subagents` and `askedBy`. Error code `still_working`. Hook `SubagentStart`. Types: `Subagent`,
`ActivityEntry`, `ExternalSession`.

## Status line and usage (0.4)

Claude Code's status line gives the exact numbers: the context window, the context used, the cost, and the account's
rate limits. Helmio reads them from there instead of estimating them from the transcript.

**The relay.** Each agent starts with `--settings <hooks file>`, which sets `statusLine` to a launcher in
`<CC_HOME>` (`cc-statusline.cmd` on Windows, `cc-statusline.sh` elsewhere; same quoting as `cc-hook`). Claude runs that
launcher on each update with the session's JSON on stdin. The launcher runs `statusline-relay.js` with
`ELECTRON_RUN_AS_NODE=1`, and the relay does two things:

1. It POSTs the JSON to `${CC_CORE_URL}/statusline?agent=${CC_AGENT_ID}` with the `x-cc-token` header. It waits at most
   2 s, and errors are ignored.
2. It prints the status line. If the user has their own, the relay runs it and prints its output unchanged. If not, it
   prints a short default such as `Haiku 5.5 · ctx 10% · 5h 62%`.

When the core starts an agent, `statusline.js` `prepare()` finds the user's own `statusLine` the way Claude would
without our settings. It looks in `<cwd>/.claude/settings.local.json`, then `<cwd>/.claude/settings.json`, then
`<CLAUDE_CONFIG_DIR or ~/.claude>/settings.json`, and uses the first file that has one. Only `type: "command"` can run.
The core passes the result to the relay in `CC_STATUSLINE` (JSON: the command and the shell, plus a timeout), so the
relay does no searching. Claude runs status-line commands through **Git Bash** on Windows when it finds one (via
`CLAUDE_CODE_GIT_BASH_PATH`, the usual install folders, or Git's own `bin`), and through PowerShell otherwise. The
relay does the same. The relay prints nothing else and always exits 0, unless the user's command failed. A dead or
slow core never delays the line.

**The core side.** `core.handleStatusLine(id, payload)` hands the snapshot to `StatusLine.handle()`. For each agent it
keeps the latest snapshot and applies at most one per second (`THROTTLE_MS`). The last one always lands, because the
throttle is trailing. An unknown agent gets a 404.

- `AgentStatus.usage` (`source: 'statusline'`): `contextWindow` = `context_window_size`; `contextPct` =
  `used_percentage` when it is a number; `context` = the input-side tokens of `current_usage`; `costUsd` =
  `cost.total_cost_usd`; `model` = `model.id`. Before the first reply `used_percentage` is `null`, so the transcript
  estimate is kept and only the window comes from the status line. `total` keeps its old meaning: input, output and
  cache writes.
- **Account limits** (`Usage.limits`): taken from the freshest update that has `rate_limits`. The reset time is
  `resets_at` × 1000, because Claude sends seconds. `fromAgentId` names the agent that reported them.
- **Totals** (`byAgent`, `bySpace`, `byDay`): from **deltas** of `total_cost_usd`, `total_input_tokens` and
  `total_output_tokens` between updates of the same session. A value that goes down (a new process, `--resume`) starts
  a new baseline, so nothing is counted twice. `byDay` uses the local date.
- **Saving:** `<CC_HOME>/usage.json` (written atomically, debounced at 1 s, and flushed on shutdown). It holds
  `byAgent` (with names and space ids, so removed agents still read well), `bySpace`, `byDay` (about 90 days), the last
  limits, and the window last seen for each model id. `usage.changed` is broadcast at most once a second.

**The transcript fallback.** `usage.js` is used before the first update and for agents without a status line
(`source: 'transcript'`). It never assumes 200k when the window is known. The window is the first of these that exists:
the last status-line window for this agent; the window last seen for this model id (from `usage.json`); 1M if the
model id contains `[1m]`; 1M if the context is already over 200k; otherwise 200k.

**Contract v4 (`packages/shared/protocol.js`).** `AgentStatus.usage` (`AgentUsage`), `Subagent.model`, the `Usage` and
`UsageTotals` types. Method `usage.get`. Event `usage.changed`. HTTP `POST /statusline?agent=<id>` with the same token
rules as `/hook`: 200 `{ok: true}`, or 404 for an unknown agent.

## Tasks, worktrees and the review gate (0.5)

**Worktrees (`orchestrate/worktree.js`).** A worktree is `<repo>/.cc-dashboard/worktrees/<agentId>`, rooted at the repo
top even when the space is a sub-folder. Its branch is `cc/<agentId>`, made from the space's current branch. The base
is kept in the repo config as `branch.cc/<id>.ccbase`, so it survives a restart. The worktrees folder goes into
`.git/info/exclude`. A folder that is not a git repo has no worktree option.

- **Git status.** `AgentStatus.git` = `{ branch, base, ahead, behind, dirty, files }`, from `git status --porcelain=v2 -b`
  and `rev-list --count`. It is cached and refreshed in the background every 4 s while the window is open, and on each
  Stop. One git process per agent at a time, 5 s timeout. Nothing blocks the event loop.
- **Merge.** Uncommitted files in the worktree are committed first ("<agent>: uncommitted work"). The merge is refused
  when the main checkout is dirty. It runs `merge --no-ff` or `--squash` with a commit named after the task. On a
  conflict it aborts and returns `conflict` with the files. The worktree and branch stay after a merge, so the agent
  can go on.
- **Discard and remove.** `agents.remove` calls `beforeRemove`: work that is not merged (and no `discard`) gives
  `unmerged`. Otherwise the worktree and branch go. A squash-merged branch is remembered per tip in memory, so it is not
  mistaken for unmerged work.

**Routing (`orchestrate/router.js`, pure functions).** `modelRank` (haiku 1, sonnet 2, opus 3; Default counts as
sonnet), `difficultyRow` (the space's row for ◆n, else `DEFAULT_DIFFICULTY` in `protocol.js`), `maxAgents` (default 3),
`pick` and `usagePause` (since 0.9 `choose.js` decides what waits for a limit).

`pick` returns an idle agent of the space that has no task, whose role fits, and whose model ranks at least the
row's model. It is sent the task prompt. Otherwise it returns a new Worker on the row's model, effort and worktree
setting. A new agent can start only while the space has fewer running or reviewing tasks than `maxAgents`, so a
stronger idle agent takes an easier task only when no new agent can start.

**Tasks (`orchestrate/tasks.js`).** Each space has a queue, oldest first. A task that waits for a free agent holds the ones
behind it; one that waits for a plan's limit does not. States: `queued → running → review → ready → merged`, or `failed` and `cancelled`.

- **Done rule.** running → review when the agent's turn ends (Stop hook) with a `DONE:` line in its last assistant
  message, and the agent is idle (background subagents finished). The line is kept until the user's next prompt, so
  subagent notices after it do not undo it. A turn without the line leaves the task running.
- running → failed when the agent exits, is stopped, or is removed.
- review → ready or failed, through the review gate.
- failed or ready → running on `tasks.retry`. The notes go to the same agent, resumed first if its process is gone.
  Without an agent the task goes back to the queue with the notes.
- ready → merged on `tasks.merge`, which calls `worktrees.merge`. An error (conflict, dirty) leaves it ready with `error` set.
- Any state but merged or cancelled → cancelled on `tasks.cancel`. A running agent is stopped first.

`AgentStatus.taskId` is set while the agent holds a task (running, review, ready, failed) and cleared when the task is
merged or cancelled.

**Persistence.** `<CC_HOME>/tasks.json` (version 1), written atomically. State changes are saved at once, edits are
debounced, and everything is flushed on shutdown. On start, running tasks whose agent is gone go back to queued, and
tasks in review run the gate again. Events: `task.changed`.

**Review gate (`orchestrate/review.js`).** On done: no worktree, or no changes, passes ("no changes"). Otherwise two
checks run in parallel:

1. Unless the row's reviewer is empty (◆1), `human` (◆5: the user reviews, `Task.review.human`) or `auto` with a test
   command (◆2), a fresh Reviewer agent starts in the task's worktree on the row's reviewer
   model, with `--permission-mode plan`. It gets the task, the diff stat and the patch (capped at 12 KB, because the
   prompt travels on Claude's command line). It must end with `VERDICT: PASS` or `VERDICT: FAIL` and notes. The verdict
   comes from its Stop hook. No verdict within 10 minutes, or an exit, is a fail. The reviewer is removed after it answers.
2. The space's `testCommand`, through the platform shell in the worktree. The process tree is killed at 10 minutes.
   The exit code and the last lines of output are kept.

Pass means: the verdict is PASS (or there is no reviewer), and the tests exit 0 (or there is no command). A task that
leaves review (cancelled, or its agent removed) or a core shutdown aborts the gate. The gate then does not call back.
Env for tests: `CC_REVIEW_TIMEOUT_MS`, `CC_REVIEW_TESTS_TIMEOUT_MS`.

**Space settings.** `Space.settings` holds `testCommand`, `maxAgents`, `difficulty` (five rows: model, effort,
worktree, reviewer) and `mcp`. The app changes them with `spaces.update { id, settings }`. `core.spacesUpdate()`
validates them and saves them.

## Main's subagents

`crew.js` builds the `cc-*` subagents from a space and the app settings. `Core.launch` passes them as `--agents '<json>'`,
before the prompt, on a fresh start and on resume, and only when the agent's role is `main`. A role change counts from the
next start. Models and efforts come from `difficultyRow`, the advisor's model from `advisor` in `ui-settings.json`
(`opus`, `sonnet` or `off`). Icons and labels are in `SUBAGENT_TYPES`.

- The JSON is one line of ASCII under 6,000 characters. When the command line gets too long for Windows
  (`spawnSpec().tooLong`: 8,191 characters through `cmd.exe`, else 32,766), Main starts without the subagents.
- "At most once per job" and "send a summary" for the advisor are instructions in its description, not hard limits. The
  reviewer has Bash for `git diff` and tests, so for it "read-only" is also an instruction.
- They run in the session's own folder, with no worktree, and do not pass through the task queue or the review gate.

## Agents that start agents (0.9)

`delegate.js` is an MCP server inside the core: `POST /mcp?agent=<id>`, streamable HTTP without sessions, the same token as
`/hook`. A `tools/call` is answered as an event stream with a comment every 15 s, because `create_agent` and `get_result` may
wait for minutes. Closing the connection ends the wait.

- **Who gets it:** Claude and Codex agents without `Agent.createdBy`. Claude: `--mcp-config=<CC_HOME>/helmio-mcp.json`, which
  reads the URL, agent and token from the environment, so no secret is on disk. Codex: `-c mcp_servers.helmio={...}`.
- **`Agent.createdBy`:** the creator's id; `''` when the creator was removed or the task queue made the agent; missing on the
  user's own agents. Only the core sets it: `agents.create` ignores it.
- **Approval** (only with `ask`, off by default) is the tool's own permission prompt. Claude gets `permissions.ask` for `create_agent` in its settings file (an
  ask rule wins over allow rules and over the permission mode), Codex gets `approval_mode="prompt"`. The other four tools are allowed.
- **`Space.settings.createdAgents`** `{ on, ask, max }`. `ask` and `on` are read at launch; `max` on every call.
- **Done** means: the Stop hook came and the agent is idle (no subagent running), or its process is gone. The answer is the
  Stop hook's `last_assistant_message`, and after a restart of the core the activity log's last `turn_end`.
- **Limit of this design:** every agent has the core's token in its environment (the hooks need it). An agent that may run any
  shell command without asking could call the core directly. The rules above are for the tools, not a sandbox.

`createdBy` and `createdAgents` are not in the typedefs of `packages/shared/protocol.js` yet.

## Claude or Codex (0.9)

`orchestrate/choose.js` (pure) gives each ◆ level two sides, Claude's and Codex's, and picks one:
score = use ÷ pass × 100 ÷ % of the plan left, the lower wins, a tie goes to Codex. `create_agent` with a `difficulty` and the task
queue both use it. `orchestrate/tool-state.js` says whether each tool can start: the marks in `ui-settings.json`, then
`tools.check`, kept for 5 minutes. Without a Codex mark nothing is checked and Claude gets everything.

- **Row fields** besides the contract's: `pick` (`auto`, `claude`, `codex`), `use`, `pass`, `codex { model, effort, use, pass }`.
  A saved table without `pick` is Always Claude, unless it equals `DEFAULT_DIFFICULTY`.
- **Limits:** 90% of the 5-hour or weekly limit leaves a tool out. With one usable tool only the 5-hour limit counts.
- **`Task.picked`** `{ tool, model, effort, why, usedPct }` and **`Agent.picked`** `{ difficulty, why }` are for the cards.
- **`results.jsonl`:** one line per checked attempt. `passed` is null when only the user reviewed it. `tokens` is the agent's
  total so far, and `usedPct` also moves with other agents on the same plan. Jobs from `create_agent` have no gate and are not in it.
- **Main is told** to hand out separate parts through the MCP server's `instructions`, only when Codex is marked and a level can go to it.

None of these fields are in the typedefs of `packages/shared/protocol.js` yet.

## Loadout and the Code index (0.5)

`loadout.js` turns `Space.settings.mcp` into `<CC_HOME>/spaces/<spaceId>/mcp.json`. An agent of that space starts with
`--mcp-config=<file>`. The one-word form is used because the flag is variadic and would swallow the prompt. The flag
goes before the prompt. Our `libraryId` marker is dropped from each entry. On Windows, `npx`, `npm`, `pnpm`, `yarn`
and `uvx` start through `cmd /c`, because Claude cannot run their `.cmd` shims directly. Nothing is written to
`~/.claude.json`.

The Library's **Code index** tab writes the pinned codegraph entry (`libraryId: codegraph`, `--no-telemetry`,
`CODEGRAPH_TELEMETRY=0`) into a space with `spaces.update`. Three seconds (`IDLE_DELAY_MS`) after the last agent of a
space ends, the codegraph processes whose command line names codegraph and the exact space folder are stopped. They
are not stopped while an outside Claude session works in that folder. See `docs/INDEXER.md`.

## Updates (0.5)

**Update notice (main process, `app/src/main/updates.js`).** Once a day, and on request, the main process reads the
latest GitHub release (`https://api.github.com/repos/SeanRegev/CC-Dashboard/releases/latest`, 10 s timeout). A newer
version than the app's (dotted numbers; a release beats its pre-release) becomes a notice in the ⋯ menu and in
Settings, with a button to the release page. Drafts and pre-releases are ignored. Nothing is downloaded or installed,
because that needs code signing. Failures are silent, except on a manual check.

The state is `<CC_HOME>/update-state.json`: `{ enabled, checkedAt, latest: { version, url, name } | null }`. IPC:
`cc:update:get`, `cc:update:check`, `cc:update:set`, `cc:update:open`, and the push `cc:update`. Env for tests:
`CC_UPDATE_URL` (plain http is allowed only then) and `CC_UPDATE_STARTUP_MS` (the delay before the first automatic check,
20 s by default).

**Core version banner (`renderer/components/update-banner.js`).** At connect, the app compares the core's version from
`hello` with its own. An older core gets a banner with **Restart now**: the app sends `core.shutdown`, then starts its
own core, and nothing resumes by itself. A newer core gets a warning only.

**Contract v5 (`packages/shared/protocol.js`, `PROTOCOL_VERSION` 5).** `Space.settings`, `spaces.update`. The core sets
`Agent.worktree` and `Agent.branch`, and `agents.create { worktree: true }` makes one. New on `AgentStatus`: `git` and
`taskId`. Methods: `worktree.diff`, `worktree.merge`, `worktree.discard`, `tasks.list`, `tasks.create`, `tasks.update`,
`tasks.cancel`, `tasks.retry`, `tasks.merge`. Event: `task.changed`. Types: `Task`, `DifficultyRow`. Constants:
`TASK_STATES`, `DEFAULT_DIFFICULTY`, `MODEL_RANK`. Errors: `conflict`, `dirty`, `unmerged`, `not_ready`.

## Subagents as agents (0.6)

Claude Code writes each subagent's conversation to its own file. M6 reads those files, so a subagent can be shown like
an agent: a card, a grid tile, a board card and a read-only view. A subagent still runs inside its session. The app
cannot type into one or stop just one.

**Where the transcript is.** `activity.js` uses `agent_transcript_path` from the hook payload when Claude sends it.
Otherwise it uses `<dir>/<sessionId>/subagents/agent-<agentId>.jsonl`, next to the session transcript
(`subagentFilePath()`). After a core restart, with no payload left, `guessFeedFile()` builds the same path from the
session's transcript. Outside sessions have the same layout, read by `external.js`.

**`SubagentFeed` (`core/src/subagent-transcript.js`).** One feed per subagent file.

- It tails the file from a byte offset, at most 1 MB per read (`READ_CHUNK`). A last line without its newline waits for
  the next read.
- `parseSubagentLine` turns each user and assistant line into `TranscriptLine`s. Thinking blocks and progress lines are
  dropped. Detail, text and results are capped.
- It keeps the last 2000 lines in memory (`MEM_LINES`). It also keeps `usage` (from `UsageReader`, as the session
  does) and `lastText`, the start of the latest reply (300 characters).
- `seq` is the line number in the file. An older page is read from the file again from byte 0, so the numbers agree
  after a restart. A page holds 300 lines by default and at most 1000.

**Feeding the app (`activity.js`, `external.js`).** Each subagent file is polled every 200 ms while the subagent runs
(`CC_SUBAGENT_POLL_MS` for tests). New lines go out as one `subagent.output` event per poll, in seq order. When `usage`
or `lastText` change, a `subagent.updated` event carries the subagent. After a subagent stops running, its feed polls until
two polls bring no new lines, then it stops following the file and drops its memory.

**Methods, fields and events.**

- `subagents.transcript { agentId, subagentId, before?, limit? } → { lines, more }`. The server routes an `ext:` id to
  `external.subagentTranscript`, and any other id to `activity.subagentTranscript`. An unknown subagent is `not_found`.
  `before` is a line number: the page holds the lines below it.
- `Subagent.usage` (`{ total, context, model }`) and `Subagent.lastText`, from the subagent's own transcript.
- `subagent.output { agentId, subagentId, lines }`, batched.

**The app.** A subagent opens in a tab or pane with the id `sub:<agentId>/<subagentId>` (`subTabId()` in
`renderer/components/subagent-view-logic.js`). `ctx.openSubagent(agentId, subagentId)` opens one. `subagent-view.js`
renders the read-only conversation and takes new lines from `ctx.onSubagentOutput`. The cards, tiles and board cards in
`subagent-cards.js` open it through the same call. Ctrl+W closes it like any tab.

**Contract v6 (`packages/shared/protocol.js`, `PROTOCOL_VERSION` 6).** Adds `Subagent.usage`, `Subagent.lastText`, the
`TranscriptLine` type, the `subagents.transcript` method and the `subagent.output` event. Nothing is removed.

**CodeBurn suggestions (`packages/core/src/codeburn.js`, `renderer/components/codeburn.js`; contract v7, `PROTOCOL_VERSION` 7).**
Adds `codeburn.suggestions` and `codeburn.dismiss` and the `CodeBurnSuggestion` type; nothing is removed. The version moves
to 7 so the app can tell a core that has the methods from one that does not: the app skips the call when `hello.protocol`
is below 7, and treats any error as "nothing to show", so an older core just shows no pop-up. The core finds the command like
`dashboards.js` (`CC_CODEBURN`, else `codeburn` on PATH) but never falls back to `npx` (that would download a package).
It runs `codeburn optimize --json -p 30days` in the background (async spawn, 60 s timeout, 8 MB output limit, one run at a
time, never at core start) at most once every 24 hours, also after a failure; in between it answers from
`<CC_HOME>/codeburn.json` = `{ version, lastRun, suggestions, snoozed, dismissed }`. Not installed, an error, a timeout or
bad JSON give an empty list. Findings are validated (ids, short texts, any `fix` shape), sorted by severity then savings, and
dismissed ids are left out: "Not now" (`forever` false) lasts until the next daily run, "Don't show again" for good. The
setting `showCodeburnSuggestions` (ui-settings.json, default on) is checked by the app (it does not ask) and by the core
(it does not run codeburn). In the app, `ready` starts one background `codeburn.suggestions` call (90 s timeout, the core may
run codeburn first); the card appears once no dialog is open, as a non-modal card that never takes focus. "Let Claude do it"
goes through `ctx.createAgent` (the same `agents.create` path as the New agent dialog): Sonnet, `mode: default`, a prompt
that marks the suggestion as data to evaluate. The mock core returns nothing unless a test seeds it, and the test helpers set
`CC_CODEBURN` to a command that does not exist, so no test runs the real codeburn.

## Milestones

1. **It runs:** core + window + sidebar + one real Claude you type into; Windows installer from CI.
2. **The look:** spaces, tabs, split panes, needs-you, allow/deny, notifications, themes, Board layout.
3. **The brains:** tasks and ◆1–◆5 routing, worktrees, verification gate (fresh reviewer + tests), loadout, usage.
4. **Real numbers:** exact context % from the status line, the account usage meter and Usage view, subagent cards,
   0.3 follow-ups, and an indexer trial (`docs/INDEXER.md`, adopt as opt-in, do not build yet).
5. **Tasks and review (0.5):** tasks with ◆1–◆5 routing, worktrees per agent with merge and discard, the review gate (a
   fresh reviewer and the space's tests), space settings, Loadout (the codegraph Code index as an opt-in), the View ▾
   menu with coloured usage gauges, and the update notice (`docs/M5.md`).
6. **Subagents as agents (0.6):** subagent transcripts read from their own files, full cards in the sidebar, grid tiles
   and board cards, a read-only live view in tabs and panes, and Ctrl+K listing them (`docs/M6.md`, contract v6).
