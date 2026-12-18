# Planager

A monthly planner that runs on your own computer: tasks, goals and a budget on one calendar.

- **Tasks.** You describe a task, attach any helpful files, and give a due date and your own time estimate if you have one. Claude reads all of it along with your other tasks and calendar, writes a work plan, sets its own estimate when yours looks off, and books work sessions across one or more days. Every session stays editable: drag it, resize it, or change it by hand.
- **Fixed schedule.** Repeating blocks (daily, weekly or monthly at set times) that Claude never plans over.
- **Goals.** Open-ended aims with no clear finish line. Tasks link to them, and you log check-ins as you go.
- **Money.** Built around one month. You give your location, income and fixed bills, Claude estimates everything else, and a ledger records what you actually spend so Claude can sort it and compare it against the plan.
- **Map of you.** A folder of Markdown notes Claude keeps about how you live and work: your energy through the day, how you focus, what gets in the way, why your goals matter. Claude reads it before it plans and edits it as it learns. Put the folder in your Obsidian vault to browse the notes, follow their links and edit them yourself. Every change Claude makes is listed in Settings with an **Undo**.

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

## Update

Stop Planager (Ctrl+C), then from the Planager folder run:

```bash
npm run update
```

Type it exactly. `npm update` without `run` is a different npm command that upgrades dependencies and does not fetch Planager.

What it does, in order:

1. Refuses to run while Planager is open, so nothing writes to the database mid-update.
2. Checks GitHub. If nothing is new it says so and stops.
3. Refuses if you have edited Planager's files or made commits of your own, and lists what it found, so it never overwrites your changes. A `package-lock.json` that npm rewrote on its own is put back without asking.
4. Copies your database to `~/.planager/backups/` (the newest 10 are kept).
5. Updates the code. It only fast-forwards to what is on GitHub, so it never creates a merge.
6. Runs `npm ci`, but only when the dependencies changed.
7. Lists what changed. If Claude Desktop is connected, it reminds you to fully quit and reopen it, because Claude Desktop keeps running the old MCP server until then.

Then start Planager again with `npm start`. A new version that changes the database layout upgrades it on first start, after taking its own backup.

This needs a copy made with `git clone`. A folder downloaded as a ZIP cannot update itself: clone once as shown above. Your data lives in `~/.planager`, not in the code folder, so nothing is lost.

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
5. Click **Ask Claude** in the sidebar (or press **C**), or use **Plan this task** on any task.

What Claude can and cannot do from the panel:

- It gets **Planager's tools plus Claude Code's Read tool**, and Read only reaches the folder that holds task attachments (`~/.planager/files`). Shell, editing, web page fetching and your other MCP servers are switched off, and anything else it tries is denied without asking. There are no per-tool permission prompts in the panel, so every Planager tool, the budget ones included, is available to it.
- It cannot stop and wait for you in the middle of a reply. When it needs a decision ("did you do Tuesday's session?"), it asks and ends its reply, and you answer in the next message.
- Quick actions: **Plan my week**, **Weekly review**, **Reschedule missed sessions**, **Estimate my budget**, **Sort my ledger**. Pages add their own: **Plan this task** on a task, **Suggest next steps** on a goal. Every button that hands work to Claude has the same red style and a ✦ mark.
- **Web search** (Settings, Claude in Planager) is on for **budget estimates only** by default. You can also pick **Every message** or **Never**. Search runs on Anthropic's servers and Claude sees only the results. Claude can never open a web page itself, because Claude Code's page fetcher downloads from your computer and a hostile page could then get Claude to send your planner data anywhere. Searches count toward your usage limits.
- One reply runs at a time. Messages you send while Claude is busy wait in line (up to 10), and a task being planned shows as busy on the Tasks page.
- **Stop** ends the current reply. **New chat** starts a fresh conversation.

Billing and limits:

- **The panel only runs on your subscription.** Before each message Planager asks Claude Code how it is signed in, and it refuses to start Claude unless the answer is your Claude account. An API key (in your environment or in Claude Code's own `~/.claude/settings.json`), an `apiKeyHelper`, a Console sign-in, Amazon Bedrock, Google Cloud or Microsoft Foundry are all refused, and so is any sign-in Planager does not recognize. Settings and the panel say which one it found and how to fix it.
- As a second check, if a run starts with an API key anyway (one added in the half minute since the last check), Planager stops it the moment Claude Code reports the key. At most that run's first request reaches the key.
- Planager also removes `ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN` and the cloud provider switches (`CLAUDE_CODE_USE_BEDROCK` and the like) from Claude Code's environment, so settings meant for other work do not get in the way.
- Messages count toward your plan's usage limits, the same as using Claude Code in a terminal. A full "plan my week" run is roughly 10 to 15 tool calls. Pick **Haiku** in Settings if you want planning to use the least of your limits, or Sonnet/Opus for better plans.
- Planager cannot see your claude.ai billing settings. If you turned on **extra usage** there (Settings, Usage), messages past your limits are billed at API rates like any other Claude use. Leave it off, or set a monthly cap there.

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

3. In a new chat, ask: "Use Planager to plan my week." Planager also ships prompts that appear in Claude Desktop's **+** menu under Planager (the exact spot varies by Claude Desktop version): `plan_task`, `plan_my_tasks`, `weekly_review`, `reschedule_missed`, `goal_next_steps`, `estimate_budget` and `review_ledger`. Claude asks permission the first time it uses each tool. Claude Desktop reads task attachments through the `read_task_file` tool. Text and images come through directly. For a PDF, Claude asks you to attach it to the chat, because Claude Desktop cannot open files on your disk by itself.

If you move the Planager folder or switch Node versions (for example with nvm), run `npm run setup-claude` again.

## Day-to-day use

Five pages, always visible in the sidebar, plus Settings. Keys **1** to **6** switch between them, **N** adds a task and **C** opens Claude.

- **Today** (the home page): today's schedule, past sessions you have not marked done or skipped (**Did this happen?**), tasks due in the next 7 days, tasks with no plan yet (each with **Plan it**), and bills due.
- **Calendar**: **Month**, **Week** and **Routine** views. Routine is your usual week: the fixed schedule and the task hours Claude may book into.
- **Tasks**: grouped as Overdue, This week, Later, No date and Someday. Filters for Open, Not planned and Finished.
- **Goals**: one card per goal with its progress, last check-in and a **Check in** button.
- **Money**: **This month** (what is left, what you spent, the ledger and bills), **Plan** (an estimate per category) and **Setup** (income, situation, fixed bills).
- **Settings**: appearance, the Claude connection, how Claude plans, the map of you, week start and currency.

**Set up once**, in Calendar, **Routine**:

1. **Task hours.** Click a day to set when Claude may book work on it. Copy the same hours to other days from the same dialog.
2. **Fixed schedule.** **+ Repeating event** for work, classes, the gym, a standing call. Repeats daily, every N days, on chosen weekdays every N weeks, or monthly (on day 15, or on the last Friday). Claude plans around these. To skip one day (a holiday), click that occurrence in the Week view.
3. In **Settings**, add planning preferences in plain English ("deep work on weekend mornings only") and pick a look: **Verdigris** (dark teal and brass, Claude in red neon), **Red neon** (oxblood dark, Claude in gold) or **Parchment** (light paper and ink, best in daylight). The atmosphere layer (film grain, vignette and glow) can be turned off. Animations stop if your system asks for reduced motion, and the grain and vignette hide if it asks for more contrast.

**Tasks:**

1. **Add the task.** Type a title in **Add a task** (on Today or Tasks) or press **N**. Describe what done looks like, drop in files (text, Markdown, CSV, code, images or PDFs, up to 25 MB each), and add a due date and your estimate if you have them ("3h", "90", "1h 30m").
2. **Save and plan with Claude.** Claude reads the description and files, looks at your other tasks and the calendar, and writes a work plan. If your estimate looks low or high for what the files show, or compared with how long similar tasks really took you, it records its own estimate with a one-line reason. Your number is kept next to it. Then it books sessions across one or more days before the due date.
3. **Adjust it.** In the Week view, drag a session to move it, drag its bottom edge to resize it, or click it to edit. A session you change by hand is **pinned**: Claude will not move or remove it when it replans. The work plan text on the task is yours to edit too.
4. **Close the loop.** Mark each session **Done** or **Skipped**, from Today, the task, the Week view or the Month day panel. Sessions that ended without an answer wait on Today under **Did this happen?** until you answer, and **Reschedule with Claude** there goes over several at once. Skipping frees the time so the task needs scheduling again. When you mark the task done, enter how long it really took. After about three finished tasks with both an estimate and a real time, Claude starts correcting for how your estimates run.

Planning one task at a time books the best free time first come, first served. When several tasks compete for the same days, use **Plan my week** (on Today or Tasks) so Claude plans them together. **Remove Claude's upcoming sessions** on the Tasks page clears every future session Claude booked that you have not pinned or finished.

**Map of you**, in Settings:

1. Pick a folder for it. Inside your Obsidian vault is best, for example `~/Documents/My vault/About me`. Planager creates the folder if its parent exists. Claude reads and writes only `.md` files in that folder and up to two folders below it, skips hidden folders such as `.obsidian`, and never follows a link out of it. Point it at a folder of its own, not at the top of your vault, because Claude may edit or delete any note inside it.
2. Press **Get to know me**. Claude asks one question at a time about what would change how it plans for you, and saves each answer to a note. You can also just tell it things in Ask Claude ("I can't focus before 10").
3. From then on Claude reads the notes that matter before it plans, estimates or suggests next steps. It records patterns it sees (sessions you skip after 21:00, work that runs long) with the evidence, marks what you said versus what it inferred, and removes what turns out wrong. The weekly review adds patterns. **Tidy my map** merges, corrects and links the notes.
4. Each change shows under **Claude's changes** with Claude's reason. **See change** shows the lines removed and added. **Undo** puts the note back, newest change first. Planager will not undo over an edit you made in Obsidian since. When you undo something, Claude is told, so it does not write it back.

Claude Desktop uses the same map through the same tools, and gets the rules for it when it connects. Clearing the folder field turns the map off. The notes stay where they are.

**Goals** are for aims without a clear finish line ("get comfortable speaking Spanish"). Link tasks to a goal and the time you spend on them counts toward it. Use **Check in** to log a short note. If the goal does have a number (save $5,000), add it as an optional measure. **Suggest next steps** proposes a few small tasks and waits for your go-ahead before creating them.

**Money**, one month at a time:

1. In **Setup**, fill in **Your situation**: location, monthly take-home income, household, and anything else that matters ("I bike to work", "saving for a trip in June").
2. Add **fixed bills** (rent, insurance, subscriptions) with their due day. They appear on the calendar, on Today when due, and can be marked paid.
3. In **Plan**, **Estimate my budget** fills in the variable categories from that information. For the ones driven by local prices (groceries, utilities, transport, phone and internet, insurance, dining out, health), it searches the web, finds at least three sources per category, converts them to a monthly figure for your household, and averages them. Each note lists the sources, their figures and the data month, then any adjustment for your situation. Categories that depend on you rather than on prices (shopping, gifts, savings) are not searched. Every estimate carries a Claude tag. Type over any of them and yours wins.
4. In **This month**, record what you spend in the **ledger**, or tell Claude ("I spent $42 on groceries"). Entries can stay without a category. **Sort my ledger** categorizes them and points out where the month differs from the plan. **Left to spend** is the plan (or your income, before you have a plan) minus what you spent and the bills still unpaid.

The calendar hides daily spending unless you tick **Show spending** under the month grid.

### What Claude can do (MCP tools)

| Tool | Purpose |
| --- | --- |
| `get_planner_context` | Current time, availability, fixed schedule, planning preferences, overdue tasks, unconfirmed sessions, goals |
| `list_tasks`, `get_task`, `create_task`, `update_task` | Read and manage tasks, including the work plan and Claude's estimate |
| `read_task_file` | Read a task's attachment. Text and images directly. PDFs through Claude Code's Read tool in the panel |
| `get_estimation_history` | How your real times compared with your estimates on finished tasks |
| `get_schedule`, `find_free_slots` | Read the calendar and compute open time, with the fixed schedule already taken out |
| `schedule_sessions` | Add work sessions. All-or-nothing: any conflict, past time, or out-of-availability slot rejects the whole batch with a list of problems |
| `update_block`, `remove_blocks`, `add_event` | Move, confirm, skip, or clear sessions, and block time for events. Pinned sessions are left alone unless you confirm |
| `list_recurring_events`, `add_recurring_event`, `skip_recurring_occurrence` | The fixed schedule |
| `list_goals`, `get_goal`, `create_goal`, `update_goal`, `add_goal_checkin` | Goals |
| `get_budget_summary`, `update_budget_profile`, `set_budget_estimates` | The monthly plan |
| `list_transactions`, `add_transaction`, `categorize_transactions`, `get_spending_history` | The ledger |
| `list_map_notes`, `read_map_notes`, `search_map` | Read the map of you |
| `create_map_note`, `append_to_map_note`, `replace_in_map_note`, `rewrite_map_note`, `delete_map_note` | Change the map. Each change needs a reason and is recorded for undo. A rewrite fails if you edited the note since Claude read it |

## Your data

- Everything lives in `~/.planager/` (on Windows, `C:\Users\<you>\.planager\`): the database `planager.db` and task attachments in `files/`. Back up by copying the folder while Planager is stopped.
- Planager also copies the database into `~/.planager/backups/` before every `npm run update` and before upgrading the database layout, keeping the newest 10. These copies hold the database only, not attachments. To restore one, stop Planager and fully quit Claude Desktop, delete `planager.db-wal` and `planager.db-shm` if they exist, then copy the backup over `planager.db`.
- The web server listens on 127.0.0.1 only. It rejects requests addressed to other host names and cross-site writes, so web pages you visit cannot read or change your planner.
- Attachments are served back as downloads (images inline) with a sandbox policy, so an uploaded HTML or SVG file cannot run script against the app.
- **When Claude uses a tool, the tool's result becomes part of your Claude conversation.** Planning a task sends its description and the files Claude reads to Anthropic. Budget estimates send your location, income and bills, and ledger sorting sends your transactions. Web searches send your city and the item searched for to Anthropic's search provider. In Claude Desktop you can deny individual tools at their permission prompts. The in-app panel has no prompts, so do not attach or ask about anything you want kept local.
- **The map of you is plain files.** Its change history (the text before and after each change) is kept in the database so Undo works, trimmed to the newest 500 changes. If your vault syncs through iCloud, Obsidian Sync or git, the notes sync with it. Claude is told never to store passwords, account or card numbers, ID numbers, or medical details you did not ask it to keep. Map notes Claude reads go to Anthropic like any other tool result.
- Claude Code saves its conversations on your computer like any other Claude Code session, including tool results. Panel conversations run from `~/.planager/assistant`, so their transcripts land in Claude Code's projects folder for that path (`~/.claude/projects/`). From that folder, `claude --resume` lists them under the name "Planager".

Environment variables:

| Variable | Default | Purpose |
| --- | --- | --- |
| `PLANAGER_DB` | `~/.planager/planager.db` | Data file. If you change it, run `npm run setup-claude` with the same value so Claude uses the same file. |
| `PLANAGER_PORT` | `4747` | Web app port |
| `PLANAGER_TEST_ROOT` | `~/.planager-test` | Folder for the test planner (`npm run test-data`, `npm run test-app`) |
| `PLANAGER_TEST_PORT` | `4748` | Test app port |

## Try it with sample data

**Test planner.** A college student's month in a planner of its own, with real assignment files (PDF, image, Markdown, CSV, Python, Word) attached to tasks, a sample map of you, and a budget with work left for Claude. It lives in `~/.planager-test` and never touches your planner. [samples/README.md](samples/README.md) says what each file tests and what a good result looks like.

```bash
npm run test-data
```

```bash
npm run test-app
```

The test app runs at http://localhost:4748. Ask Claude from its panel, not from Claude Desktop, which stays connected to your real planner. `npm run test-data -- --fresh` starts it over with dates moved to today.

**Small demo.** A lighter set with no files, written to whatever `PLANAGER_DB` names. macOS/Linux shell syntax shown. In Windows PowerShell, run `$env:PLANAGER_DB="./demo.db"` first and drop the prefix.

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

The tests cover the scheduling rules, recurring events, estimates and budget math, the HTTP server's request checks and file uploads, start the real MCP server over stdio the way Claude Desktop does, and drive the in-app assistant against a fake `claude` command (`test/fixtures/fake-claude.mjs`), so they need no sign-in and use none of your limits.

```
src/core/       domain logic shared by both servers (tasks, files, schedule, recurring, goals, budget, settings)
src/db.js       SQLite schema and migrations
src/server.js   web server and JSON API (src/api.js)
src/mcp.js      MCP server (used by Claude Desktop and by Claude Code)
src/assistant.js  runs Claude Code headless for the Ask Claude panel
src/prompts.js  planning prompts shared by both routes
public/        the UI (plain ES modules, no build step). Fonts are Marcellus SC, Alegreya Sans and Alegreya under the SIL Open Font License, see public/fonts/
scripts/       setup-claude, demo and test data, update
samples/       assignment files and map notes for the test planner
```

## Known limits

- Web averages are only as good as the sources. Price sites measure different things (median rent versus average listing, a single adult versus a family), and a plain average of three does not fix that. Read the sources in each note. With web search off, Claude's estimates come from general knowledge. Either way the ledger is what corrects them after a month or two.
- Estimate corrections need history. With fewer than about three finished tasks that have both an estimate and a real time, Claude says it is guessing.
- Claude reads text, images and PDFs. Word, Excel and other office files are stored but cannot be read, so export them to PDF first. PDFs are read in the in-app panel through Claude Code. In Claude Desktop, attach the PDF to the chat when Claude asks.
- A repeating event cannot cross midnight. Split an overnight shift into two events.
- Month cells do not show the fixed schedule, to keep them readable. The Week view, the day panel and Routine do.
- Routine draws repeating events that fall on the same weekdays every week. Monthly events, and daily ones that skip days, are listed under it instead.
- No bank import. Transactions are entered by hand or through Claude. A CSV import is the obvious next step.
- No two-way sync with Google or Outlook calendars. If Claude Desktop has a calendar connector enabled, `plan_my_tasks` tells Claude to copy conflicts into Planager as events before it plans.
- Times are local wall-clock times on one machine. There is no multi-device sync.
- The panel's conversation lives in the server's memory: restarting Planager clears the panel, although Claude Code keeps the session on disk.
- The panel cannot hold back individual tools. If you need that, use Claude Desktop with its permission prompts.
- The map is only as good as what Claude is told and sees. A guess recorded from a thin week can steer plans until it is corrected, which is why every note says what it rests on and every change can be undone. Read the map now and then.
- Edits you make in Obsidian are not in Claude's change list, and Undo works only on Claude's own changes. For those, turn on Obsidian's File recovery core plugin, which keeps snapshots of your notes (by default at least 5 minutes apart, for 7 days) on that computer.
- Renaming or moving a map note in Planager is not possible. Claude creates a new note and deletes the old one, and links to the old name break until Claude updates them. Rename in Obsidian instead, which updates links.
