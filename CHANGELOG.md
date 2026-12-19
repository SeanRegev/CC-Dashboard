# Changelog

## 0.9.0

Includes everything listed under 0.8.0, which had no download of its own.

- **Agents that start agents.** Claude can start a Codex agent, give it a task and get its answer, and Codex can do the same
  with Claude. **Ask me before each one** in Space settings makes them ask first. At most 3 run at once in a space, they never get more permissions than the agent
  that started them, they can't start more, and one that edits files gets its own worktree. Space settings has the switches.
- **Claude or Codex, picked for you.** With both marked in Tools, the difficulty table has a model from each for ◆1 to ◆4. A
  task, or a job your agent hands out, goes to the tool that costs your plans less right now, and the card says why. You can
  lock a level to one tool and change the estimates. A full Claude plan no longer stops the tasks Codex can do.
- **Fix:** Allow and Deny work again for MCP tools in Claude Code 2.1.35x, and now also in Codex.
- **Fix:** the red **End it and take over** button stays readable when you point at it.
- **Fix:** a subagent's report no longer shows up as something you typed (Claude Code 2.1.35x).
- **Fix:** Helmio pinned to the Windows taskbar opens under its own icon, not as a second one. Unpin the old CC-Dashboard icon
  and pin Helmio once.
- The project on GitHub is now **SeanRegev/Helmio**. Old links still work.

## 0.8.0

- **A new name and look.** CC-Dashboard is now **Helmio**, with a new logo and matching colours in the dark and light
  themes. Your spaces, agents and settings stay where they are (`~/.cc-dashboard`).
- **Codex agents.** The New agent dialog has a **Tool** choice: Claude Code, Codex or Other. A Codex agent shows live
  status, its activity log, its context and Allow / Always / Deny, and a stopped one resumes its conversation.
- **Trust the hooks once.** Codex asks you to trust Helmio's hooks at the first start. Helmio never skips that question
  and never edits your Codex settings. Until you trust them, Codex works, but its status does not show.
- **Any other terminal program.** Choose **Other** and type a command. Helmio shows when it prints and when it is quiet.
- **A calmer, sharper interface.** Line icons instead of emojis, quieter agent and subagent cards, thinner lines, and colour
  only where something needs you. **Allow** is the one button that stands out.
- **Pages in the sidebar.** Agents, Inbox, Tasks, Library, Tools and Dashboards are a row of icons with their names. Three buttons in the top
  bar switch between one terminal, the grid and the board. Both replace the View ▾ menu; every shortcut stays the same.
- **One request, one place, one number.** When the pane, the grid, the board or the Inbox already shows Allow and Deny, the
  sidebar no longer repeats them. The top bar, the Inbox, the board and the taskbar count the same: each request once.
- **Answer questions in the Inbox.** **Answer** (`R`) opens the agent's live terminal under the list, and it closes when the
  agent goes on.
- **A shorter New agent window.** Prompt, tool and model. The space, name, role, permissions and worktree are under
  **More options**, with a line that says what they are set to.
- **Custom roles pick an icon** instead of typing an emoji. Custom roles you already have get a star.
- **Fix:** a full sidebar no longer squashes the search box.
- **A tool icon on every agent.** The Claude logo, the OpenAI logo for Codex and a terminal for
  other programs, wherever an agent is shown.
- **Your tools.** The welcome screen asks which tools you have, finds the installed ones and shows how to install or sign
  in to the others. The new **Tools** view (`Ctrl+Shift+O`) keeps that list and lets you add your own tools by name and
  command. New agent and the usage in the top bar follow it.
- **A failed start says why.** If Codex or another tool is not installed, the agent shows the reason and what to do.
- **Both plans in the top bar.** With Codex alone you get the same bars as with Claude alone, and New agent warns about
  the limit of the tool you pick. Once a Codex agent has reported limits, the bar shows the 5-hour and weekly use of your
  Claude plan and your ChatGPT plan.
- **Only Claude for now:** tasks and their difficulty table, ready-made subagents, the Advisor, the Loadout and `/rc`.
- **Protocol v8.** `provider` and `command` on agents, `codexLimits` in usage, `tools.check`.

## 0.7.0

- **Your Claude subscription.** Agents use your claude.ai login instead of `ANTHROPIC_API_KEY`, which `/rc` (Remote
  Control) needs. Settings has a switch to go back to the key. Without a claude.ai login nothing changes.
- **Ready-made subagents.** Every Main session starts with workers for ◆1 to ◆5 on the models of the space's difficulty
  table, plus Research, Docs, Tests, Reviewer, Design and Debug, each with its own icon. Claude picks one for each job.
- **Advisor.** Main can ask a stronger model for a second opinion on a hard decision. It sends a short summary, not the
  whole chat. Opus by default; Settings can change it to Sonnet or turn it off.
- **CodeBurn suggestions.** Once a day, when the app opens, a small card shows CodeBurn's tips to spend fewer tokens.
  **Let Claude do it** starts an agent that asks before each change. Needs CodeBurn installed; Settings can turn it off.
- **Subagents look like agents.** The same cards, badges and bars in the sidebar, the grid and the board.
- **Shift+Enter** starts a new line in an agent's prompt.
- **New agent** closes as soon as you press Start. If the start fails, it comes back with what you typed.
- **Cheaper difficulty table.** ◆1 and ◆2 use Haiku, ◆3 Sonnet, ◆4 and ◆5 Opus, and you review ◆5 yourself.
- **Fix:** removing a running agent that has its own worktree could crash the core on Windows, and every agent with it.
- **Fix:** when two subagents asked for permission at once, the app could show one command while **Allow** approved the
  other. The buttons now show the command that is on screen, and the questions come up one after the other.
- **Fix:** an agent with a long permission prompt in a small tile was marked Done while it still waited for you.
- **Fix:** the terminal you type in keeps the keyboard when the connection to the core drops and comes back.
- **Fix:** in split view, the Allow, Always and Deny buttons no longer cover Stop and the close button.
- **Protocol v7.** `codeburn.suggestions` and `codeburn.dismiss`.

## 0.6.0

- **Subagents look like agents.** Each subagent is a full card in the sidebar, under its session: its title, its type,
  its model, its tokens, a context bar and its latest reply. A running one also shows what it is doing now.
- **Grid tiles and the board.** A running, failed or stopped subagent gets a full-size tile in the project grid, right
  after its parent, with its latest conversation lines. On the board it sits in its state's column, marked with its
  parent.
- **Open a subagent like an agent.** Click it (or press Enter or Space) to open it in a tab or a pane. The view is
  read-only and live: the prompt, each tool call and its result, the replies and the final answer. **Load older** shows
  earlier lines, **Jump to latest** goes back to the bottom, and **Open <parent>** goes to the session that runs it.
- **No typing into a subagent.** Claude Code runs subagents inside their session, so there is no input and no stop for
  one subagent alone. The bar at the bottom says that its parent runs it.
- **Quick switcher.** Ctrl+K lists subagents as well as agents.
- **Finished subagents fold away.** Done ones leave the grid and the board and fold into "✓ N done" under their
  session. **Show finished** brings them back for that session. Failed and stopped ones stay until they are dismissed
  or their session ends.
- **Outside sessions.** Subagents of sessions started outside the app get the same cards, tiles and read-only view.
- **Their own numbers.** Tokens, context and model come from each subagent's own transcript.
- **Protocol v6.** `Subagent.usage` and `Subagent.lastText`, the `subagents.transcript` method and the
  `subagent.output` event.
- **Fix:** finished tiles and the working state keep 4.5:1 contrast in the light theme.
- **Fix:** a subagent with a long transcript opens on its newest lines first.

## 0.5.0

- **Tasks** (Ctrl+Shift+K). Write down work as a task: a title, details, and a difficulty from ◆1 (trivial) to ◆5
  (hardest). The difficulty picks the agent and its model. An idle agent strong enough for it takes the task, or a
  new Worker starts on the model that the space's difficulty table gives. The columns are Queued, Running, Review,
  Ready and Done.
- **Queue and limits.** Tasks run oldest first, per space. A space runs at most three task agents at once (set per
  space). No new task starts while the 5-hour limit is at 90% or more; those tasks wait with "waiting for the usage
  limit".
- **Done line.** A task is done when its agent replies with a line that starts with `DONE:` and a one-line summary.
- **Worktrees per agent.** Task agents, and any agent with **Own git worktree** ticked, work in their own git worktree
  on their own branch `cc/<agent>`. Parallel agents no longer edit the same files. Cards, tiles and the sidebar show
  the branch and how many files differ from it. The worktrees live in `<project>/.cc-dashboard/worktrees/`, and git
  ignores that folder.
- **Merge or discard.** Merge puts an agent's work into the space's branch, as a merge commit or squashed into one
  commit named after the task. It refuses while the main checkout has uncommitted changes. On a conflict it stops and
  lists the files. Discard throws the work away. Removing an agent with work that is not merged asks first.
- **Review gate.** When a task's agent is done, a fresh Reviewer agent reads the task and the diff in read-only plan
  mode. It ends with `VERDICT: PASS` or `VERDICT: FAIL` and notes. The reviewer model depends on the difficulty; ◆1
  gets no reviewer. The space's test command runs in the worktree at the same time. The review panel shows the
  verdict, the notes, the test result and the diff. **Retry** sends the notes back to the same agent. **You always
  merge**: nothing merges by itself.
- **Space settings.** Open them from the Tasks view. A space has a test command (for example `npm test`; with none, the
  gate is review only and says so), a maximum number of agents, the difficulty table, and its Loadout.
- **Loadout and the Code index.** Library → **Code index** turns codegraph on or off for each space. It is off by
  default. The server is passed to Claude with `--mcp-config`, so `~/.claude.json` is never edited. When the last agent
  of a space ends, the indexer process that codegraph left behind is stopped.
- **View ▾ menu and a cleaner top bar.** One View ▾ button replaces the row of view buttons. It shows the current view
  and lists every view with its shortcut. The view shortcuts still work. The top bar keeps the agent tabs clear of the
  buttons at 1024 px.
- **Coloured usage gauges.** The top bar shows two gauges, for the 5-hour and the weekly limit. Each one is green
  under 33%, yellow from 33% to 66%, orange from 66% to 90%, and red at 90% and up.
- **Usage in Dashboards.** The Usage tables are the first section of Dashboards. Ctrl+Shift+U still opens them, at
  the Usage section.
- **Version check.** If the background service is older than the app (an update was installed while it was running),
  a banner says so. **Restart now** stops the service and its agents, which can be resumed afterwards.
- **Update notice.** Once a day the app checks GitHub for a newer release. A notice appears in the ⋯ menu and in
  Settings, with a button to the release page. The daily check can be turned off in Settings → Updates. Nothing is
  downloaded or installed by the app.
- **Protocol v5.** Tasks, worktrees, space settings and the git status of each agent are part of the core and app
  contract.
- **Fix:** plugin dashboards work when their path has a space in it, such as `C:\Program Files`.
- **Fix:** contrast of text, badges and buttons in both themes.
- **Fix:** agent ids that are Windows device names (such as `nul` or `con`) no longer break on Windows.
- **Fix:** long task prompts are capped, so they fit on Claude's command line.

## 0.4.0

- **Exact context %.** The context number now comes from Claude's own status line, not from a guess. A session with a
  1M window used to show about five times too high (10% showed as 49%), because the app assumed a 200k window.
- **Context text.** The gauge reads "98k / 1M (10%)": the context used, the window, and the percentage. A transcript
  estimate is marked with "~". The old "75k tokens" item is gone.
- **Usage meter** in the top bar: "5h 62% · resets 16:20 / week 31%". It is amber at 75% and red at 90%. The tooltip
  says when it was read and which agent reported it. If the reset time has passed, it says so instead of showing an
  old number.
- **Usage view** (Ctrl+Shift+U): cost and tokens per agent, per space and per day. It is labelled "API-equivalent
  estimate": on a subscription it is not a bill. Removed agents keep their saved name.
- **New agent warning.** The New agent dialog warns when the 5-hour limit is at 90% or more.
- **Subagent cards.** Each subagent shows its title, its type, its state, its current tool and its model. They appear
  as indented cards under the session in the sidebar (collapsible, finished ones fold into "✓ N done"), as a row
  under each grid tile (replacing the strip of chips), and as a bar in the Terminals view. A click opens the activity
  drawer for that subagent.
- **Your own status line keeps working.** The app registers its own status line for each agent. It runs the status
  line you already have (from your settings files), so you still see it inside agents. Without one, the app shows a
  short default line.
- **Allow and Deny when the prompt header has scrolled away.** In a short grid tile the app now reads the permission
  request from Claude's hook and still offers Allow and Deny. The check that the prompt has not changed still applies.
- **Stricter Take over check.** A `node` or `bun` process counts as Claude only when it runs Claude's own script. A
  program that only has "claude" in its command line does not.
- **Lighter tailing of outside sessions.** Finished subagents are not read again while their files stay the same.
- **Indexer trial.** Measured on a sample repo with Haiku: a code index (codegraph) made code questions about twice as
  fast, with the same answers, but cost the same. Adopt it later as an opt-in item; do not build our own now. See
  [docs/INDEXER.md](docs/INDEXER.md).

## 0.3.0

- **Subagents.** Each helper agent a session starts (Claude's Agent or Task tool) shows under its session with a
  title, its type, its state and what it is doing. Grid tiles show a strip of the running ones, and the approval
  card says which subagent asked. Needs Claude Code 2.0.43 or newer.
- **Activity log and drawer** (Ctrl+Shift+Y, or Activity in an agent's menu). Every prompt, tool call, permission
  prompt, error and subagent is logged from Claude Code's hook events. Nothing is sent to a model, so the log uses
  no tokens. Logs are kept across restarts and trimmed past 2 MB. Click a subagent to filter the feed.
- **Sessions started outside the app.** Claude Code sessions from a terminal or editor appear as view-only tiles
  under their project, and under Other folders when they are outside every project (Add as space). They have no
  typing and no Allow or Deny.
- **Take over.** Moves an outside session into the app: ends its process, then reopens the same conversation with
  `claude --resume` in the same folder. A busy session needs the confirmation "End it and take over". Take over
  refuses when it cannot confirm the process is that Claude session, or when the conversation is open in more than
  one place. The activity log carries over.

## 0.2.0

- **Session roles.** Every agent wears a role tab: 👑 Main, 🔧 Worker, 🔍 Reviewer, 🔭 Research, 🧪 Tests,
  📝 Docs, 🐛 Debug, 🎨 Design, or your own label and emoji. One Main per project: the first agent is Main,
  and Make Main moves the crown. Change a role or rename an agent with F2 or from the right-click menu.
- **Project grid.** Click a project to see all its agents as live terminals, two per row. Main comes first,
  then the agents that need you. Double-click a tile to expand it; "← Back to grid" returns. Only tiles on or
  next to the screen keep a live terminal.
- **Allow, Always and Deny from the sidebar, grid, board and Inbox.** Answer a permission prompt without opening
  the terminal. Always appears only when Claude offers "don't ask again". The app checks that the prompt on
  screen is still the one you saw before it answers; if it cannot read the prompt, it offers Open instead.
- **Inbox** (Ctrl+Shift+A): every prompt that needs you. J/K move, A allow, S always, D deny, Enter open.
- **Board** (Ctrl+Shift+B): agents in four columns, Needs you, Working, Done and Stopped.
- **Library** (Ctrl+Shift+L): your plugins and skills. Turn plugins and skills on or off, install from
  marketplaces, update (a badge shows when a newer version exists), configure and uninstall. Skills can be read,
  edited, created, deleted (to the Recycle Bin) and tried. Plugins that your organization manages or that are
  built in can be turned on and off but not updated or removed. After a change, Restart the agents that use the
  old plugins.
- **Dashboards** (Ctrl+Shift+D): CodeBurn built in (terminal or web), dashboards from your plugins found
  automatically, and your own (a command or a URL). A plugin's command runs only after you approve it. Web
  dashboards open in a locked-down window. See [docs/PLUGIN-DASHBOARDS.md](docs/PLUGIN-DASHBOARDS.md).
- **Settings** (Ctrl+,): Dark, Light or System theme; terminal font and size; notifications for all events,
  only when an agent needs you, or off; sound.
- **Quit and stop all agents** in Settings and in the ⋯ menu.
- **Keyboard:** Ctrl+Shift+T / G / B / A / L / D switch views. Plain Ctrl+B, Ctrl+L and Ctrl+I stay with the terminal.
- **Fix:** agents started from inside a Claude Code session keep their transcripts.
- **Fix:** a status change is saved before it is announced, so a restart does not lose it.

## 0.1.0

- First release: spaces, agents with live terminals, "needs you" status, split view, quick switcher,
  notifications, and the Windows installer.
