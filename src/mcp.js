#!/usr/bin/env node
// Compass MCP server. Claude Desktop starts this process and talks to it over
// stdin/stdout. It reads and writes the same database as the web app, so
// anything Claude schedules shows up in the app within a few seconds.
//
// Never write to stdout here except through the MCP transport: use console.error.

import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import * as budget from './core/budget.js';
import { UserError } from './core/errors.js';
import * as files from './core/files.js';
import * as projects from './core/projects.js';
import * as map from './core/map.js';
import { CALENDAR_MAX_DAYS, plannerContext } from './core/overview.js';
import * as recurring from './core/recurring.js';
import * as schedule from './core/schedule.js';
import { search } from './core/search.js';
import { updateSettings } from './core/settings.js';
import * as tasks from './core/tasks.js';
import { addDays, checkRange, currentMonth, spanLabel, todayLocal } from './core/time.js';
import { openDb, transaction } from './db.js';
import {
  MCP_INSTRUCTIONS, estimateBudgetPrompt, projectStepsPrompt, mapInterviewPrompt, mapTidyPrompt, planPrompt, planTaskPrompt,
  reschedulePrompt, reviewLedgerPrompt, weeklyReviewPrompt,
} from './prompts.js';

const db = openDb();
const server = new McpServer({ name: 'compass', version: '2.0.0' }, { instructions: MCP_INSTRUCTIONS });

const ok = (data) => ({ content: [{ type: 'text', text: JSON.stringify(data, null, 2) }] });
const userPrompt = (text) => ({ messages: [{ role: 'user', content: { type: 'text', text } }] });
const fail = (message) => ({ isError: true, content: [{ type: 'text', text: message }] });

/**
 * fn returns data (sent as JSON) or, with raw, a ready MCP result. A tool that
 * changes anything runs in one transaction: a call that fails partway leaves
 * nothing half done, and the app or another Claude cannot write in between.
 */
function tool(name, config, fn, { raw = false } = {}) {
  const readOnly = config.annotations?.readOnlyHint === true;
  server.registerTool(name, config, async (args) => {
    try {
      const out = await (readOnly ? fn(args ?? {}) : transaction(db, () => fn(args ?? {})));
      return raw ? out : ok(out);
    } catch (err) {
      if (err instanceof UserError) return fail(err.message);
      console.error(`[compass] ${name} failed:`, err);
      return fail(`Internal error in ${name}: ${err.message}`);
    }
  });
}

const date = (what) => z.string().describe(`${what} (YYYY-MM-DD)`);
const dateTime = (what) => z.string().describe(`${what}, local time as YYYY-MM-DDTHH:MM`);
const money = z.union([z.number(), z.string()]).describe('Amount in the user\'s currency, e.g. 42.50');

const compactTask = (t) => ({
  id: t.id,
  title: t.title,
  description: t.description ? (t.description.length > 400 ? `${t.description.slice(0, 400)}… (get_task for all of it)` : t.description) : undefined,
  due_date: t.due_date,
  priority: t.priority,
  priority_label: t.priority_label,
  status: t.status,
  your_estimate_minutes: t.estimate_minutes,
  claude_estimate_minutes: t.claude_estimate_minutes ?? undefined,
  effective_estimate_minutes: t.effective_estimate_minutes,
  actual_minutes: t.actual_minutes ?? undefined,
  scheduled_minutes: t.scheduled_minutes,
  done_minutes: t.done_minutes,
  remaining_minutes: t.remaining_minutes,
  needs_scheduling: t.needs_scheduling,
  next_session: t.next_session,
  unconfirmed_sessions: t.unconfirmed_sessions || undefined,
  files: t.file_count || undefined,
  project: t.project_id ? { id: t.project_id, title: t.project_title } : undefined,
  has_plan: !!t.plan,
});

const compactBlock = (b) => ({
  id: b.id,
  kind: b.kind,
  title: b.title,
  when: spanLabel(b.start, b.end),
  start: b.start,
  end: b.end,
  minutes: b.minutes,
  status: b.status,
  source: b.source,
  pinned: b.pinned ? true : undefined,
  task_id: b.task_id ?? undefined,
  task_due_date: b.task_due_date ?? undefined,
  notes: b.notes || undefined,
});

const compactOccurrence = (o) => ({
  kind: 'recurring',
  recurring_id: o.recurring_id,
  title: o.title,
  when: spanLabel(o.start, o.end),
  start: o.start,
  end: o.end,
  minutes: o.minutes,
  rule: o.summary,
});

const fileInfo = (f) => ({ id: f.id, name: f.name, size_bytes: f.size, readable_as: f.readable_as, path: f.path });

// ---------------- context ----------------

tool(
  'get_planner_context',
  {
    title: 'Get planner context',
    description:
      "Start here. Returns the current local date/time, the user's weekly availability (when work may be scheduled), planning preferences " +
      '(session length limits, buffer, daily cap, free-text preferences), recurring events that block time, how accurate past estimates were, ' +
      'task counts, overdue tasks, past sessions never confirmed, and active projects.',
    inputSchema: {},
    annotations: { readOnlyHint: true },
  },
  () => plannerContext(db),
);

tool(
  'search_planner',
  {
    title: 'Search the planner',
    description:
      'Finds items by words in them, across tasks (title, description, plan, file names, project), projects and their check-ins, ' +
      'one-off events, repeating events, work session notes, bills, ledger entries (description, amount, category) and map notes. ' +
      'Ignores case and accents. Every word must appear. Use it to find an item and its id when the user names something ' +
      '("move the dentist", "the Venmo charge") instead of listing everything. Results come in groups, best match first.',
    inputSchema: {
      query: z.string().describe('Words to find, e.g. "dentist" or "chem lab". An amount like 23.18 finds ledger entries and bills.'),
      limit: z.number().int().min(1).max(50).optional().describe('Results per group. Default 10'),
    },
    annotations: { readOnlyHint: true },
  },
  ({ query, limit }) => {
    const result = search(db, query, { limit: limit ?? 10 });
    if (result.too_short) throw new UserError('query needs at least 2 characters');
    // Highlight ranges are for the screen. Leave them out to save tokens.
    const strip = ({ title_marks: _t, snippet_marks: _s, image: _i, full_path: _f, ...item }) => item;
    return { ...result, groups: result.groups.map((g) => ({ ...g, items: g.items.map(strip) })) };
  },
);

// ---------------- tasks ----------------

tool(
  'list_tasks',
  {
    title: 'List tasks',
    description:
      'Lists tasks with scheduling info. effective_estimate_minutes is claude_estimate_minutes if set, else your_estimate_minutes. ' +
      'remaining_minutes is the effective estimate minus time already scheduled. Use get_task for the full description, files and sessions.',
    inputSchema: {
      status: z.enum(['open', 'done', 'dropped', 'all']).optional().describe('Default "open"'),
      unscheduled_only: z.boolean().optional().describe('Only open tasks that still need time on the calendar'),
      due_before: date('Only tasks due on or before this date').optional(),
      project_id: z.number().int().optional(),
    },
    annotations: { readOnlyHint: true },
  },
  ({ status, unscheduled_only, due_before, project_id }) =>
    tasks.listTasks(db, { status, unscheduledOnly: unscheduled_only, dueBefore: due_before, projectId: project_id }).map(compactTask),
);

tool(
  'get_task',
  {
    title: 'Get task',
    description:
      'One task in full: description, due date, both estimates and the reasoning, the saved work plan, every session (pinned ones were placed ' +
      'by the user), and attached files. To read a file, use your own Read tool on its path if you have one (it handles PDFs and images), ' +
      'otherwise call read_task_file.',
    inputSchema: { id: z.number().int() },
    annotations: { readOnlyHint: true },
  },
  ({ id }) => {
    const t = tasks.getTask(db, id);
    return {
      ...compactTask(t),
      description: t.description,
      estimate_note: t.estimate_note || undefined,
      plan: t.plan || undefined,
      planned_at: t.planned_at ?? undefined,
      sessions: t.sessions.map((b) => ({ ...b, pinned: b.pinned ? true : undefined })),
      files: t.files.map(fileInfo),
    };
  },
);

tool(
  'read_task_file',
  {
    title: 'Read a task file',
    description:
      'Returns an attached file: text files as text, images as an image. PDFs and office files cannot be passed through this tool: ' +
      'read PDFs with your own Read tool on the path from get_task if you have one, otherwise tell the user you could not read it.',
    inputSchema: { file_id: z.number().int() },
    annotations: { readOnlyHint: true },
  },
  ({ file_id }) => {
    const r = files.readTaskFile(db, file_id);
    const header = `${r.file.name} (${r.file.size} bytes, task ${r.file.task_id})`;
    if (r.kind === 'text') return { content: [{ type: 'text', text: `${header}${r.truncated ? ', truncated to the first 200,000 characters' : ''}\n\n${r.text}` }] };
    if (r.kind === 'image') return { content: [{ type: 'text', text: header }, { type: 'image', data: r.base64, mimeType: r.file.mime }] };
    const how = r.kind === 'pdf'
      ? `This is a PDF. Read it with your Read tool at ${r.file.path} if you have one. Otherwise ask the user to attach it to this chat.`
      : 'Compass cannot extract text from this file type. Ask the user what it contains, or to save it as PDF or text.';
    return { content: [{ type: 'text', text: `${header}\n${how}` }] };
  },
  { raw: true },
);

tool(
  'get_estimation_history',
  {
    title: 'Get estimation history',
    description:
      "Finished tasks with the user's estimate, Claude's estimate and how long they really took, newest first, plus medians. " +
      'Use it to calibrate new estimates: look for similar past tasks.',
    inputSchema: { limit: z.number().int().min(1).max(200).optional().describe('Default 30') },
    annotations: { readOnlyHint: true },
  },
  ({ limit }) => tasks.estimationHistory(db, { limit: limit ?? 30 }),
);

tool(
  'create_task',
  {
    title: 'Create task',
    description:
      'Adds a task. Use when the user mentions something they need to do, or to split a large task or a project into concrete steps. ' +
      'If the task belongs to an active project (the course code in its title, say), set project_id.',
    inputSchema: {
      title: z.string(),
      description: z.string().optional(),
      due_date: date('Due date').optional(),
      estimate_minutes: z.number().int().min(5).optional().describe("The user's own estimate, only if they gave one"),
      claude_estimate_minutes: z.number().int().min(5).optional().describe('Your estimate'),
      estimate_note: z.string().optional().describe('Why you estimated that'),
      priority: z.number().int().min(1).max(4).optional().describe('1 high, 2 medium (default), 3 low, 4 someday'),
      project_id: z.number().int().optional(),
    },
  },
  (args) => compactTask(tasks.createTask(db, args)),
);

tool(
  'update_task',
  {
    title: 'Update task',
    description:
      'Changes a task. Save your estimate in claude_estimate_minutes with a short estimate_note. Never change estimate_minutes (the user\'s own) ' +
      'unless they ask. Save the work plan in `plan`: numbered steps, each tagged with the session that covers it. ' +
      'Setting status "done" or "dropped" removes its future sessions. Pass due_date null to clear it.',
    inputSchema: {
      id: z.number().int(),
      title: z.string().optional(),
      description: z.string().optional(),
      due_date: z.string().nullable().optional().describe('YYYY-MM-DD, or null to clear'),
      estimate_minutes: z.number().int().min(5).nullable().optional().describe("The user's estimate. Only when they ask"),
      claude_estimate_minutes: z.number().int().min(5).nullable().optional(),
      estimate_note: z.string().optional(),
      actual_minutes: z.number().int().min(1).nullable().optional().describe('How long it really took, when the user tells you'),
      priority: z.number().int().min(1).max(4).optional(),
      status: z.enum(['open', 'done', 'dropped']).optional(),
      project_id: z.number().int().nullable().optional(),
      plan: z.string().optional().describe('The work plan, simple markdown'),
    },
  },
  ({ id, ...patch }) => compactTask(tasks.updateTask(db, id, patch)),
);

// ---------------- schedule ----------------

tool(
  'get_schedule',
  {
    title: 'Get schedule',
    description:
      'Everything on the calendar between two dates (inclusive): work sessions (kind "task"), one-off events (kind "event") and occurrences ' +
      'of recurring events (kind "recurring"). source "claude" means you scheduled it. pinned means the user placed or moved it: leave it alone. ' +
      'status is planned, done or skipped. `when` is the day and time written out ("Wed 16 Dec 18:00-19:00"): copy it when you tell ' +
      'the user about a day instead of working out weekdays yourself.',
    inputSchema: { start_date: date('First day'), end_date: date('Last day') },
    annotations: { readOnlyHint: true },
  },
  ({ start_date, end_date }) => {
    checkRange(start_date, end_date, CALENDAR_MAX_DAYS);
    return [...schedule.listBlocks(db, start_date, end_date).map(compactBlock), ...recurring.occurrences(db, start_date, end_date).map(compactOccurrence)]
      .sort((a, b) => a.start.localeCompare(b.start));
  },
);

tool(
  'find_free_slots',
  {
    title: 'Find free slots',
    description:
      'Open time per day: availability windows minus blocks and recurring events (padded by the buffer) minus time already past, ' +
      "plus each day's planned work minutes and remaining daily capacity. Schedule only inside these slots. Do not invent times. " +
      "Each day's `label` (\"Wed 16 Dec\") is the weekday to use when you mention it.",
    inputSchema: {
      start_date: date('First day').optional().describe('Default today'),
      end_date: date('Last day').optional().describe('Default 6 days after start'),
      min_minutes: z.number().int().min(5).optional().describe('Hide slots shorter than this. Default: min_session_minutes'),
    },
    annotations: { readOnlyHint: true },
  },
  ({ start_date, end_date, min_minutes }) => {
    const from = start_date ?? todayLocal();
    return schedule.findFreeSlots(db, from, end_date ?? addDays(from, 6), { minMinutes: min_minutes });
  },
);

tool(
  'schedule_sessions',
  {
    title: 'Schedule work sessions',
    description:
      'Puts work sessions on the calendar. All-or-nothing: if any session is in the past, outside availability, overlaps a block, a recurring ' +
      'event or another session in the same call, or names a missing/closed task, nothing is written and every problem is listed so you can fix ' +
      "and retry. Warnings (not errors) for sessions longer than max_session_minutes, past a task's due date, or over the daily cap. " +
      'Put what the session should accomplish in `notes`. The user can drag sessions around afterwards. Each created session has a `when` ' +
      'label: use it as written in your reply.',
    inputSchema: {
      sessions: z
        .array(
          z.object({
            task_id: z.number().int().optional().describe('Task this session works on. Omit only for a standalone block like "Weekly review"'),
            title: z.string().optional().describe("Defaults to the task's title"),
            start: dateTime('Start'),
            end: dateTime('End (same day)'),
            notes: z.string().optional().describe('What to accomplish in this session'),
          }),
        )
        .min(1)
        .max(100),
      allow_outside_availability: z.boolean().optional().describe('Only when the user explicitly asked for a time outside their availability'),
    },
  },
  ({ sessions, allow_outside_availability }) => {
    const { created, warnings } = schedule.scheduleSessions(db, sessions, { allowOutsideAvailability: allow_outside_availability });
    return { created: created.map(compactBlock), warnings };
  },
);

tool(
  'add_event',
  {
    title: 'Add one-off event',
    description:
      'Adds a one-time fixed commitment (appointment, trip) that blocks time. For anything that repeats, use add_recurring_event instead.',
    inputSchema: { title: z.string(), start: dateTime('Start'), end: dateTime('End'), notes: z.string().optional() },
  },
  (args) => compactBlock(schedule.createBlock(db, { ...args, kind: 'event' }, { source: 'claude' })),
);

tool(
  'update_block',
  {
    title: 'Update or move a block',
    description:
      'Moves a session or event (re-checked against availability, overlaps and recurring events), edits its notes, or records what happened: ' +
      'status "done" or "skipped". Skipping frees that time back to the task. Pinned blocks were placed by the user: moving one needs ' +
      'confirmed_by_user=true, only after the user agreed.',
    inputSchema: {
      id: z.number().int(),
      start: dateTime('New start').optional(),
      end: dateTime('New end').optional(),
      title: z.string().optional(),
      notes: z.string().optional(),
      status: z.enum(['planned', 'done', 'skipped']).optional(),
      allow_outside_availability: z.boolean().optional(),
      confirmed_by_user: z.boolean().optional(),
    },
  },
  ({ id, allow_outside_availability, confirmed_by_user, ...patch }) =>
    compactBlock(
      schedule.updateBlock(db, id, patch, { strict: true, allowOutsideAvailability: allow_outside_availability, overridePin: !!confirmed_by_user }),
    ),
);

tool(
  'remove_blocks',
  {
    title: 'Remove blocks',
    description:
      'Deletes calendar blocks. Either pass `ids`, or a date range to clear planned work sessions that have not started yet, so you can replan. ' +
      'A range clear only touches sessions you created unless only_claude is false, and never touches events, done sessions or pinned sessions. ' +
      'Pinned ids are kept unless confirmed_by_user is true.',
    inputSchema: {
      ids: z.array(z.number().int()).optional(),
      start_date: date('Range start').optional(),
      end_date: date('Range end').optional(),
      only_claude: z.boolean().optional().describe('Default true'),
      confirmed_by_user: z.boolean().optional(),
    },
    annotations: { destructiveHint: true },
  },
  ({ ids, start_date, end_date, only_claude, confirmed_by_user }) =>
    schedule.removeBlocks(db, { ids, from: start_date, to: end_date, onlyClaude: only_claude !== false, allowPinned: !!confirmed_by_user }),
);

tool(
  'list_recurring_events',
  {
    title: 'List recurring events',
    description: 'Repeating blocked-out time (work, classes, gym) with their rules in plain English.',
    inputSchema: {},
    annotations: { readOnlyHint: true },
  },
  () => recurring.listRecurring(db),
);

tool(
  'add_recurring_event',
  {
    title: 'Add recurring event',
    description:
      'Blocks out time that repeats, when the user asks. freq daily, weekly (give weekdays) or monthly (give month_day, or month_week 1-4/-1 ' +
      'plus month_weekday for "the last Friday"). interval 2 means every other day/week/month. Times are HH:MM on the same day.',
    inputSchema: {
      title: z.string(),
      freq: z.enum(['daily', 'weekly', 'monthly']),
      start_time: z.string().describe('HH:MM'),
      end_time: z.string().describe('HH:MM'),
      weekdays: z.array(z.enum(['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'])).optional(),
      month_day: z.number().int().min(1).max(31).optional(),
      month_week: z.number().int().optional().describe('1-4, or -1 for the last one'),
      month_weekday: z.enum(['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat']).optional(),
      interval: z.number().int().min(1).max(52).optional(),
      start_date: date('First day it applies').optional().describe('Default today'),
      end_date: date('Last day it applies').optional(),
      notes: z.string().optional(),
    },
  },
  (args) => recurring.createRecurring(db, args),
);

tool(
  'skip_recurring_occurrence',
  {
    title: 'Skip one occurrence',
    description: 'Frees a single date of a recurring event (a holiday, a cancelled class) without changing the rule.',
    inputSchema: { recurring_id: z.number().int(), date: date('The date to skip'), restore: z.boolean().optional() },
  },
  ({ recurring_id, date: day, restore }) => recurring.skipOccurrence(db, recurring_id, day, { restore }),
);

// ---------------- projects ----------------

tool(
  'list_projects',
  {
    title: 'List projects',
    description:
      'Projects group the user\'s tasks by what they belong to: a course, a club, an application, a personal effort. Some have a target_date, ' +
      'some never finish. Each has a description, linked task counts, time invested through linked tasks, check-in count and the last ' +
      'check-in date. progress is set only when there is a measure or linked tasks.',
    inputSchema: { status: z.enum(['active', 'completed', 'archived', 'all']).optional().describe('Default "active"') },
    annotations: { readOnlyHint: true },
  },
  ({ status }) => projects.listProjects(db, { status: status ?? 'active' }),
);

tool(
  'get_project',
  {
    title: 'Get project',
    description: 'One project with its linked tasks and recent check-in notes (how the user says it is going).',
    inputSchema: { id: z.number().int() },
    annotations: { readOnlyHint: true },
  },
  ({ id }) => projects.getProject(db, id),
);

tool(
  'create_project',
  {
    title: 'Create project',
    description:
      'Adds a project, such as a course, a club or an application. A measure (target_value and unit) is optional: only for projects with a ' +
      'natural number, like saving 2000 USD. Create one only when the user asks or agrees.',
    inputSchema: {
      title: z.string(),
      description: z.string().optional().describe('What it means and what progress looks like'),
      target_value: z.number().optional(),
      unit: z.string().optional(),
      target_date: date('Target date').optional(),
    },
  },
  (args) => projects.createProject(db, args),
);

tool(
  'update_project',
  {
    title: 'Update project',
    description: 'Edits a project, logs a measure (add or set), or changes its status (completed when the user says it is finished).',
    inputSchema: {
      project_id: z.number().int(),
      title: z.string().optional(),
      description: z.string().optional(),
      target_date: z.string().nullable().optional(),
      add: z.number().optional().describe('Add to the measured value'),
      set: z.number().optional().describe('Set the measured value'),
      status: z.enum(['active', 'completed', 'archived']).optional(),
    },
  },
  ({ project_id, add, set, ...patch }) => {
    let project = null;
    if (add !== undefined || set !== undefined) project = projects.logProjectProgress(db, project_id, { add, set });
    if (Object.values(patch).some((v) => v !== undefined)) project = projects.updateProject(db, project_id, patch);
    if (!project) throw new UserError('nothing to update');
    return project;
  },
);

tool(
  'add_project_checkin',
  {
    title: 'Add project check-in',
    description: 'Records a dated note on how a project is going, in the user\'s words. Use it when the user reflects on a project.',
    inputSchema: { project_id: z.number().int(), note: z.string(), date: date('Date').optional().describe('Default today') },
  },
  ({ project_id, note, date: day }) => projects.addCheckin(db, project_id, { note, date: day }),
);

// ---------------- budget ----------------

const budgetView = (month) => {
  const { daily, ...summary } = budget.budgetSummary(db, month ?? currentMonth());
  return summary;
};

tool(
  'get_budget_summary',
  {
    title: 'Get budget summary',
    description:
      "One month: the user's budget profile (location, monthly income, household, notes), the plan (income, fixed bills, estimated variable " +
      'spending, leftover), and per category: fixed bills, the estimate and its reasoning, actual ledger spending and what remains. ' +
      'Category estimates cover spending beyond fixed bills. Amounts are in cents (divide by 100).',
    inputSchema: { month: z.string().optional().describe('YYYY-MM, default this month') },
    annotations: { readOnlyHint: true },
  },
  ({ month }) => budgetView(month),
);

tool(
  'set_budget_estimates',
  {
    title: 'Save budget estimates',
    description:
      'Saves expected monthly spending per category, beyond fixed bills, each with a short note saying what it assumes. ' +
      'Missing categories are created. Use 0 for a category that does not apply. Amounts are in the user\'s currency (not cents).',
    inputSchema: {
      estimates: z
        .array(z.object({ category: z.string(), amount: z.union([z.number(), z.string()]), note: z.string().optional() }))
        .min(1)
        .max(60),
    },
  },
  ({ estimates }) => {
    budget.setEstimates(db, estimates, { source: 'claude' });
    return budgetView();
  },
);

tool(
  'update_budget_profile',
  {
    title: 'Update budget profile',
    description: 'Changes the inputs for budget estimates when the user tells you: location, monthly take-home income, household, notes.',
    inputSchema: {
      location: z.string().optional(),
      monthly_income: z.union([z.number(), z.string()]).optional().describe("Take-home pay per month, in the user's currency"),
      household: z.string().optional(),
      notes: z.string().optional(),
    },
  },
  (args) => updateSettings(db, { budget_profile: Object.fromEntries(Object.entries(args).filter(([, v]) => v !== undefined)) }).budget_profile,
);

tool(
  'get_spending_history',
  {
    title: 'Get spending history',
    description: 'Actual spending per category for the months before a given month (default: the 3 months before this one).',
    inputSchema: { months: z.number().int().min(1).max(24).optional(), before: z.string().optional().describe('YYYY-MM') },
    annotations: { readOnlyHint: true },
  },
  ({ months, before }) => budget.spendingHistory(db, { months: months ?? 3, before: before ?? currentMonth() }),
);

tool(
  'list_transactions',
  {
    title: 'List ledger entries',
    description: 'The ledger of actual income and spending for a month. Filter to uncategorized entries, one category, or a text search.',
    inputSchema: {
      month: z.string().optional().describe('YYYY-MM, default this month'),
      uncategorized: z.boolean().optional(),
      category: z.string().optional(),
      search: z.string().optional(),
    },
    annotations: { readOnlyHint: true },
  },
  ({ month, uncategorized, category, search }) =>
    budget.listTransactions(db, month ?? currentMonth(), { uncategorized, category, search }).map((x) => ({
      id: x.id, date: x.date, kind: x.kind, amount_cents: x.amount_cents, description: x.description,
      category: x.category_name ?? null, bill: x.bill_name ?? undefined,
    })),
);

tool(
  'categorize_transactions',
  {
    title: 'Categorize ledger entries',
    description: 'Sets the category on many ledger entries at once (all-or-nothing). Categories are matched by name.',
    inputSchema: { items: z.array(z.object({ id: z.number().int(), category: z.string() })).min(1).max(500) },
  },
  ({ items }) => budget.categorizeTransactions(db, items),
);

tool(
  'add_transaction',
  {
    title: 'Log a transaction',
    description:
      'Records money spent or received in the ledger. Category is matched by name (case-insensitive) and may be left out.',
    inputSchema: {
      amount: money,
      kind: z.enum(['expense', 'income']).optional().describe("Default: the category's kind, else expense"),
      category: z.string().optional(),
      date: date('Date').optional().describe('Default today'),
      description: z.string().optional(),
    },
  },
  (args) => budget.addTransaction(db, args),
);

// ---------------- map of the user ----------------
// Notes Claude keeps about the user in a folder of their Obsidian vault. The
// tools stay inside that folder, and every change is recorded so the user can
// see it and undo it in Compass. Only the app can choose the folder.

const notePath = z.string().describe('Path inside the map folder, like "Energy.md" or "Work/Focus.md" (at most 2 folders deep)');
const reason = z.string().describe('One short sentence, shown to the user next to the change');

tool(
  'list_map_notes',
  {
    title: 'List map notes',
    description:
      'Every note in the map of the user, with its one-line description, last change and size. get_planner_context already ' +
      'includes this list, so call it again only after changes.',
    inputSchema: {},
    annotations: { readOnlyHint: true },
  },
  () => map.listNotes(db),
);

tool(
  'read_map_notes',
  {
    title: 'Read map notes',
    description: 'Up to 20 map notes in full. Each comes with a version, which rewrite_map_note needs.',
    inputSchema: { paths: z.array(z.string()).min(1).max(20) },
    annotations: { readOnlyHint: true },
  },
  ({ paths }) => map.readNotes(db, paths),
);

tool(
  'search_map',
  {
    title: 'Search the map',
    description: 'Finds map notes that contain every word of the query (in the text or the note name), with matching lines.',
    inputSchema: { query: z.string() },
    annotations: { readOnlyHint: true },
  },
  ({ query }) => map.searchNotes(db, query),
);

tool(
  'create_map_note',
  {
    title: 'Create a map note',
    description: 'Adds a new note to the map. Fails if the note exists. Start it with a description property.',
    inputSchema: { path: notePath, content: z.string(), reason },
  },
  (args) => map.createNote(db, args),
);

tool(
  'append_to_map_note',
  {
    title: 'Add to a map note',
    description: 'Adds text to the end of a map note, on a new line.',
    inputSchema: { path: notePath, text: z.string(), reason },
  },
  (args) => map.appendToNote(db, args),
);

tool(
  'replace_in_map_note',
  {
    title: 'Edit a map note',
    description:
      'Replaces old_text with new_text in a map note. old_text must appear exactly once, copied from the note. ' +
      'An empty new_text removes old_text.',
    inputSchema: { path: notePath, old_text: z.string(), new_text: z.string(), reason },
  },
  (args) => map.replaceInNote(db, args),
);

tool(
  'rewrite_map_note',
  {
    title: 'Rewrite a map note',
    description:
      'Replaces a whole map note. Pass the version from read_map_notes: if the user edited the note since, this fails so ' +
      'their edit is not lost. For small changes use replace_in_map_note.',
    inputSchema: { path: notePath, content: z.string(), version: z.string(), reason },
  },
  (args) => map.rewriteNote(db, args),
);

tool(
  'delete_map_note',
  {
    title: 'Delete a map note',
    description: 'Removes a map note. The user can undo it in Compass. Other notes that link to it keep a dead link, so update them.',
    inputSchema: { path: notePath, reason },
    annotations: { destructiveHint: true },
  },
  (args) => map.deleteNote(db, args),
);

// ---------------- prompts ----------------

const promptArg = (desc) => z.string().optional().describe(desc);

server.registerPrompt(
  'plan_task',
  {
    title: 'Plan one task',
    description: 'Read a task (description, files, due date), estimate it, build a work plan and put the sessions on the calendar.',
    argsSchema: { task_id: z.string().describe('The task id') },
  },
  ({ task_id }) => userPrompt(planTaskPrompt(task_id)),
);

server.registerPrompt(
  'plan_my_tasks',
  {
    title: 'Plan all my tasks',
    description: 'Plan every task that still needs time, across the next days.',
    argsSchema: { days: promptArg('How many days ahead to plan (default 7)'), focus: promptArg('Anything to emphasize') },
  },
  ({ days, focus }) => userPrompt(planPrompt({ days, focus })),
);

server.registerPrompt(
  'weekly_review',
  { title: 'Weekly review', description: 'Review the past week (sessions, estimates, projects, budget) and set up the next one.', argsSchema: {} },
  () => userPrompt(weeklyReviewPrompt()),
);

server.registerPrompt(
  'reschedule_missed',
  { title: 'Reschedule missed sessions', description: 'Confirm which past sessions happened and reschedule the rest.', argsSchema: {} },
  () => userPrompt(reschedulePrompt()),
);

server.registerPrompt(
  'estimate_budget',
  { title: 'Estimate my budget', description: 'Estimate monthly variable expenses from your profile, fixed bills and past spending.', argsSchema: {} },
  () => userPrompt(estimateBudgetPrompt()),
);

server.registerPrompt(
  'review_ledger',
  {
    title: 'Sort my ledger',
    description: 'Categorize ledger entries and compare actual spending to the estimates.',
    argsSchema: { month: promptArg('YYYY-MM, default this month') },
  },
  ({ month }) => userPrompt(reviewLedgerPrompt({ month })),
);

server.registerPrompt(
  'project_next_steps',
  { title: 'Next steps for a project', description: 'Suggest concrete tasks that move a project forward.', argsSchema: { project_id: z.string() } },
  ({ project_id }) => userPrompt(projectStepsPrompt(project_id)),
);

server.registerPrompt(
  'get_to_know_me',
  { title: 'Get to know me', description: 'Claude asks you questions one at a time and keeps the answers in your map.', argsSchema: {} },
  () => userPrompt(mapInterviewPrompt()),
);

server.registerPrompt(
  'tidy_my_map',
  { title: 'Tidy my map', description: 'Merge, correct and link the notes in your map.', argsSchema: {} },
  () => userPrompt(mapTidyPrompt()),
);

await server.connect(new StdioServerTransport());
console.error(`[compass] MCP server ready, data file: ${db.file}`);
