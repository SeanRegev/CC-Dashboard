<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/helmio-logo-dark.svg">
  <img src="docs/images/helmio-logo.svg" width="340" alt="Helmio">
</picture>

# Helmio

**All your coding agents in one desktop window.**

Run several Claude Code and Codex agents across your projects, see at a glance which one needs you,
and jump straight to it. Every agent is the real `claude` or `codex` in a real terminal.

[**Download for Windows**](https://github.com/SeanRegev/Helmio/releases/latest) ·
[Install](#install) · [Using it](#using-it) · [How it works](#how-it-works) · [Development](#development) · [Releases](#releasing)

</div>

![Helmio with three Claude Code agents in the weather-cli project: fix-tests is asking for permission to run npm test, its terminal is open on the right](docs/images/main-window.png)

<sub>The pictures are screenshots of the real app. Those with the `weather-cli` and `landing-page` projects show real Claude Code
sessions (Haiku) ([`scripts/readme-screenshots.js`](scripts/readme-screenshots.js)). Those with a `cc-dashboard` project show made-up
demo data ([`scripts/readme-screenshots-m4.js`](scripts/readme-screenshots-m4.js)). The Codex picture shows the real Codex program
with scripted answers.</sub>

---

## What you get

- **One window for every session.** Projects ("spaces") on the left, their agents under them, each agent's live terminal on the right.
- **"Needs you" first.** When Claude asks for permission or a question, the agent turns amber, moves to the top, and shows what it wants (*"Wants to use Bash: npm test"*). The top bar counts how many agents are waiting, and Windows shows a notification.
- **Agents keep running when you close the window.** A small background service (the *core*) owns the sessions. Reopen the app and you're back where you were, scrollback included.
- **Split view, tabs and a quick switcher** to move between agents without the mouse.
- **Roles and a project grid (0.2).** Each agent has a role with its own icon, like Main or Worker. Open a project as a grid of live terminals.
- **Answer prompts where you see them (0.2).** Allow, Always or Deny from the sidebar, grid, board or Inbox, without opening the terminal.
- **Board, Library and Dashboards (0.2).** A board of your agents by state, your plugins and skills in one place, and the dashboards your tools ship.
- **Subagents and an activity log (0.3).** See each helper agent a session starts, with its title and what it is doing. A full log of what each session does, built without spending tokens.
- **Subagents look like agents (0.6).** Each helper agent is a card, a grid tile and a board card of its own. Open one to watch its conversation live, read-only.
- **Sessions started outside the app (0.3).** Claude Code sessions from your terminal or editor show up as view-only tiles. **Take over** moves one into the app and keeps its conversation.
- **Usage meter and Usage tables (0.4).** Your 5-hour and weekly limits in the top bar, in colours that get warmer as you near them, and cost and tokens per agent, space and day.
- **Exact context use (0.4).** Each agent shows its context as `98k / 1M (10%)`, with the window size Claude really uses, and which model it runs.
- **Tasks, worktrees and a review gate (0.5).** Write down work as tasks with a difficulty from ◆1 to ◆5. Each task gets an agent in its own git worktree, a fresh reviewer checks the change, and you press Merge.
- **Agents that start agents (0.9).** Claude splits a big job and hands the parts to Claude or Codex agents; Codex can do the same. See [Agents that start agents](#agents-that-start-agents).
- **Claude or Codex, picked for you (0.9).** Each difficulty has a model from both, and Helmio takes the one that costs your plans less right now. See [Claude or Codex](#claude-or-codex).
- **Codex agents, and any other terminal program (0.8).** Start Claude Code and Codex agents side by side. An icon shows which tool runs each one. See [Codex and other tools](#codex-and-other-tools).
- **Ready-made subagents (0.7).** Main starts with a team: workers for each difficulty, Research, Docs, Tests, Reviewer, Design and Debug, each with its icon and a fitting model. Claude picks who does what. See [Main's subagents](#mains-subagents).
- **An Advisor for hard decisions (0.7).** Main can ask Opus for a second opinion with a short summary, not the whole chat.
- **Your Claude subscription and `/rc` (0.7).** Agents use your claude.ai login, so you can [follow them from your phone](#follow-an-agent-from-your-phone).
- **Tips to spend less (0.7).** Once a day a small card shows [CodeBurn's suggestions](#codeburn-suggestions). Claude can carry one out, and asks before each change.
- **A calm interface (0.8).** Thin line icons, quiet cards, and colour only where something needs you. Dark and light themes.
- **Nothing re-implemented.** It's Claude Code as you know it, with your settings, skills and `CLAUDE.md`. Helmio only adds its own hooks (to learn each agent's status) when it starts `claude`; your settings files are never edited.

| Two agents side by side (`Ctrl+\`) | Jump to any agent in any project (`Ctrl+K`) |
|---|---|
| ![Split view: fix-tests waiting for approval on the left, explain finished with its answer on the right](docs/images/split-view.png) | ![Quick switcher listing four agents across two projects, the two that need you first](docs/images/quick-switcher.png) |
| **Start an agent** (`Ctrl+T`): pick the project, name, first prompt, model and permission mode | **Finished agents** keep their answer and context; type to continue the conversation |
| ![New agent dialog with space, name, first prompt, model and permission mode](docs/images/new-agent.png) | ![The headline agent in the landing-page project, done, showing three suggested headlines](docs/images/finished-agent.png) |

## Install

**Windows 10 or 11 (64-bit).** macOS and Linux builds come later; you can already run it from source there ([Development](#development)).

1. **Install Claude Code on Windows itself** and sign in. In PowerShell, `claude --version` must print a version.
   A Claude Code that only lives inside WSL is not visible to Windows apps. See the
   [Claude Code docs](https://docs.anthropic.com/en/docs/claude-code) for the Windows install.
2. **Download** `Helmio-Setup-<version>.exe` from the [latest release](https://github.com/SeanRegev/Helmio/releases/latest).
   (Prefer no install? Take `Helmio-Portable-<version>.exe` and run it from anywhere.)
3. **Run it.** The app is not code-signed yet, so Windows SmartScreen says *"Windows protected your PC"*.
   Click **More info**, then **Run anyway**. The installer lets you pick the folder and adds Start-menu and desktop shortcuts.

Each release lists SHA-256 checksums in `SHA256SUMS.txt` if you want to verify the download
(`Get-FileHash .\Helmio-Setup-<version>.exe` in PowerShell).

## Using it

### First steps

1. **Add a space.** Click **Add space** and pick a project folder. A space is one folder; add as many as you like.
2. **Start an agent.** Click **New agent** or press `Ctrl+T`. Give it a name and a first prompt, then choose:
   - **Tool:** Claude Code, Codex or another program, see [Codex and other tools](#codex-and-other-tools).
   - **Model:** Default (whatever your Claude Code uses), Haiku, Sonnet or Opus.
   - **Permissions:** *Ask* (approve each tool, Claude Code's default), *Accept edits* (file edits go through) or *Plan* (read-only planning).
   - **Own git worktree** (in a git project): the agent works on its own branch, see [Worktrees](#worktrees).
3. **Work with it.** The terminal on the right *is* Claude Code: type, answer its questions, approve tools with `1` / `2` / `Esc`, exactly as in a normal terminal.
4. **Run more.** Start agents in other spaces; the sidebar shows each one's state, and the ones that need you rise to the top.

The first time Claude Code opens a folder it asks whether you trust it. The agent shows **needs you** until you answer that in its terminal.

In an agent's prompt, `Enter` sends and `Shift+Enter` starts a new line. The New agent dialog closes as soon as you press
**Start agent**. If the start fails, it comes back with what you typed.

### Codex and other tools

The first screen asks which tools you have: Claude Code, Codex or other terminal programs. Helmio looks for them on your
computer and marks what it finds. For a marked tool that is missing or not signed in, it shows the command to run; it never
installs anything itself. Later, the same list is in the **Tools** view (`Ctrl+Shift+O`, or **Tools** at the bottom of the
sidebar). There you can also add your own tool: a name and the command that starts it.

![The welcome screen: Claude Code is ready, Codex is marked but not installed, with its install command and the buttons Copy and Check again](docs/images/welcome.png)

![The Tools view: Claude Code, Codex and a tool the user added, each with its status, and a form to add another one](docs/images/tools.png)

The New agent dialog offers the tools you marked, and the top bar shows the usage of those plans. Pick the **Tool** there
if you have more than one. Every agent then wears its tool's icon: the Claude logo, the OpenAI
(ChatGPT) logo for Codex, or a terminal for another program. Point at it to see the model or the command.

![A Codex agent asks to run npm test: its card in the sidebar and its header have Allow, Always and Deny, and the OpenAI logo marks it next to a Claude agent with the Claude logo](docs/images/codex.png)

The Claude and OpenAI logos are trademarks of their owners. Helmio is not made or endorsed by them.

**Codex.** Optional: without it, Helmio works as usual with Claude. Install it with `npm install -g @openai/codex`, then run `codex` once in a terminal and sign in. At the first
start in Helmio, Codex asks if you trust the folder, then says that hooks need review: these are the small commands that report its status to Helmio. Choose
**Trust all and continue**, or **Review hooks** to read them first. After an update of Helmio it may ask again. If you
don't trust them, Codex works as usual, but Helmio can't show its status.

| Permissions | What a Codex agent may do |
|---|---|
| **Ask** | Read files. It asks before anything that changes something. |
| **Accept edits** | Change files and run commands inside the project folder without asking. |
| **Plan** | Read only. |

**Other.** Type the command of any terminal program, for example `gemini` or `aider --model sonnet`. Helmio can't see
inside it: the agent is *Working* while the program prints and *Done* when it is quiet. It has no Allow buttons and no usage.

The ready-made subagents, the Advisor, the reviewers, the Loadout and `/rc` work with Claude Code only for now.

### Follow an agent from your phone

Type `/rc` (or `/remote-control`) in an agent's terminal. Claude Code shows a link: open it on your phone or at claude.ai to
read along, write to the agent and approve its tools.

This is Claude Code's own Remote Control, and it needs a claude.ai login. Helmio uses that login by default, also
when `ANTHROPIC_API_KEY` is set on your computer. If `/rc` is missing, run `claude` in a normal terminal, sign in with
`/login`, and start a new agent. The switch is **Use my Claude subscription** in [Settings](#settings).

### Getting around

The row of icons at the top of the sidebar holds the pages: **Agents**, **Inbox**, **Tasks**, **Library**, **Tools** and
**Dashboards**. Point at one to see its shortcut. The amber number on the Inbox is how many agents need
you; the top bar and the board count the same.

The three small buttons in the top bar choose how you see your agents: one terminal, a **Grid** or a **Board**. Agents
returns to the one you used last.

### What the colours mean

| | State | Meaning |
|---|---|---|
| 🟠 | **Needs you** | Claude is asking for permission or a question, or is stuck on a screen (like the folder trust prompt). |
| 🟢 | **Working** | Claude is on a turn: thinking, running tools. |
| 🔵 | **Starting** | `claude` is launching. |
| 🟣 | **Done** | The turn finished; the agent waits for your next message. |
| ⚪ | **Stopped / Exited** | The process isn't running. Stopped agents can be resumed and keep their conversation (`claude --resume`). |

### Session roles

Every agent has a role, shown as an icon and a word: **Main**, **Worker**, **Reviewer**, **Research**, **Tests**, **Docs**,
**Debug**, **Design**, or a label of your own with an icon you pick.

- One Main per project. The first agent in a project is Main.
- **Make Main** moves the role to another agent in the same project.
- Change the role or rename an agent with `F2` on the focused agent, or from its right-click menu.

![The rename and role dialog for fix-tests, with the role choices: Main, Worker, Reviewer, Research, Tests, Docs, Debug, Design and Custom](docs/images/roles.png)

### Project grid

Click a project in the sidebar, then **Grid**, and all its agents appear as live terminals: two per row, four on
screen, the rest by scrolling. Main comes first, then the agents that need you.

- Double-click a tile to expand it. **← Back to grid** returns.
- Only tiles on or next to the screen keep a live terminal, so it stays fast with many agents. The others show the last lines of output.

![The weather-cli project as a grid: explain (Main) finished, fix-tests and units-flag asking to run a command, each in its own tile](docs/images/grid.png)

### Allow, Always, Deny and the Inbox

When Claude or Codex asks permission, you can answer from a grid tile, a board card, the Inbox or the agent's own pane.
If none of them is on screen, the buttons are on its sidebar card.

- **Allow** says yes once. **Deny** says no.
- **Always** appears only when Claude offers "don't ask again", and it says yes for that kind of command from now on.
- Before the app presses a button it checks that the prompt on screen is still the one you saw. If the prompt
  has changed, nothing is answered and you see the new prompt. If the app cannot read a prompt, it offers **Open**
  instead of guessing.
- When several subagents ask at once, you get their prompts one after the other, in the order Claude shows them. The card
  says which subagent is asking and shows the command that is on screen.

The **Inbox** (`Ctrl+Shift+A`) lists every prompt that needs you. Keys: `J` / `K` move, `A` allow, `S` always,
`D` deny, `R` answer here, `Enter` open the agent.

Some agents ask a question instead of a permission. Press **Answer** and the agent's live terminal opens under the list, so you
see the real question and answer it there. It closes when the agent goes on.

![The Inbox: two agents asking for permission to run npm test and to run a command, each with Allow, Always and Deny](docs/images/inbox.png)

### Board

`Ctrl+Shift+B` shows every agent as a card in one of four columns: **Needs you**, **Working**, **Done** and **Stopped**.
Filter it to the current project or show all projects.

![The board with four columns: Needs you, Working, Done and Stopped, with agent cards in each](docs/images/board.png)

### Tasks and the review gate

`Ctrl+Shift+K` opens **Tasks**. Write a task with a title, the details, and a difficulty from ◆1 to ◆5. The
difficulty decides who does the work:

- **◆1** is trivial (a typo, a rename). **◆5** is the hardest (architecture, a tricky bug).
- The space's difficulty table (see [Space settings](#space-settings-and-the-difficulty-table)) gives the model and
  effort, and with Codex marked in **Tools** also [who does it](#claude-or-codex). An idle agent in the space that is strong enough takes the task. Otherwise the app starts a new Worker.
- Tasks queue per space, oldest first. A space runs at most three task agents at once (you can change that per space).
  A task waits while the plan it needs is at 90% of its 5-hour limit, and says so. Tasks for the other tool go on.
- A task is **done** when its agent replies with a line that starts with `DONE:` and a one-line summary.

The columns are **Queued**, **Running**, **Review**, **Ready** and **Done**. Failed tasks sit in Review.

![The Tasks view of the cc-dashboard project: columns Queued, Running, Review, Ready and Done; each task card shows its difficulty, title, agent, branch and state](docs/images/tasks.png)

When a task is done, the **review gate** runs before anything changes your branch:

1. A fresh **Reviewer** agent reads the task and the diff in read-only plan mode. It ends with `VERDICT: PASS` or
   `VERDICT: FAIL` and its notes. ◆1 has no reviewer: only the tests run. ◆5 has
   no AI reviewer either: when its tests pass (or there are none) it says **needs your review**, and you read the changes.
2. The space's **test command** (for example `npm test`) runs in the agent's worktree. With no test command, the gate
   is review only, and the panel says so.

The task is **ready** when both pass. The review panel shows the verdict, the notes, the test result and the diff
summary, with a simple per-file diff.

- **Retry** sends the notes back to the same agent, and the gate runs again.
- **Merge** puts the work into your branch (a merge commit or a squash). **You always press Merge.** Nothing merges by itself.
- **Discard** throws the work away.

![The review panel of a ready task: Review pass with the reviewer's notes, Tests passed, two files changed with a coloured diff, and the Discard, Retry and Merge buttons](docs/images/review.png)

### Worktrees

An agent with its own **worktree** works in its own copy of the project, on its own branch `cc/<agent>`, made from the
space's current branch. Parallel agents never edit the same files. Task agents always get one (◆2 and up, by default).
For any other agent in a git project, tick **Own git worktree** in the New agent dialog (under **More options**). In a folder that is not a git
repository the box is off, and it says why.

- The worktree is in `<project>/.cc-dashboard/worktrees/<agent>`. Git ignores that folder.
- Cards, grid tiles and the sidebar show the branch and how many files differ from it.
- **Merge** refuses while the project's main checkout has uncommitted changes. On a conflict it stops, lists the files,
  and leaves your branch as it was.
- Removing an agent that has work not yet merged asks first, and **Discard** removes the work.

### Space settings and the difficulty table

Open **Space settings** from the Tasks view (for the current space). It holds:

- **Test command:** run after each task, in the task's worktree. Empty means review only.
- **Max agents:** how many task agents the space runs at once (default 3).
- **Agents that start agents:** on or off, ask first (off by default), and how many at once. See [below](#agents-that-start-agents).
- **Difficulty table:** who gets each ◆ level, the models and effort, worktree and reviewer, editable.
- **Loadout:** the Code index on or off for this space (see below).

The default table:

| ◆ | Meaning | Claude | Codex | Effort | Own worktree | Reviewer |
|---|---|---|---|---|---|---|
| ◆1 | trivial: a typo, a rename, one small edit | Haiku | Luna 6 | low | no | none (tests only) |
| ◆2 | small: one file, a clear change | Haiku | Luna 6 | medium | yes | Haiku, only without a test command |
| ◆3 | normal: a few files, some judgement | Sonnet | Sol 6.2 | medium | yes | Haiku |
| ◆4 | hard: cross-cutting, design decisions | Opus | Astra 6.3 | medium | yes | Sonnet |
| ◆5 | hardest: architecture, tricky bugs | Opus | not used | high | yes | you |

An existing idle agent may take a task only if its model is at least the row's model (Haiku, then Sonnet, then Opus;
an agent on Default counts as Sonnet). A stronger idle agent takes an easier task only when no new agent can start.
An idle Codex agent takes a task only if it runs the row's exact model.

### Claude or Codex

With both tools marked in **Tools**, ◆1 to ◆4 are on **Auto**: Helmio picks the tool that costs your plans less at that moment.

![Space settings with the difficulty table: for each level who gets it, the Claude model and the Codex model with their effort, the worktree and the reviewer, and below it the numbers Auto uses](docs/images/claude-or-codex.png)

> score = usage per try ÷ chance it passes × (100 ÷ % of the plan left). The lower score wins.

- **% of the plan left** is live, from the tighter of the plan's 5-hour and weekly limits. A plan that has not reported its limits yet counts as unused.
- **Usage per try** and **chance it passes** are estimates, not measurements. You can change them under the table in Space settings.
- A plan at 90%, or a tool that is not installed or not signed in, is left out. If both plans are full, the task waits. With only one tool to choose from, only its 5-hour limit makes tasks wait.
- The card says why, for example *Codex: score 3.1, Claude 5.0*.
- **Always Claude** or **Always Codex** locks a level to one tool. ◆5 is always Claude by default.
- Reviewers are Claude's. When Claude can't take the review, the task says **needs your review**.

A table you changed before Codex was in it stays with Claude until you press **Reset the table**. Helmio writes each checked
attempt to `~/.cc-dashboard/results.jsonl`, to compare the estimates with what happened. It doesn't change them by itself yet.

Codex agents from the task queue may change files in their own folder without asking. The first Codex agent in a project asks
if you trust the folder; answer it once in its terminal.

◆1 tasks have no worktree by default: they change your main folder, and you commit that change before you can merge other tasks.
Tick **Worktree** for ◆1 in Space settings to avoid that.

### Main's subagents

Every **Main** session starts with ready-made subagents, so it can hand each job to a fitting model:

| Subagent | For | Model and effort |
|---|---|---|
| Worker ◆1 to ◆5 | building and fixing, by difficulty. The result of ◆5 is shown to you before it counts as finished | the space's row for that ◆ |
| Research, Docs | finding things out (read-only), documentation | ◆2 |
| Tests, Reviewer | tests, checking a change (the Reviewer is told not to change files) | ◆3 |
| Design, Debug | user interface, hard bugs | ◆4 |
| Advisor | a second opinion on a hard decision | Opus, Sonnet or off, in Settings |

Claude decides when to use them. Main is told to ask the Advisor at most once per job and to send it a short summary, not
the chat. That is an instruction to Claude, not a hard limit. These subagents work in the session's own folder, with no
worktree of their own. They are set when a session starts or resumes, so a change to the difficulty table or the Advisor
setting applies from the next start.

![Main in the landing-page project handed out three jobs: Worker ◆1 changes a button text, Docs writes a help page and Research looks for screen reader problems, each as its own tile and sidebar card](docs/images/main-subagents.png)

### Agents that start agents

![The board: fix-flaky-tests, a Claude agent, started api-client, a Codex agent. The card shows the OpenAI logo, "by fix-flaky-tests" and why Codex was picked: score 3.1, Claude 5.0](docs/images/agents-start-agents.png)

Claude can start a Codex agent, and Codex can start a Claude agent. With both marked in **Tools**, you only give the job:
your agent splits it, rates each part ◆1 to ◆5, and Helmio [picks the tool and model](#claude-or-codex). You can also ask for one by name:

> Plan this change. Then start a Codex agent to build it, wait for it, and review what it did.

Claude hands out separate parts by itself. Codex does so only when you ask, so add *"Give each job to its own Helmio agent"*. Without the
word Helmio it uses its own built-in helpers, which run on your ChatGPT plan.

1. Your agent writes the task and starts the new agent. With **Ask me before each one** on, the Inbox shows the whole task first, and you press **Allow** or **Deny**.
2. The new agent appears as its own card, marked *by* the agent that started it. You can open it and answer it like any other.
3. When it is done, its answer goes back to the agent that started it, which can send it a follow-up.

On a long job you can keep talking to Claude: after two minutes it waits in the background, and goes on by itself when the
answer comes. Codex waits without doing anything else.

The rules, which Helmio enforces:

- It starts agents without asking, unless you turn on **Ask me before each one** for the space. The agents still ask before actions their permissions don't cover.
- At most **3** run at once in a space (1 to 10). The next one waits for a free place. Agents you start yourself don't count.
- An agent that was started by an agent can't start more.
- It never gets more permissions than the agent that started it. By default it only reads.
- If it edits files, it works in its own [worktree](#worktrees), which starts at your last commit. You merge it.

The switches are in **Tasks → Space settings**. They apply to agents you start or restart after the change. Each new agent uses
your plan like any other session. Agents from the task queue and from **Other** tools don't have this.

### Loadout and the Code index

**Library → Code index** lists your spaces, with a Turn on / Turn off button for each one. Turning it on adds **codegraph**, a local
index of your code, as an MCP server for that space. The server is pinned to a version and runs without telemetry.
Helmio writes it to the space's own `mcp.json` and starts the space's agents with `--mcp-config`, so your
`~/.claude.json` is never touched. When the last agent of a space ends, the indexer process that codegraph left behind
is stopped.

It is off by default. The trial behind it is in [docs/INDEXER.md](docs/INDEXER.md).

### Library

`Ctrl+Shift+L` is your plugins and skills in one place.

- **Plugins:** turn them on or off, update them (a badge shows when a newer version exists), configure them and uninstall them.
- **Browse:** install plugins from marketplaces. Add a marketplace in the Marketplaces tab.
- **Skills:** read and edit a skill, create one, delete one (it goes to the Recycle Bin) and **Try it** to run it in a new agent.
- **Code index:** the optional codegraph index for each space (see above).
- Plugins your organization manages, and the ones built into Claude Code, can be turned on and off, but not updated or removed here.
- After a change, **Restart** the agents that use the old plugins. The bar at the top says which ones.

![The Library's Plugins tab with four example plugins, each with its on or off switch](docs/images/library.png)

### Dashboards

`Ctrl+Shift+D` shows dashboards for your tools and plugins.

- **CodeBurn** is built in: its token and cost dashboard, in a terminal or in your browser.
- Plugins that ship a dashboard show up here by themselves. See [docs/PLUGIN-DASHBOARDS.md](docs/PLUGIN-DASHBOARDS.md) if you write one.
- **Add your own** takes a command (it runs in a terminal or starts a program) or a web address.
- A plugin's command runs only after you approve it, the first time, with the command shown in full.
- Web dashboards open in a locked-down window. Links to other sites open in your browser.
- The **Usage** tables are the first section, at the top (see [Usage](#usage)).

![The Dashboards view with CodeBurn, plugin dashboards and your own, each with an Open button](docs/images/dashboards.png)

### CodeBurn suggestions

When the app opens, a small card in the bottom-right corner can offer tips from [CodeBurn](https://www.npmjs.com/package/codeburn) (it must be installed: `npm i -g codeburn`). Once a day the core runs `codeburn optimize --json`: it reads your local session files, changes nothing and uses no tokens. The card shows the top 3 tips (an "N more" button shows the rest) with an estimate of what each could save.

- **Let Claude do it** starts a Sonnet agent in the current space that first checks the tip makes sense, shows you the exact change and the files it touches, and asks before every change. It never runs `codeburn optimize --apply`.
- **Not now** hides a tip until the next daily run. **Don't show again** hides it for good. The X (or Esc, with focus in the card) is "Not now" for all of them.
- The card never takes the keyboard from your terminal and waits until no dialog is open.
- Turn it off in Settings: **Show CodeBurn suggestions when the app opens**. Then CodeBurn is not run at all.

![The CodeBurn card in the corner with three example tips, each with its estimated saving and the buttons Let Claude do it, Not now and Don't show again](docs/images/codeburn.png)

### Usage

The top bar shows your account's limits, as Claude Code or Codex reports them, as two small gauges: `5h ▰▰▰▱▱ 62% · 16:20`
and `Week ▰▱▱▱▱ 31%`, one for the 5-hour limit and one for the weekly limit. The first also shows its reset time. Each gauge has its own colour:

| Used | Colour |
|---|---|
| under 33% | green |
| 33% to 66% | yellow |
| 66% to 90% | orange |
| 90% and up | red |

Click a gauge to open the **Usage** section of Dashboards. Hover over it to see when it was read and which agent
reported it. After a reset time has passed, it says so instead of showing an old percentage. It stays empty until an
agent reports its limits.

| Your tools | The top bar shows |
|---|---|
| Claude only | two gauges: 5-hour and weekly |
| Codex only | the same two gauges, after the OpenAI logo |
| Claude and Codex | both plans side by side, each after its logo, as percentages |
| only other tools, or an API key without a plan | nothing: there are no limits to read |

- The New agent dialog warns you when the 5-hour limit of the tool you pick is at 90% or more.
- The **Usage** tables sit at the top of **Dashboards** (`Ctrl+Shift+D`), above the dashboard entries. `Ctrl+Shift+U`
  opens Dashboards at that section: cost and tokens per agent, per space and per day. A removed agent keeps
  its name in the list.
- The context of each agent comes from Claude's own status line. A session with a 1M window shows its real share
  of that window. A number that is only estimated from the transcript is marked with `~`.

**The cost is an API-equivalent estimate, not a bill.** It is what the same tokens would cost at API prices. If you
use Claude Code on a subscription, you pay your plan, not these amounts. The tables count Claude agents only. The Usage section says so too.

![The Usage view: cost, input and output tokens per agent, per space and per day, labelled API-equivalent estimate, with the 5-hour and weekly meter in the top bar](docs/images/usage.png)

### Subagents and the activity log

When Claude hands work to a helper agent (a subagent), the helper appears under its session with a title, such as
"Find token call sites", and with what it is doing now. A subagent looks and acts like an agent:

- **Cards in the sidebar.** Each subagent is a card under its session, with its title, its type, its model, its tokens,
  a context bar and its latest reply. You can collapse the cards. Finished ones fold into "✓ N done"; **Show finished**
  brings them back for that session.
- **Tiles in the grid and cards on the board.** A running, failed or stopped subagent is a full-size tile right after
  its parent, with its latest conversation lines. On the board it sits in its state's column, marked with its parent.
  The Terminals view shows a compact bar under each pane header. `Ctrl+K` lists subagents too.
- **Open it like an agent.** Click a subagent (or press Enter or Space) to open it in a tab or a pane. The view is
  live and read-only: the prompt, each tool call and its result, the replies and the final answer. **Load older**
  shows earlier lines, **Jump to latest** goes back to the bottom, and **Open <parent>** goes to the session that runs
  it.
- **No typing into a subagent, and no stop for just one.** Claude Code runs subagents inside their session, and it
  offers no way to talk to or stop one of them alone. So the view has no input. The bar at its bottom says that the
  parent runs it. To act on the subagent, use **Open <parent>**.

Subagents of sessions started outside the app get the same cards, tiles and read-only view. The approval card says
*asked by* the subagent when one of its tools needs permission.

The **activity drawer** is still there. Open it with `Ctrl+Shift+Y` (`Cmd+Shift+Y` on macOS), or from **Activity** in an
agent's menu.

- The drawer lists the **Session** first, then each subagent. Its type shows as an icon; [Main's subagents](#mains-subagents)
  have the icon of the same role. Its state is running, ✓ done, ✗ failed or ■ stopped.
- Click a subagent to show only its lines. The feed updates live. **Load older** shows earlier lines.
- The **"✓ N done"** pill under a session counts the finished subagents that are folded away.

The log records what a session and its subagents do: prompts, each tool call with its command or file and how long
it took, errors, permission prompts, and when each subagent starts and ends. It comes from Claude Code's hook
events. Nothing is sent to a model to write it.

Logs are kept in `<CC_HOME>/activity/` (on Windows, `%USERPROFILE%\.cc-dashboard\activity\`). They survive a
restart. A log that grows past 2 MB is trimmed to its newest lines.

Subagent tracking needs Claude Code 2.0.43 or newer. Subagents started by other subagents are shown flat, in the
same list as the session's own subagents, not nested under their parent.

![The cc-dashboard grid: the subagents "Update middleware tests" (asking for permission) and "Map checkout fixtures" as full tiles next to their parents, each with its type, model, latest conversation lines, tokens and context; a "1 done" strip with Show finished on each parent](docs/images/subagents.png)

![A subagent opened in its own tab: "Find token call sites", subagent of refactor-auth, showing its prompt, its Grep, Read and Glob calls with their results, its final answer, a "Run by refactor-auth, you can't type here" bar and its tokens and context](docs/images/subagent-view.png)

![The activity drawer open on the right with the session and its subagents listed](docs/images/activity.png)

### Sessions started outside the app

Claude Code sessions that run on this computer but were not started in Helmio (in a terminal, VS Code or
another editor) appear as view-only tiles under their project. A tile shows where the session runs, its state, the
tool it is using and its recent activity. The app has no terminal for these sessions, so there is no typing and no
Allow or Deny. **Activity** shows what they do.

- In the sidebar, each project lists its outside sessions below its agents. Sessions outside every project are under
  **Other folders** (click it to open the list), where **Add as space** adds the folder as a project.

**Take over** moves a session into the app:

1. It ends the outside process. On Windows this uses `taskkill`.
2. It reopens the same conversation in the same folder, with `claude --resume`, inside the app. The session is then
   a normal agent with its own terminal.
3. Its activity log carries over.

Take over stops and refuses in these cases:

- The session is busy. Take over then asks you to confirm with **End it and take over**. What it was doing stops.
- The app cannot confirm that the process is that Claude session.
- The conversation is open in more than one place.

On Windows, the process checks have so far been tested only with stand-in processes.

![A Claude session started in a terminal, shown as a view-only tile marked Outside with its recent activity and a Take over button, and listed in the sidebar under Outside the app](docs/images/outside.png)

### Settings

Press `Ctrl+,` (or use the ⋯ menu) for Settings. Changes apply at once.

- **Appearance:** Dark, Light or System, and the terminal font and size.
- **Notifications:** all of them, only when an agent needs you, or off. Turn the sound on or off too.
- **Use my Claude subscription** (on by default): agents use your claude.ai login instead of `ANTHROPIC_API_KEY`, so they bill your subscription and `/rc` works. It applies to agents started from now on. Turn it off to keep using the API key. It has no effect when you are not logged in to claude.ai, or when a gateway (`ANTHROPIC_BASE_URL`, Bedrock or Vertex) is set.
- **Show CodeBurn suggestions when the app opens** (on by default): see [CodeBurn suggestions](#codeburn-suggestions).
- **Advisor for Main:** the model of Main's 🧠 Advisor subagent: Opus (the default), Sonnet, or Off. It applies to sessions started from now on.
- **Updates:** the daily update check (on or off) and **Check for updates** (see [Updates](#updates)).
- **Quit and stop all agents** ends the background service and every agent. Closing the window does not.

![Settings in the light theme: appearance, terminal font, notifications and the Quit and stop all agents button](docs/images/settings-light.png)

### Updates

- **Update notice.** Once a day, Helmio checks the latest release on GitHub. A newer version appears as a small
  notice in the ⋯ menu and in Settings, with a button to the release page. Click **Check for updates** in Settings to
  check now. Turn the daily check off in Settings. If you are offline, the check fails quietly.
- **Version banner.** If you install an update while the background service is running, the service is still the old
  one. The app then shows a banner: *"The background service is from version X. Restart it to finish the update. Your
  agents will stop and can be resumed."* **Restart now** does that.
- **How to update:** in Settings (or the ⋯ menu) choose **Quit and stop all agents**, then run the new installer, or the
  new portable exe, over the old one. Open Helmio again. Your spaces and agents stay where they are.

The app does not download or install updates by itself yet. Each release is a file you run yourself.

### Keyboard shortcuts

On macOS use `Cmd` where it says `Ctrl`.

| Keys | Does |
|---|---|
| `Ctrl+K` | Quick switcher: jump to any agent in any space (type to filter, `↑` `↓`, `Enter`) |
| `Ctrl+T` | New agent |
| `Ctrl+\` | Split into two panes / back to one |
| `Ctrl+W` | Close the tab (the agent keeps running; reopen it from the sidebar) |
| `Ctrl+Tab` / `Ctrl+Shift+Tab` | Next / previous tab |
| `Ctrl+1` … `Ctrl+9` | Go to tab 1 … 9 |
| `Ctrl+Shift+C` / `Ctrl+Shift+V` | Copy / paste in the terminal (`Ctrl+C` stays Claude's interrupt) |
| `Ctrl+Enter` | Start the agent (in the New agent dialog) |
| `Shift+Enter` | New line in an agent's prompt (`Enter` sends it) |
| `Ctrl+Shift+T` | Terminals (the split panes) |
| `Ctrl+Shift+G` | Grid of the project's agents |
| `Ctrl+Shift+B` | Board |
| `Ctrl+Shift+A` | Inbox |
| `Ctrl+Shift+L` | Library |
| `Ctrl+Shift+O` | Tools |
| `Ctrl+Shift+D` | Dashboards |
| `Ctrl+Shift+U` | Dashboards, at the Usage section: cost and tokens per agent, space and day |
| `Ctrl+Shift+K` | Tasks |
| `Ctrl+Shift+Y` | Activity drawer for the focused agent (`Cmd` on macOS) |
| `Ctrl+,` | Settings |
| `F2` | Rename the focused agent, or change its role |
| `Esc` | Close a dialog |

Plain `Ctrl+B`, `Ctrl+L` and `Ctrl+I` belong to the terminal and Claude Code, so the views use `Ctrl+Shift`.
In the Inbox, `J` `K` `A` `S` `D` `R` and `Enter` answer prompts (see above). Point at a page or layout button to see its key.

All other keys go straight to Claude Code.

### Closing, stopping, uninstalling

- **Closing the window** leaves your agents running in the background core. Open Helmio again to get them back.
- **Stop** (top right of a pane) ends that agent's `claude` process. Its record and conversation stay: open it and click **Resume** to continue.
- **Quit and stop all agents** (Settings, or the ⋯ menu) stops the background service and every agent. Each agent keeps its conversation, so you can resume it later.
- **The core** keeps running until you sign out, shut down or choose Quit and stop all agents. If you cannot reach it, end the *Helmio* background process in Task Manager.
- **Uninstall** from *Settings → Apps*. Your spaces and agent list stay in `%USERPROFILE%\.cc-dashboard`; delete that folder to remove them too.
  Claude Code's own conversations stay where Claude Code keeps them.

### Troubleshooting

| Problem | Fix |
|---|---|
| New agents end at **Exited** right away, with "claude not found" | Claude Code isn't installed on Windows, or isn't on `PATH`. Check `claude --version` in a new PowerShell window. |
| An agent stays on **needs you** with *"Claude is showing a screen that needs you"* | Open it: Claude is on a setup screen (trust this folder, sign in, update). Answer it in the terminal. |
| A Codex agent stays on **needs you** with *"Codex is waiting at a start screen"* | Open it and answer: sign in if it asks, trust the folder if it is yours, and trust the Helmio hooks. |
| Tasks say **waiting for the usage limit** | The 5-hour limit is at 90% or more. They start again when the limit drops or resets. |
| A banner says the background service is from another version | Click **Restart now**. Your agents stop and can be resumed. |
| "Core offline" at the bottom of the sidebar | The app restarts the core by itself. If it stays offline, look at `%USERPROFILE%\.cc-dashboard\core.log`. |
| SmartScreen blocks the installer | Click **More info → Run anyway** (the build is not signed yet). |

## FAQ

### Does the activity log cost tokens?

No. The log is built from Claude Code's hook events, and for outside sessions from Claude's own transcript files.
Helmio never calls a model to write or read it.

### Is the cost in the Usage tables what I pay?

No. It is an API-equivalent estimate: Claude Code's own figure for what the same tokens would cost at API prices.
On a subscription you pay your plan. The figure is still useful for comparing agents, spaces and days.

### Does the review gate merge my work?

No. The review gate only says whether a task's work passes. You press **Merge** yourself, after you have read the
review.

## How it works

```
┌──────────────── Helmio window (Electron) ────────────────┐
│  sidebar: spaces · agents · needs-you      tabs + split panes  │
└──────────────▲──────────────────────────────────────────────────┘
               │ WebSocket on 127.0.0.1, token auth
┌──────────────┴──────────── core (background service) ──────────┐
│  one real `claude` per agent in a pseudo terminal (ConPTY)     │
│  status from Claude Code hooks → needs you / working / done    │
│  spaces, agents, tasks, last status saved in ~/.cc-dashboard   │
└────────────────────────────────────────────────────────────────┘
```

- **The core** is a long-lived local service. The app finds it through `~/.cc-dashboard/core.json` and starts it if it isn't running.
  It only listens on `127.0.0.1` and every request needs a random token from that file.
- **Usage numbers come from the status line.** Each agent also starts with a status-line command. Claude Code sends it
  the session's own numbers (context, cost, limits), which the core keeps. The command then prints your own status
  line, unchanged, or a short default if you have none. Your settings files are still not edited.
- **Status comes from Claude Code hooks.** Each agent starts as `claude --settings <hooks file> --session-id <id>`. Claude Code runs the
  hooks on every event (prompt sent, tool used, permission asked, turn done) and they report to the core. Your own settings aren't touched.
- **Agents are resumable.** Each one has a fixed session id, so a stopped agent comes back with `claude --resume`.
- **The terminals are real.** The core keeps each agent's scrollback, and the window replays it when you open the agent.
- **Tasks and worktrees are plain git.** A task agent works in a worktree on a `cc/<agent>` branch. The review gate and
  the merge are git and your test command; nothing is hidden in a database.

More: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) (layers, decisions) and [packages/shared/protocol.js](packages/shared/protocol.js) (the core ↔ app contract).

For plugin authors: [docs/PLUGIN-DASHBOARDS.md](docs/PLUGIN-DASHBOARDS.md) explains how a plugin's dashboard is found and shown.

## Development

You need Node 22 and Git. On Windows the terminal library installs from prebuilt binaries, so no compiler is needed.

```bash
git clone https://github.com/SeanRegev/Helmio.git
cd Helmio
npm ci
npm run app          # start the app (it starts the core)
```

| Command | What |
|---|---|
| `npm test` | Unit and core tests. Uses a fake `claude` ([tests/fake-claude.js](tests/fake-claude.js)), never the real one |
| `npm run test:e2e` | The real Electron app against the core (on Linux: `xvfb-run -a npm run test:e2e`) |
| `npm run dist:win` | Build the Windows installer and portable exe into `dist/` |
| `node scripts/check-package.js` | Check a packaged app: files, a terminal inside it, hook delivery |
| `npm run screenshots:readme` | Retake the README pictures with **real** Claude sessions (Haiku). Needs `claude` signed in; on Linux run it under `xvfb-run` |

Rules for contributors (and agents) are in [CLAUDE.md](CLAUDE.md): plain JavaScript with `// @ts-check`, Windows first,
every change comes with a test, `npm test` must pass.

Folders: `packages/core` (the background service), `packages/app` (the Electron window), `packages/shared` (the contract),
`tests/` (unit, core, e2e), `scripts/` (packaging checks, releases, screenshots).

## Releasing

Releases are built and published by GitHub Actions when a version tag is pushed:

```bash
npm run release -- patch     # or minor, major, or an exact version like 1.0.0-beta.1
git push origin main --follow-tags
```

`npm run release` checks you're on a clean, up-to-date `main`, runs the tests, bumps the version and tags it (`npm run release -- patch --push` also pushes).
No git at hand? **Actions → Release → Run workflow** on `main` releases the version in `package.json` and creates its tag.
The tag starts the [Release workflow](.github/workflows/release.yml): it runs every test on Windows, builds the installer, checks the packaged app,
and publishes a GitHub Release with the installer, the portable exe, checksums and the changelog. A version with a suffix (`-beta.1`) becomes a pre-release.
Details: [docs/RELEASE.md](docs/RELEASE.md).

Every push also runs [CI](.github/workflows/ci.yml) on Windows and Linux, and keeps a test build of the installer as a workflow artifact for 30 days.

## Roadmap

- **Done (0.8):** the name Helmio, Codex agents, any other terminal program, a tool icon on every agent, both plans in the top bar.
- **Done (0.7):** ready-made subagents and an Advisor for Main, the claude.ai login and `/rc`, CodeBurn suggestions, subagents that look like agents everywhere, Shift+Enter.
- **Done (0.6):** subagents as agents: full cards in the sidebar, grid tiles and board cards, a read-only live view of each subagent's conversation, Ctrl+K lists them, and finished ones fold away with Show finished.
- **Done (0.5):** tasks with ◆1–◆5 routing, git worktrees per agent with merge and discard, the review gate (a fresh reviewer and your test command), space settings, the Code index in Loadout, the View ▾ menu, coloured usage gauges, and the update notice.
- **Done (0.4):** exact context use from the status line, the usage meter and Usage tables, subagent cards.
- **Done (0.3):** subagents and the activity log, sessions started outside the app, Take over.
- **Done (0.2):** session roles, the project grid, Allow / Always / Deny and the Inbox, the board, the library, dashboards, settings with light and dark themes.
- **Next:** Claude and Codex agents that start each other and a difficulty table with both (0.9, in progress), estimates that learn from results, macOS and Linux builds.

What changed in each version: [CHANGELOG.md](CHANGELOG.md).
