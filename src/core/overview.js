// Cross-cutting read models: the month calendar, the month summary strip, and
// the context Claude reads before it plans.

import { breaksBetween } from './breaks.js';
import { budgetSummary, listBills } from './budget.js';
import { listProjects } from './projects.js';
import { describeRule, listRecurring, occurrences } from './recurring.js';
import { listBlocks, unconfirmedSessions } from './schedule.js';
import { getSettings } from './settings.js';
import { estimationHistory, listTasks } from './tasks.js';
import { addDays, checkRange, dayLabel, monthBounds, nowLocal, parseMonth, timeZoneName, todayLocal, weekdayKey } from './time.js';
import { mapContext } from './map.js';

/** A year and a bit. The month view asks for six weeks. Longer ranges only make huge answers. */
export const CALENDAR_MAX_DAYS = 400;

/** Everything the calendar grid needs for the days [from, to]. */
export function getCalendar(db, from, to, { clock } = {}) {
  const [f, t] = checkRange(from, to, CALENDAR_MAX_DAYS, { fromField: 'start', toField: 'end' });
  const blocks = listBlocks(db, f, t);
  const tasksDue = db
    .prepare(
      `SELECT t.id, t.title, t.due_date, t.due_time, t.status, t.priority, t.project_id, p.title AS project_title
       FROM tasks t LEFT JOIN projects p ON p.id = t.project_id
       WHERE t.due_date BETWEEN ? AND ? AND t.status != 'dropped' ORDER BY t.due_date, t.priority`,
    )
    .all(f, t);
  const projects = db
    .prepare(`SELECT id, title, target_date, status, image FROM projects WHERE target_date BETWEEN ? AND ? AND status != 'archived'`)
    .all(f, t);

  // Bills and spending, for every month the range touches.
  const bills = [];
  const spending = {};
  for (let m = f.slice(0, 7); m <= t.slice(0, 7); m = addDays(`${m}-01`, 32).slice(0, 7)) {
    for (const b of listBills(db, m)) if (b.due_date >= f && b.due_date <= t) bills.push(b);
    Object.assign(spending, budgetSummary(db, m).daily);
  }
  const recurring = occurrences(db, f, t);
  return { start: f, end: t, today: todayLocal(clock), now: nowLocal(clock), blocks, recurring, breaks: breaksBetween(db, f, t), tasks_due: tasksDue, projects, bills, spending };
}

/** Headline numbers for a month. */
export function monthSummary(db, month, { clock } = {}) {
  parseMonth(month);
  const { first, last } = monthBounds(month);
  const next = `${addDays(last, 1)}T00:00`;
  const tasks = db
    .prepare(
      `SELECT
         SUM(CASE WHEN due_date BETWEEN :first AND :last AND status != 'dropped' THEN 1 ELSE 0 END) AS due,
         SUM(CASE WHEN due_date BETWEEN :first AND :last AND status = 'done' THEN 1 ELSE 0 END) AS due_done,
         SUM(CASE WHEN completed_at >= :first AND completed_at < :next AND status = 'done' THEN 1 ELSE 0 END) AS completed,
         SUM(CASE WHEN status = 'open' AND due_date < :today THEN 1 ELSE 0 END) AS overdue
       FROM tasks`,
    )
    .get({ first, last, next, today: todayLocal(clock) });
  const time = db
    .prepare(
      `SELECT
         COALESCE(SUM(CASE WHEN status != 'skipped' THEN CAST(ROUND((julianday(end_at) - julianday(start_at)) * 1440) AS INTEGER) END), 0) AS planned,
         COALESCE(SUM(CASE WHEN status = 'done' THEN CAST(ROUND((julianday(end_at) - julianday(start_at)) * 1440) AS INTEGER) END), 0) AS done
       FROM blocks WHERE kind = 'task' AND start_at >= ? AND start_at < ?`,
    )
    .get(`${first}T00:00`, next);
  const budget = budgetSummary(db, month);
  const projects = listProjects(db, { status: 'active' });
  return {
    month,
    tasks: {
      due: tasks.due ?? 0,
      due_done: tasks.due_done ?? 0,
      completed: tasks.completed ?? 0,
      overdue: tasks.overdue ?? 0,
    },
    time: { planned_minutes: time.planned, done_minutes: time.done },
    budget: {
      currency: budget.currency,
      planned_spending_cents: budget.plan.fixed_cents + budget.plan.estimated_cents,
      actual_spending_cents: budget.actual.expense_cents,
      planned_income_cents: budget.plan.income_cents,
      leftover_planned_cents: budget.plan.leftover_cents,
      bills_unpaid_cents: budget.bills_unpaid_cents,
      uncategorized_count: budget.actual.uncategorized_count,
    },
    projects: {
      active: projects.length,
      invested_minutes_this_month: projects.reduce((sum, g) => sum + (g.invested_minutes_this_month ?? 0), 0),
    },
  };
}

/** What Claude should know before planning. */
export function plannerContext(db, { clock } = {}) {
  const settings = getSettings(db);
  const today = todayLocal(clock);
  const open = listTasks(db, { status: 'open', clock });
  const upcoming = listBlocks(db, today, addDays(today, 6), { includeSkipped: false }).filter(
    (b) => b.kind === 'task' && b.status === 'planned' && b.start >= nowLocal(clock),
  );
  return {
    now: nowLocal(clock),
    today,
    today_label: dayLabel(today),
    weekday: weekdayKey(today),
    time_zone: timeZoneName(),
    availability: settings.availability,
    planning: settings.planning,
    recurring_events: listRecurring(db).map((r) => ({ id: r.id, title: r.title, when: describeRule(r), until: r.end_date, stops_during_breaks: r.pauses ? true : undefined })),
    breaks: breaksBetween(db, today, addDays(today, 180)).map(({ title, start_date, end_date }) => ({ title, start_date, end_date })),
    estimation_track_record: estimationHistory(db, { limit: 30 }).summary,
    tasks: {
      open: open.length,
      needing_scheduling: open.filter((t) => t.needs_scheduling).length,
      without_estimate: open.filter((t) => t.effective_estimate_minutes == null).length,
      overdue: open.filter((t) => t.due_date && t.due_date < today).map((t) => ({ id: t.id, title: t.title, due_date: t.due_date })),
    },
    sessions_next_7_days: upcoming.length,
    unconfirmed_past_sessions: unconfirmedSessions(db, { clock, limit: 10 }).map((b) => ({
      id: b.id, title: b.title, task_id: b.task_id, start: b.start, end: b.end,
    })),
    active_projects: listProjects(db, { status: 'active' }).map((g) => ({
      id: g.id, title: g.title, target_date: g.target_date, progress: g.progress, invested_minutes: g.invested_minutes,
    })),
    map_of_user: mapContext(db),
    notes_for_claude: [
      'All times are local wall-clock times in the format YYYY-MM-DDTHH:MM.',
      'Priority: 1 = high, 2 = medium, 3 = low, 4 = someday.',
      'Unconfirmed past sessions were planned but never marked done or skipped. Ask the user about them before replanning those tasks.',
      'Recurring events already block their time: find_free_slots and schedule_sessions account for them. Those with stops_during_breaks do not happen during `breaks`.',
      'Pinned sessions were placed by the user. Do not move or remove them without asking.',
      "due_time is the hour something is due on its due_date. Without one it is due by the end of that day. Tasks with from_canvas come from the user's school: the date is the teacher's, so do not change it.",
      "A task's effective estimate is Claude's estimate if set, else the user's. Never overwrite the user's estimate_minutes: set claude_estimate_minutes and estimate_note instead.",
      'map_of_user lists the notes Claude keeps about the user (the map). Read the ones that bear on the request with read_map_notes before planning. The server instructions say how to keep it.',
    ],
  };
}
