# Planager

A monthly planner that runs on your own computer: tasks, goals, and a budget on one calendar. Claude reads your open tasks and free time, writes a plan of attack for each task, and schedules work sessions onto your calendar.

There are two ways to work with Claude, and you can use either or both:

- **Inside Planager** (the **Ask Claude** panel). Planager runs Claude Code in the background on your Claude Pro or Max subscription. No API key, no per-message billing.
- **From Claude Desktop**, which connects to Planager over MCP.

## How the Claude connection works

```
 Ask Claude panel ──> src/server.js ──(runs `claude -p`)──> Claude Code ──(starts)──> src/mcp.js ──┐
                                                                                                  │
 Claude Desktop ──────────────────────────────────────────────(starts)──────────────> src/mcp.js ──┼──> ~/.planager/planager.db
                                                                                                  │
 Your browser ──(http://localhost:4747)──> src/server.js ─────────────────────────────────────────┘
```

- Both routes end at the same MCP server (`src/mcp.js`) and the same tools: list tasks, find free slots, schedule sessions, and so on.
- All processes share one SQLite file. Anything Claude schedules shows up in the open app within about 3 seconds.
- For the in-app panel, each message you send starts one `claude -p` process. Follow-up messages resume the same Claude Code session, so Claude remembers the conversation.
- Claude Desktop starts the MCP server itself, so the web app does not need to be running for Claude Desktop to plan.

## Requirements

- **Node.js 22.13 or newer** (Node 24 LTS recommended). Check with `node --version`. Planager uses Node's built-in SQLite, so nothing native has to compile.
- For the planning features, one of:
  - **Claude Code** signed in with a Claude Pro or Max account (for the in-app panel), or
  - **Claude Desktop** (macOS or Windows).

  Everything else works without either.

## Install and run

```bash
git clone https://github.com/WoolyMamit/Planager.git
```

```bash
cd Planager
```

```bash
npm install
```

```bash
npm start
```

Your browser opens at http://localhost:4747. Leave the terminal open while you use the app. Press Ctrl+C to stop it.

## Use Claude inside Planager (Claude Code)

1. Install Claude Code if you have not already, using the installer from the Claude Code docs.
2. Sign in with your Claude subscription. In a terminal, run:

   ```bash
   claude auth login
   ```

   A browser window opens. Sign in with the Claude account that has your Pro or Max plan. If it asks you to choose, pick the Claude subscription option, not the Anthropic Console (Console means pay-per-use API billing). You can also run `claude` and type `/login` inside it.

3. Check that it worked:

   ```bash
   claude auth status --text
   ```

4. In Planager, open **Settings → Claude in Planager** and press **Check again**. It should say **Ready**.
5. Click **✦ Ask Claude** in the sidebar (or press **C**), or use **Plan my week with Claude** on the Tasks page.

What Claude can and cannot do from the panel:

- It gets **only Planager's tools**. Claude Code's built-in tools (files, shell, web) are switched off, your other MCP servers are not loaded, and anything else it tries is denied without asking. There are no per-tool permission prompts in the panel, so every Planager tool, the budget ones included, is available to it.
- It cannot stop and wait for you in the middle of a reply. When it needs a decision ("did you do Tuesday's session?"), it asks and ends its reply, and you answer in the next message.
- Quick actions: **Plan my week**, **Plan the next two weeks**, **Weekly review**, **Reschedule missed sessions**.
- **Stop** ends the current reply. **New chat** starts a fresh conversation.

Billing and limits:

- Planager removes `ANTHROPIC_API_KEY` and `ANTHROPIC_AUTH_TOKEN` from Claude Code's environment, so a key you set for other work cannot quietly turn panel messages into API charges. Claude Code then uses your subscription sign-in.
- Messages count toward your plan's usage limits, the same as using Claude Code in a terminal. A full "plan my week" run is roughly 10 to 15 tool calls. Pick **Haiku** in Settings if you want planning to use the least of your limits, or Sonnet/Opus for better plans.
- If you signed Claude Code in with the Console option, panel messages are billed to that Console account. `claude auth status --text` tells you which one you are using.

Troubleshooting:

| Message | Fix |
| --- | --- |
| Claude Code was not found | Planager looks on your PATH and in the usual install folders (`~/.local/bin`, `~/.claude/local`, `/opt/homebrew/bin`, `/usr/local/bin`, `%APPDATA%\npm`). If yours is elsewhere, put the full path to `claude` in Settings. Find it with `which claude` (macOS/Linux) or `where claude` (Windows). |
| Claude Code is not signed in | Run `claude auth login`, then **Check again**. |
| Your Claude Code is too old | Run `claude update`. |
| That conversation is no longer available | Press **New chat**. |

## Connect Claude Desktop (optional)

1. From the Planager folder, run:

   ```bash
   npm run setup-claude
   ```

   This adds a `planager` entry to Claude Desktop's config file and saves a backup of the old one. The config file lives at:
   - macOS: `~/Library/Application Support/Claude/claude_desktop_config.json`
   - Windows: `%APPDATA%\Claude\claude_desktop_config.json`

   The entry uses the absolute path of the Node binary you ran it with, because Claude Desktop does not load your shell profile and often cannot find `node` on its own. To see the JSON without changing anything, run `npm run setup-claude -- --print`.

2. **Fully quit** Claude Desktop (menu bar or system tray, not just the window) and open it again.

3. In a new chat, ask: "Use Planager to plan my week." Planager also ships three prompts, `plan_my_tasks`, `weekly_review` and `reschedule_missed`, which appear in Claude Desktop's **+** menu under Planager (the exact spot varies by Claude Desktop version). Claude asks permission the first time it uses each tool.

If you move the Planager folder or switch Node versions (for example with nvm), run `npm run setup-claude` again.

## Day-to-day use

1. **Capture tasks** on the Tasks page. A due date and an estimate are optional. Without an estimate, Claude proposes one and tells you.
2. **Set your availability** in Settings: the hours when work may be scheduled. Claude will not schedule outside them unless you ask it to. Add planning preferences in plain English ("deep work on weekend mornings only").
3. **Ask Claude to plan**, in the panel or in Claude Desktop. It reads your tasks, free slots, and goals, saves a plan of attack on each task, and schedules sessions. Sessions it creates are orange on the calendar and marked "Claude".
4. **Close the loop.** On the calendar's day panel, mark each session ✓ done or ↷ skipped. Skipping frees the time so the task shows up as needing scheduling again. Claude asks about past sessions you never marked before it replans.
5. **Log money** on the Budget page, or tell Claude ("I spent $42 on groceries"). Recurring bills appear on the calendar on their due day.

If Claude's plan is bad, **Undo Claude's upcoming sessions** on the Tasks page removes every future session it scheduled. Your own sessions, completed sessions, and events are not touched.

### What Claude can do (MCP tools)

| Tool | Purpose |
| --- | --- |
| `get_planner_context` | Current time, availability, planning preferences, overdue tasks, unconfirmed sessions, goals |
| `list_tasks`, `create_task`, `update_task` | Read and manage tasks, including saving the plan of attack |
| `get_schedule`, `find_free_slots` | Read the calendar and compute open time |
| `schedule_sessions` | Add work sessions. All-or-nothing: any conflict, past time, or out-of-availability slot rejects the whole batch with a list of problems |
| `update_block`, `remove_blocks`, `add_event` | Move, confirm, skip, or clear sessions, and block time for events |
| `list_goals`, `create_goal`, `update_goal_progress` | Goals |
| `get_budget_summary`, `add_transaction` | Budget |

## Your data

- Everything lives in one file: `~/.planager/planager.db` (on Windows, `C:\Users\<you>\.planager\planager.db`). Back up by copying it while Planager is stopped.
- The web server listens on 127.0.0.1 only. It rejects requests addressed to other host names and cross-site writes, so web pages you visit cannot read or change your planner.
- **When Claude uses a tool, the tool's result becomes part of your Claude conversation.** If you ask Claude about your budget, your spending figures are sent to Anthropic like anything else you type. In Claude Desktop you can deny `get_budget_summary` at its permission prompt. The in-app panel has no prompts, so do not ask it about money if you want your finances kept local.
- Claude Code saves its conversations on your computer like any other Claude Code session, including tool results. Panel conversations run from `~/.planager/assistant`, so their transcripts land in Claude Code's projects folder for that path (`~/.claude/projects/`). From that folder, `claude --resume` lists them under the name "Planager".

Environment variables:

| Variable | Default | Purpose |
| --- | --- | --- |
| `PLANAGER_DB` | `~/.planager/planager.db` | Data file. If you change it, run `npm run setup-claude` with the same value so Claude uses the same file. |
| `PLANAGER_PORT` | `4747` | Web app port |

## Try it with sample data

macOS/Linux shell syntax shown. In Windows PowerShell, run `$env:PLANAGER_DB="./demo.db"` first and drop the prefix.

```bash
PLANAGER_DB=./demo.db npm run demo-data
```

```bash
PLANAGER_DB=./demo.db npm start
```

## Development

```bash
npm test
```

The tests cover the scheduling rules and budget math, start the real MCP server over stdio the way Claude Desktop does, and drive the in-app assistant against a fake `claude` command (`test/fixtures/fake-claude.mjs`), so they need no sign-in and use none of your limits.

```
src/core/       domain logic shared by both servers (tasks, schedule, goals, budget, settings)
src/db.js       SQLite schema and migrations
src/server.js   web server and JSON API (src/api.js)
src/mcp.js      MCP server (used by Claude Desktop and by Claude Code)
src/assistant.js  runs Claude Code headless for the Ask Claude panel
src/prompts.js  planning prompts shared by both routes
public/        the web UI (plain ES modules, no build step)
scripts/       setup-claude, demo data
```

## Known limits

- No recurring tasks or recurring events yet. Put fixed weekly commitments into your availability instead.
- No bank import. Transactions are entered by hand or through Claude. A CSV import is the obvious next step.
- No two-way sync with Google or Outlook calendars. If Claude Desktop has a calendar connector enabled, `plan_my_tasks` tells Claude to copy conflicts into Planager as events before it plans.
- Times are local wall-clock times on one machine. There is no multi-device sync.
- The panel handles one message at a time. Its conversation lives in the server's memory: restarting Planager clears the panel, although Claude Code keeps the session on disk.
- The panel cannot hold back individual tools. If you need that, use Claude Desktop with its permission prompts.
