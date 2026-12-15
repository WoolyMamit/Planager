# Planager

A monthly planner that runs on your own computer: tasks, goals, and a budget on one calendar. Claude Desktop connects to it over MCP, reads your open tasks and free time, writes a plan of attack for each task, and schedules work sessions onto your calendar.

## How the Claude connection works

```
 Claude Desktop ──(starts, talks over stdio)──> src/mcp.js ──┐
                                                             ├──> ~/.planager/planager.db (SQLite)
 Your browser ──(http://localhost:4747)──> src/server.js ────┘
```

- You chat in **Claude Desktop**. Claude calls Planager's tools (list tasks, find free slots, schedule sessions, and so on).
- Claude Desktop starts the MCP server itself. The web app does not need to be running for Claude to plan.
- Both processes share one SQLite file. Anything Claude schedules shows up in the open web app within about 3 seconds.
- It only works in that direction. The web app cannot start a Claude Desktop conversation. The **Copy planning request** button on the Tasks page is the bridge: paste it into Claude Desktop.

## Requirements

- **Node.js 22.13 or newer** (Node 24 LTS recommended). Check with `node --version`. Planager uses Node's built-in SQLite, so nothing native has to compile.
- **Claude Desktop** (macOS or Windows) for the planning features. Everything else works without it.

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

## Connect Claude Desktop

1. From the Planager folder, run:

   ```bash
   npm run setup-claude
   ```

   This adds a `planager` entry to Claude Desktop's config file and saves a backup of the old one. The config file lives at:
   - macOS: `~/Library/Application Support/Claude/claude_desktop_config.json`
   - Windows: `%APPDATA%\Claude\claude_desktop_config.json`

   The entry uses the absolute path of the Node binary you ran it with, because Claude Desktop does not load your shell profile and often cannot find `node` on its own. To see the JSON without changing anything, run `npm run setup-claude -- --print`.

2. **Fully quit** Claude Desktop (menu bar or system tray, not just the window) and open it again.

3. In a new chat, ask: "Use Planager to plan my week." Planager also ships two prompts, `plan_my_tasks` and `weekly_review`, which appear in Claude Desktop's **+** menu under Planager (the exact spot varies by Claude Desktop version). Claude asks permission the first time it uses each tool.

If you move the Planager folder or switch Node versions (for example with nvm), run `npm run setup-claude` again.

## Day-to-day use

1. **Capture tasks** on the Tasks page. A due date and an estimate are optional. Without an estimate, Claude proposes one and tells you.
2. **Set your availability** in Settings: the hours when work may be scheduled. Claude will not schedule outside them unless you ask it to. Add planning preferences in plain English ("deep work on weekend mornings only").
3. **Ask Claude to plan.** It reads your tasks, free slots, and goals, saves a plan of attack on each task, and schedules sessions. Sessions it creates are orange on the calendar and marked "Claude".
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
- **When Claude uses a tool, the tool's result becomes part of your Claude conversation.** If you ask Claude about your budget, your spending figures are sent to Anthropic like anything else you type. Use Claude Desktop's tool permission prompts to deny `get_budget_summary` if you want your finances kept local.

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

The tests cover the scheduling rules and budget math, and start the real MCP server over stdio the way Claude Desktop does.

```
src/core/      domain logic shared by both servers (tasks, schedule, goals, budget, settings)
src/db.js      SQLite schema and migrations
src/server.js  web server and JSON API (src/api.js)
src/mcp.js     MCP server for Claude Desktop
public/        the web UI (plain ES modules, no build step)
scripts/       setup-claude, demo data
```

## Known limits

- No recurring tasks or recurring events yet. Put fixed weekly commitments into your availability instead.
- No bank import. Transactions are entered by hand or through Claude. A CSV import is the obvious next step.
- No two-way sync with Google or Outlook calendars. If Claude Desktop has a calendar connector enabled, `plan_my_tasks` tells Claude to copy conflicts into Planager as events before it plans.
- Times are local wall-clock times on one machine. There is no multi-device sync.
