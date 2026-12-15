#!/usr/bin/env node
// Planager MCP server. Claude Desktop starts this process and talks to it over
// stdin/stdout. It reads and writes the same database as the web app, so
// anything Claude schedules shows up in the app within a few seconds.
//
// Never write to stdout here except through the MCP transport: use console.error.

import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import * as budget from './core/budget.js';
import { UserError } from './core/errors.js';
import * as goals from './core/goals.js';
import { plannerContext } from './core/overview.js';
import * as schedule from './core/schedule.js';
import * as tasks from './core/tasks.js';
import { addDays, currentMonth, todayLocal } from './core/time.js';
import { openDb } from './db.js';

const db = openDb();
const server = new McpServer({ name: 'planager', version: '0.1.0' });

const ok = (data) => ({ content: [{ type: 'text', text: JSON.stringify(data, null, 2) }] });
const fail = (message) => ({ isError: true, content: [{ type: 'text', text: message }] });

function tool(name, config, fn) {
  server.registerTool(name, config, async (args) => {
    try {
      return ok(await fn(args ?? {}));
    } catch (err) {
      if (err instanceof UserError) return fail(err.message);
      console.error(`[planager] ${name} failed:`, err);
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
  notes: t.notes || undefined,
  due_date: t.due_date,
  priority: t.priority,
  priority_label: t.priority_label,
  status: t.status,
  estimate_minutes: t.estimate_minutes,
  scheduled_minutes: t.scheduled_minutes,
  done_minutes: t.done_minutes,
  remaining_minutes: t.remaining_minutes,
  needs_scheduling: t.needs_scheduling,
  next_session: t.next_session,
  unconfirmed_sessions: t.unconfirmed_sessions || undefined,
  goal: t.goal_id ? { id: t.goal_id, title: t.goal_title } : undefined,
  plan: t.plan || undefined,
});

const compactBlock = (b) => ({
  id: b.id,
  kind: b.kind,
  title: b.title,
  start: b.start,
  end: b.end,
  minutes: b.minutes,
  status: b.status,
  source: b.source,
  task_id: b.task_id ?? undefined,
  task_due_date: b.task_due_date ?? undefined,
  notes: b.notes || undefined,
});

// ---------------- context ----------------

tool(
  'get_planner_context',
  {
    title: 'Get planner context',
    description:
      "Start here. Returns the current local date/time, the user's weekly availability windows (when work sessions may be scheduled), " +
      'planning preferences (max/min session length, buffer between blocks, daily cap, free-text preferences), task counts, overdue tasks, ' +
      'past sessions that were never confirmed, and active goals.',
    inputSchema: {},
    annotations: { readOnlyHint: true },
  },
  () => plannerContext(db),
);

// ---------------- tasks ----------------

tool(
  'list_tasks',
  {
    title: 'List tasks',
    description:
      'Lists tasks with scheduling info: estimate_minutes, scheduled_minutes (planned + done sessions), remaining_minutes ' +
      '(estimate minus scheduled), needs_scheduling, next_session, and any saved plan. Sorted by due date, then priority.',
    inputSchema: {
      status: z.enum(['open', 'done', 'dropped', 'all']).optional().describe('Default "open"'),
      unscheduled_only: z.boolean().optional().describe('Only open tasks that still need time on the calendar'),
      due_before: date('Only tasks due on or before this date').optional(),
      goal_id: z.number().int().optional(),
    },
    annotations: { readOnlyHint: true },
  },
  ({ status, unscheduled_only, due_before, goal_id }) =>
    tasks.listTasks(db, { status, unscheduledOnly: unscheduled_only, dueBefore: due_before, goalId: goal_id }).map(compactTask),
);

tool(
  'create_task',
  {
    title: 'Create task',
    description:
      'Adds a task. Use when the user mentions something they need to do, or to split a large task into concrete subtasks ' +
      '(link them to the same goal, and mark the original dropped or keep it as the umbrella, whichever the user prefers).',
    inputSchema: {
      title: z.string(),
      notes: z.string().optional(),
      due_date: date('Due date').optional(),
      estimate_minutes: z.number().int().min(5).optional().describe('Total effort in minutes'),
      priority: z.number().int().min(1).max(4).optional().describe('1 high, 2 medium (default), 3 low, 4 someday'),
      goal_id: z.number().int().optional(),
    },
  },
  (args) => compactTask(tasks.createTask(db, args)),
);

tool(
  'update_task',
  {
    title: 'Update task',
    description:
      'Changes a task. Use `plan` to save the plan of attack: concrete steps and what each scheduled session should cover. ' +
      'Set estimate_minutes when a task has none (estimate it yourself and say so). Setting status "done" or "dropped" removes its future sessions. ' +
      'Pass due_date null to clear it.',
    inputSchema: {
      id: z.number().int(),
      title: z.string().optional(),
      notes: z.string().optional(),
      due_date: z.string().nullable().optional().describe('YYYY-MM-DD, or null to clear'),
      estimate_minutes: z.number().int().min(5).nullable().optional(),
      priority: z.number().int().min(1).max(4).optional(),
      status: z.enum(['open', 'done', 'dropped']).optional(),
      goal_id: z.number().int().nullable().optional(),
      plan: z.string().optional().describe('Plan of attack, plain text or simple markdown'),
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
      'Returns everything on the calendar between two dates (inclusive): work sessions (kind "task") and fixed events (kind "event"). ' +
      'source "claude" means you scheduled it. status is planned, done or skipped.',
    inputSchema: { start_date: date('First day'), end_date: date('Last day') },
    annotations: { readOnlyHint: true },
  },
  ({ start_date, end_date }) => schedule.listBlocks(db, start_date, end_date).map(compactBlock),
);

tool(
  'find_free_slots',
  {
    title: 'Find free slots',
    description:
      'Computes open time per day: the availability windows minus existing blocks (padded by the buffer) minus time already past. ' +
      'Also returns each day\'s planned work minutes and remaining daily capacity. Use these slots when scheduling. Do not invent times.',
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
      'Puts work sessions on the calendar. All-or-nothing: if any session is in the past, outside availability, overlaps an existing ' +
      'block or another session in the same call, or names a missing/closed task, nothing is written and every problem is listed so you can fix them and retry. ' +
      'Returns warnings (not errors) for sessions longer than max_session_minutes, past a task\'s due date, or over the daily cap. ' +
      'Put what the session should accomplish in `notes`.',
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
      allow_outside_availability: z
        .boolean()
        .optional()
        .describe('Only when the user explicitly asked for a time outside their availability'),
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
    title: 'Add event',
    description:
      'Adds a fixed commitment (appointment, class, travel) that blocks time so nothing gets scheduled over it. ' +
      "If you can see the user's calendar through another connector, use this to copy in conflicts before planning.",
    inputSchema: {
      title: z.string(),
      start: dateTime('Start'),
      end: dateTime('End'),
      notes: z.string().optional(),
    },
  },
  (args) => compactBlock(schedule.createBlock(db, { ...args, kind: 'event' }, { source: 'claude' })),
);

tool(
  'update_block',
  {
    title: 'Update or move a block',
    description:
      'Moves a session/event (new start/end, re-checked against availability and overlaps), edits its notes, ' +
      'or records what happened: status "done" or "skipped". Skipping frees that time back to the task so it can be rescheduled.',
    inputSchema: {
      id: z.number().int(),
      start: dateTime('New start').optional(),
      end: dateTime('New end').optional(),
      title: z.string().optional(),
      notes: z.string().optional(),
      status: z.enum(['planned', 'done', 'skipped']).optional(),
      allow_outside_availability: z.boolean().optional(),
    },
  },
  ({ id, allow_outside_availability, ...patch }) =>
    compactBlock(schedule.updateBlock(db, id, patch, { strict: true, allowOutsideAvailability: allow_outside_availability })),
);

tool(
  'remove_blocks',
  {
    title: 'Remove blocks',
    description:
      'Deletes calendar blocks. Either pass `ids`, or a date range to clear planned work sessions that have not started yet, so you can replan. ' +
      'A range clear only touches sessions you (Claude) created unless only_claude is false. Events are never removed by a range clear.',
    inputSchema: {
      ids: z.array(z.number().int()).optional(),
      start_date: date('Range start').optional(),
      end_date: date('Range end').optional(),
      only_claude: z.boolean().optional().describe('Default true'),
    },
    annotations: { destructiveHint: true },
  },
  ({ ids, start_date, end_date, only_claude }) =>
    schedule.removeBlocks(db, { ids, from: start_date, to: end_date, onlyClaude: only_claude !== false }),
);

// ---------------- goals ----------------

tool(
  'list_goals',
  {
    title: 'List goals',
    description: 'Goals with progress (0 to 1). "tasks" goals progress as linked tasks are done; "numeric" goals track a number toward a target.',
    inputSchema: { status: z.enum(['active', 'completed', 'archived', 'all']).optional().describe('Default "active"') },
    annotations: { readOnlyHint: true },
  },
  ({ status }) => goals.listGoals(db, { status: status ?? 'active' }),
);

tool(
  'create_goal',
  {
    title: 'Create goal',
    description: 'Adds a goal. Use kind "numeric" with target_value and unit for measurable goals (e.g. save 2000 USD, run 100 miles).',
    inputSchema: {
      title: z.string(),
      description: z.string().optional(),
      kind: z.enum(['tasks', 'numeric']).optional(),
      target_value: z.number().optional(),
      unit: z.string().optional(),
      target_date: date('Target date').optional(),
    },
  },
  (args) => goals.createGoal(db, args),
);

tool(
  'update_goal_progress',
  {
    title: 'Update goal progress',
    description: 'For a numeric goal: add to its current value or set it. Set status to mark a goal completed or archived.',
    inputSchema: {
      goal_id: z.number().int(),
      add: z.number().optional(),
      set: z.number().optional(),
      status: z.enum(['active', 'completed', 'archived']).optional(),
    },
  },
  ({ goal_id, add, set, status }) => {
    let goal = null;
    if (add !== undefined || set !== undefined) goal = goals.logGoalProgress(db, goal_id, { add, set });
    if (status) goal = goals.updateGoal(db, goal_id, { status });
    if (!goal) throw new UserError('give add, set, or status');
    return goal;
  },
);

// ---------------- budget ----------------

tool(
  'get_budget_summary',
  {
    title: 'Get budget summary',
    description:
      'Income, spending, per-category limits and remaining amounts, and recurring bills (paid or not) for a month. ' +
      'Amounts are in cents (divide by 100).',
    inputSchema: { month: z.string().optional().describe('YYYY-MM, default this month') },
    annotations: { readOnlyHint: true },
  },
  ({ month }) => {
    const { daily, ...summary } = budget.budgetSummary(db, month ?? currentMonth());
    return summary;
  },
);

tool(
  'add_transaction',
  {
    title: 'Log a transaction',
    description:
      'Records money spent or received. Category is matched by name (case-insensitive). An unknown name returns the list of valid ones.',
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

// ---------------- prompts ----------------

server.registerPrompt(
  'plan_my_tasks',
  {
    title: 'Plan my tasks',
    description: 'Build a plan of attack for open tasks and schedule work sessions into free time.',
    argsSchema: {
      days: z.string().optional().describe('How many days ahead to plan (default 7)'),
      focus: z.string().optional().describe('Anything to emphasize, e.g. "finish the grant application first"'),
    },
  },
  ({ days, focus }) => {
    const horizon = Math.min(Math.max(parseInt(days ?? '7', 10) || 7, 1), 31);
    return {
      messages: [
        {
          role: 'user',
          content: {
            type: 'text',
            text: `Plan my work in Planager for the next ${horizon} days.${focus ? `\nFocus: ${focus}` : ''}

1. Call get_planner_context. If there are unconfirmed past sessions, ask me which happened (update_block done/skipped) before planning those tasks.
2. Call list_tasks with unscheduled_only=true. For any task without an estimate, estimate it, save it with update_task, and tell me your estimate.
3. If you can see my real calendar through another connector, copy conflicts in the window into Planager with add_event.
4. Call find_free_slots for today through ${horizon - 1} days from today.
5. Decide the order: anything due inside the window must be fully scheduled before its due date, then higher priority, then tasks linked to goals with near target dates. Respect my planning preferences.
6. Split work into sessions no longer than max_session_minutes and no shorter than min_session_minutes, spread across days rather than crammed, and stay within each day's remaining capacity. Use only the free slots you were given.
7. For each task you schedule, save a short plan of attack with update_task(plan=...): the concrete steps and which session covers which step.
8. Write the sessions with one schedule_sessions call (each session's notes say what to get done). If it reports errors, fix them and retry.
9. Finish with a table of the schedule (day, time, task, goal), then list anything that did not fit and why, with the trade-off you recommend.`,
          },
        },
      ],
    };
  },
);

server.registerPrompt(
  'weekly_review',
  {
    title: 'Weekly review',
    description: 'Review the past week (sessions, tasks, goals, budget) and set up the next one.',
    argsSchema: {},
  },
  () => ({
    messages: [
      {
        role: 'user',
        content: {
          type: 'text',
          text: `Run my weekly review in Planager.

1. get_planner_context, then get_schedule for the past 7 days. Ask me about any unconfirmed sessions and record the answers.
2. Summarize: sessions done vs skipped, tasks completed, tasks that slipped, and how my time estimates compared to reality.
3. list_goals: which goals moved, which stalled, and one concrete next action for each stalled goal (offer to create it as a task).
4. get_budget_summary for this month: spending vs limits, unpaid bills coming up, anything over budget.
5. Then offer to plan next week (the plan_my_tasks steps). Be direct about overcommitment: if I planned more than I completed, say so and plan less.`,
        },
      },
    ],
  }),
);

await server.connect(new StdioServerTransport());
console.error(`[planager] MCP server ready, data file: ${db.file}`);
