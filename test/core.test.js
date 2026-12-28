import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it } from 'node:test';
import { openDb } from '../src/db.js';
import {
  addTransaction, budgetSummary, categorizeTransactions, createBill, createCategory, deleteCategory, listBills, listTransactions, payBill, setEstimates, spendingHistory, updateCategory,
} from '../src/core/budget.js';
import { UserError } from '../src/core/errors.js';
import { cents, int } from '../src/core/validate.js';
import { addCheckin, createProject, getProject, logProjectProgress, updateProject } from '../src/core/projects.js';
import { getCalendar, plannerContext } from '../src/core/overview.js';
import { createRecurring, occurrences, skipOccurrence } from '../src/core/recurring.js';
import { createBlock, findFreeSlots, removeBlocks, scheduleSessions, unconfirmedSessions, updateBlock } from '../src/core/schedule.js';
import { getSettings, THEMES, updateSettings } from '../src/core/settings.js';
import { createTask, estimationHistory, getTask, listTasks, updateTask } from '../src/core/tasks.js';
import { addMinutes, atMinute, dayLabel, minuteOfDay, minutesBetween, parseDateTime, spanLabel } from '../src/core/time.js';

// Tuesday 2026-12-15 10:00 local.
const clock = new Date(2026, 11, 15, 10, 0);
let db;

beforeEach(() => {
  db = openDb(':memory:');
  updateSettings(db, {
    availability: {
      mon: [], tue: [['09:00', '12:00'], ['18:00', '21:00']], wed: [['18:00', '21:00']],
      thu: [], fri: [], sat: [['09:00', '17:00']], sun: [],
    },
    planning: { buffer_minutes: 0, min_session_minutes: 25, max_session_minutes: 90, max_planned_minutes_per_day: 240 },
  });
});

describe('time parsing', () => {
  it('normalizes common date-time shapes', () => {
    assert.equal(parseDateTime('2026-12-15T9:05'), '2026-12-15T09:05');
    assert.equal(parseDateTime('2026-12-15 18:00:00'), '2026-12-15T18:00');
    assert.throws(() => parseDateTime('2026-02-30T10:00'), UserError);
    assert.throws(() => parseDateTime('tomorrow'), UserError);
  });
});

describe('free slots', () => {
  it('starts today from now and subtracts existing blocks', () => {
    createBlock(db, { kind: 'event', title: 'Dinner', start: '2026-12-15T19:00', end: '2026-12-15T20:00' });
    const { days } = findFreeSlots(db, '2026-12-15', '2026-12-16', { clock });
    assert.deepEqual(
      days[0].free_slots.map((s) => [s.start, s.end]),
      [['2026-12-15T10:00', '2026-12-15T12:00'], ['2026-12-15T18:00', '2026-12-15T19:00'], ['2026-12-15T20:00', '2026-12-15T21:00']],
    );
    assert.equal(days[1].total_free_minutes, 180);
  });

  it('applies the buffer and drops slivers shorter than the minimum', () => {
    updateSettings(db, { planning: { buffer_minutes: 15 } });
    createBlock(db, { kind: 'event', title: 'Call', start: '2026-12-16T18:20', end: '2026-12-16T19:00' });
    const { days } = findFreeSlots(db, '2026-12-16', '2026-12-16', { clock });
    // 18:00-18:05 is too short; free after 19:15.
    assert.deepEqual(days[0].free_slots.map((s) => [s.start, s.end]), [['2026-12-16T19:15', '2026-12-16T21:00']]);
  });

  it('skips days in the past', () => {
    const { days } = findFreeSlots(db, '2026-12-10', '2026-12-15', { clock });
    assert.deepEqual(days.map((d) => d.date), ['2026-12-15']);
  });
});

describe('scheduling sessions', () => {
  it('creates sessions and tracks remaining time on the task', () => {
    const task = createTask(db, { title: 'Write report', estimate_minutes: 120, due_date: '2026-12-19' }, { clock });
    assert.equal(task.needs_scheduling, true);
    const { created } = scheduleSessions(
      db,
      [
        { task_id: task.id, start: '2026-12-15T18:00', end: '2026-12-15T19:30', notes: 'Outline + draft' },
        { task_id: task.id, start: '2026-12-16T18:00', end: '2026-12-16T18:30' },
      ],
      { clock },
    );
    assert.equal(created.length, 2);
    assert.equal(created[0].source, 'claude');
    const after = getTask(db, task.id, { clock });
    assert.equal(after.scheduled_minutes, 120);
    assert.equal(after.remaining_minutes, 0);
    assert.equal(after.needs_scheduling, false);
    assert.equal(listTasks(db, { unscheduledOnly: true, clock }).length, 0);
  });

  it('is all-or-nothing and reports every problem', () => {
    const task = createTask(db, { title: 'Taxes', estimate_minutes: 60 }, { clock });
    createBlock(db, { kind: 'event', title: 'Gym', start: '2026-12-16T18:00', end: '2026-12-16T19:00' });
    let err;
    try {
      scheduleSessions(
        db,
        [
          { task_id: task.id, start: '2026-12-15T20:00', end: '2026-12-15T21:00' }, // fine
          { task_id: task.id, start: '2026-12-16T18:30', end: '2026-12-16T19:30' }, // overlaps Gym
          { task_id: task.id, start: '2026-12-17T18:00', end: '2026-12-17T19:00' }, // Thursday: no availability
          { task_id: task.id, start: '2026-12-15T08:00', end: '2026-12-15T09:00' }, // in the past
          { task_id: 999, start: '2026-12-19T10:00', end: '2026-12-19T11:00' }, // unknown task
        ],
        { clock },
      );
    } catch (e) {
      err = e;
    }
    assert.ok(err instanceof UserError);
    assert.equal(err.details.errors.length, 4);
    assert.match(err.message, /overlaps existing "Gym"/);
    assert.match(err.message, /outside availability for thu/);
    assert.match(err.message, /in the past/);
    assert.match(err.message, /Task 999 not found/);
    assert.equal(getTask(db, task.id, { clock }).scheduled_minutes, 0);
  });

  it('rejects sessions that overlap each other', () => {
    assert.throws(
      () =>
        scheduleSessions(
          db,
          [
            { title: 'A', start: '2026-12-19T10:00', end: '2026-12-19T11:00' },
            { title: 'B', start: '2026-12-19T10:30', end: '2026-12-19T11:30' },
          ],
          { clock },
        ),
      /sessions\[1\]: overlaps sessions\[0\]/,
    );
  });

  it('can override availability when asked', () => {
    const { created } = scheduleSessions(db, [{ title: 'Late push', start: '2026-12-17T21:00', end: '2026-12-17T22:00' }], {
      clock,
      allowOutsideAvailability: true,
    });
    assert.equal(created.length, 1);
  });

  it('warns about the daily cap and due dates without failing', () => {
    const task = createTask(db, { title: 'Big thing', estimate_minutes: 400, due_date: '2026-12-18' }, { clock });
    const { warnings } = scheduleSessions(
      db,
      [
        { task_id: task.id, start: '2026-12-19T09:00', end: '2026-12-19T12:00' },
        { task_id: task.id, start: '2026-12-19T13:00', end: '2026-12-19T15:00' },
      ],
      { clock },
    );
    assert.ok(warnings.some((w) => /daily cap/.test(w)));
    assert.ok(warnings.some((w) => /after task .* due date/.test(w)));
    assert.ok(warnings.some((w) => /longer than max_session_minutes/.test(w)));
  });

  it('frees future sessions when a task is completed', () => {
    const task = createTask(db, { title: 'Clean garage', estimate_minutes: 60 }, { clock });
    scheduleSessions(db, [{ task_id: task.id, start: '2026-12-19T09:00', end: '2026-12-19T10:00' }], { clock });
    updateTask(db, task.id, { status: 'done' }, { clock });
    const done = getTask(db, task.id, { clock });
    assert.equal(done.sessions.length, 0);
    assert.ok(done.completed_at);
  });

  it('clears only Claude-planned sessions in a range', () => {
    createBlock(db, { kind: 'task', title: 'Mine', start: '2026-12-19T09:00', end: '2026-12-19T10:00' });
    scheduleSessions(db, [{ title: 'Claude', start: '2026-12-19T11:00', end: '2026-12-19T12:00' }], { clock });
    // A past, unconfirmed Claude session must survive a range clear.
    const past = createBlock(db, { kind: 'task', title: 'Earlier', start: '2026-12-15T08:00', end: '2026-12-15T09:00' }, { source: 'claude' });
    removeBlocks(db, { from: '2026-12-15', to: '2026-12-15', clock });
    assert.equal(findFreeSlots(db, '2026-12-15', '2026-12-15', { clock }).days[0].planned_task_minutes, 60, `block ${past.id} kept`);
    const { removed } = removeBlocks(db, { from: '2026-12-19', to: '2026-12-19', clock });
    assert.equal(removed.length, 1);
    assert.equal(findFreeSlots(db, '2026-12-19', '2026-12-19', { clock }).days[0].planned_task_minutes, 60);
  });

  it('strict block moves are validated', () => {
    const { created } = scheduleSessions(db, [{ title: 'Read', start: '2026-12-19T09:00', end: '2026-12-19T10:00' }], { clock });
    createBlock(db, { kind: 'event', title: 'Brunch', start: '2026-12-19T11:00', end: '2026-12-19T12:00' });
    assert.throws(() => updateBlock(db, created[0].id, { start: '2026-12-19T11:30', end: '2026-12-19T12:30' }, { strict: true, clock }), /overlaps/);
    const moved = updateBlock(db, created[0].id, { start: '2026-12-19T13:00', end: '2026-12-19T14:00' }, { strict: true, clock });
    assert.equal(moved.start, '2026-12-19T13:00');
  });
});

describe('task lists', () => {
  it('lists open tasks by due date, then finished ones latest first, up to a limit', () => {
    const add = (title, due) => createTask(db, { title, due_date: due }, { clock });
    const later = add('Later', '2027-01-20');
    const undated = add('Undated', null);
    const soon = add('Soon', '2026-12-20');
    const finished = [];
    for (let i = 1; i <= 5; i++) {
      // Finished in the opposite order to their due dates.
      const t = add(`Finished ${i}`, `2026-11-0${6 - i}`);
      updateTask(db, t.id, { status: 'done' }, { clock: new Date(`2026-12-0${i}T12:00:00`) });
      finished.unshift(t.id);
    }
    const ids = (opts) => listTasks(db, { ...opts, clock }).map((t) => t.id);
    assert.deepEqual(ids({ status: 'open' }), [soon.id, later.id, undated.id]);
    assert.deepEqual(ids({ status: 'done' }), finished);
    assert.deepEqual(ids({ status: 'done', limit: 2 }), finished.slice(0, 2));
    assert.deepEqual(ids({ status: 'all', limit: 4 }), [soon.id, later.id, undated.id, finished[0]]);
    assert.deepEqual(ids({ status: 'open', unscheduledOnly: true, limit: 1 }), [soon.id]);
    assert.throws(() => listTasks(db, { limit: 0 }), /limit/);
  });

  it('still adds up session time for the tasks a limit returns', () => {
    const t = createTask(db, { title: 'Report', due_date: '2026-12-20', estimate_minutes: 120 }, { clock });
    createBlock(db, { kind: 'task', task_id: t.id, start: '2026-12-19T10:00', end: '2026-12-19T11:00' });
    const [row] = listTasks(db, { limit: 1, clock });
    assert.equal(row.scheduled_minutes, 60);
    assert.equal(row.remaining_minutes, 60);
  });
});

describe('moving a session to another task', () => {
  it('changes the task, and the name when it was the old task\'s', () => {
    const essay = createTask(db, { title: 'Essay' }, { clock });
    const lab = createTask(db, { title: 'Lab' }, { clock });
    const s = createBlock(db, { kind: 'task', task_id: essay.id, start: '2026-12-19T10:00', end: '2026-12-19T11:00' });
    const moved = updateBlock(db, s.id, { task_id: lab.id });
    assert.equal(moved.task_id, lab.id);
    assert.equal(moved.title, 'Lab');
    const named = createBlock(db, { kind: 'task', task_id: essay.id, title: 'Outline', start: '2026-12-19T12:00', end: '2026-12-19T13:00' });
    assert.equal(updateBlock(db, named.id, { task_id: lab.id }).title, 'Outline');
    assert.throws(() => updateBlock(db, s.id, { task_id: 9999 }), /not found/i);
    const event = createBlock(db, { kind: 'event', title: 'Dentist', start: '2026-12-19T14:00', end: '2026-12-19T15:00' });
    assert.throws(() => updateBlock(db, event.id, { task_id: lab.id }), /work session/);
  });

  it('counts only Claude\'s own upcoming sessions as Claude\'s', () => {
    const t = createTask(db, { title: 'Essay' }, { clock });
    const add = (day, opts) => createBlock(db, { kind: 'task', task_id: t.id, start: `2026-12-${day}T10:00`, end: `2026-12-${day}T11:00` }, opts);
    add(19);
    assert.equal(getTask(db, t.id, { clock }).claude_sessions, 0);
    const mine = add(20, { source: 'claude' });
    add('01', { source: 'claude' });
    assert.equal(getTask(db, t.id, { clock }).claude_sessions, 1);
    updateBlock(db, mine.id, { start: '2026-12-20T12:00', end: '2026-12-20T13:00' }); // moving it pins it
    assert.equal(getTask(db, t.id, { clock }).claude_sessions, 0);
  });
});

describe('projects', () => {
  it('computes progress from linked tasks and counts time invested', () => {
    const project = createProject(db, { title: 'Ship side project' }, { clock });
    assert.equal(project.measurable, false);
    assert.equal(project.progress, null);
    const a = createTask(db, { title: 'A', project_id: project.id }, { clock });
    const b = createTask(db, { title: 'B', project_id: project.id }, { clock });
    const s = createBlock(db, { kind: 'task', task_id: a.id, start: '2026-12-14T18:00', end: '2026-12-14T19:30' });
    updateBlock(db, s.id, { status: 'done' });
    updateTask(db, a.id, { status: 'done' }, { clock });
    // Done with no sessions, so the entered actual time counts instead.
    updateTask(db, b.id, { status: 'done', actual_minutes: 45 }, { clock });
    const c = createTask(db, { title: 'C', project_id: project.id }, { clock });
    const g = getProject(db, project.id, { clock });
    assert.equal(g.progress, 0.667);
    assert.equal(g.invested_minutes, 135);
    assert.equal(g.invested_minutes_this_month, 90);
    assert.equal(g.tasks.length, 3);
    assert.equal(g.tasks[0].id, c.id);
  });

  it('tracks projects without a finish line through check-ins', () => {
    const project = createProject(db, { title: 'Get better at piano' }, { clock });
    assert.throws(() => logProjectProgress(db, project.id, { add: 1 }), /no measure/);
    addCheckin(db, project.id, { note: 'Learned the left hand of the nocturne' }, { clock });
    const g = addCheckin(db, project.id, { note: 'Played it through once', date: '2026-12-16' }, { clock });
    assert.equal(g.checkin_count, 2);
    assert.equal(g.last_checkin, '2026-12-16');
    assert.equal(g.last_note, 'Played it through once');
    assert.equal(g.checkins[0].note, 'Played it through once');
    assert.throws(() => addCheckin(db, project.id, { note: '  ' }, { clock }), UserError);
  });

  it('logs progress on a measured project', () => {
    const project = createProject(db, { title: 'Save', target_value: 1000, unit: 'USD' }, { clock });
    assert.equal(project.measurable, true);
    logProjectProgress(db, project.id, { add: 250 });
    assert.equal(getProject(db, project.id).progress, 0.25);
    // Dropping the target turns it back into an open-ended project.
    assert.equal(updateProject(db, project.id, { target_value: null }).measurable, false);
  });
});

describe('budget', () => {
  it('gives no room-left figure from bills alone, before any estimates', () => {
    updateSettings(db, { budget_profile: { monthly_income: 1450 } });
    createBill(db, { name: 'Rent', amount: 640, due_day: 1, category: 'Housing' }, { clock });
    addTransaction(db, { amount: 54.2, category: 'Groceries', date: '2026-12-03' }, { clock });
    const s = budgetSummary(db, '2026-12');
    assert.equal(s.plan.has_estimates, false);
    assert.equal(s.remaining_cents, null);
    assert.equal(s.plan.leftover_cents, 145000 - 64000);
  });

  it('plans a month from income, bills and estimates, then compares the ledger', () => {
    updateSettings(db, { budget_profile: { location: 'Columbus, OH', monthly_income: 5200, household: 'just me' } });
    const rent = createBill(db, { name: 'Rent', amount: 1500, due_day: 31, category: 'Housing' }, { clock });
    setEstimates(db, [
      { category: 'Groceries', amount: 400, note: 'About $90 a week for one adult' },
      { category: 'Dining out', amount: 120, note: 'A few meals out' },
      { category: 'Pet care', amount: 60, note: 'New category' },
    ], { clock });
    assert.throws(() => setEstimates(db, [{ category: 'Income', amount: 1 }]), /income category/);

    addTransaction(db, { amount: '$120.50', category: 'groceries', date: '2026-12-03' }, { clock });
    addTransaction(db, { amount: 310, category: 'Groceries', date: '2026-12-10' }, { clock });
    addTransaction(db, { amount: 3000, category: 'Income', date: '2026-12-01' }, { clock });
    const loose = addTransaction(db, { amount: 18, description: 'Coffee beans', date: '2026-12-11' }, { clock });
    addTransaction(db, { amount: 9.99, date: '2026-11-30' }, { clock }); // other month

    let s = budgetSummary(db, '2026-12');
    assert.equal(s.profile.location, 'Columbus, OH');
    assert.equal(s.plan.income_cents, 520000);
    assert.equal(s.plan.fixed_cents, 150000);
    assert.equal(s.plan.estimated_cents, 58000);
    assert.equal(s.plan.leftover_cents, 520000 - 150000 - 58000);
    assert.equal(s.actual.income_cents, 300000);
    assert.equal(s.actual.expense_cents, 44850);
    assert.equal(s.actual.uncategorized_count, 1);
    const g = s.categories.find((c) => c.name === 'Groceries');
    assert.equal(g.estimate_source, 'claude');
    assert.match(g.estimate_note, /\$90 a week/);
    assert.equal(g.over, true);
    assert.equal(g.remaining_cents, -3050);
    const housing = s.categories.find((c) => c.name === 'Housing');
    assert.equal(housing.fixed_cents, 150000);
    assert.equal(housing.planned_cents, 150000);
    assert.ok(s.categories.some((c) => c.name === 'Pet care'));
    assert.ok(s.categories.some((c) => c.id === null && c.name === 'Uncategorized'));
    assert.equal(s.bills_unpaid_cents, 150000);

    // Sorting the ledger, all or nothing.
    assert.deepEqual(listTransactions(db, '2026-12', { uncategorized: true }).map((t) => t.id), [loose.id]);
    assert.throws(() => categorizeTransactions(db, [{ id: loose.id, category: 'Groceries' }, { id: 9999, category: 'Groceries' }]), /not found/);
    assert.equal(listTransactions(db, '2026-12', { uncategorized: true }).length, 1);
    categorizeTransactions(db, [{ id: loose.id, category: 'Groceries' }]);
    assert.equal(listTransactions(db, '2026-12', { search: 'coffee' })[0].category_name, 'Groceries');

    // A user edit marks the estimate as theirs.
    assert.equal(updateCategory(db, g.id, { monthly_estimate: 450 }).estimate_source, 'user');

    payBill(db, rent.id, { month: '2026-12' }, { clock });
    assert.throws(() => payBill(db, rent.id, { month: '2026-12' }, { clock }), /already marked paid/);
    s = budgetSummary(db, '2026-12');
    assert.equal(s.bills_unpaid_cents, 0);
    assert.equal(s.daily['2026-12-31'].expense_cents, 150000);
    assert.equal(listBills(db, '2027-02')[0].due_date, '2027-02-28');

    const hist = spendingHistory(db, { months: 2, before: '2027-01' });
    assert.equal(hist.months[0].month, '2026-12');
    assert.equal(hist.months[1].expense_cents, 999);
  });

  it('rejects unknown categories with a helpful message', () => {
    assert.throws(() => addTransaction(db, { amount: 5, category: 'Coffee' }, { clock }), /Existing categories: .*Groceries/);
  });
});

describe('recurring events', () => {
  it('expands daily, weekly and monthly rules and honors skips', () => {
    createRecurring(db, { title: 'Gym', freq: 'weekly', interval: 2, weekdays: ['mon', 'wed'], start_time: '06:00', end_time: '07:00', start_date: '2026-12-14' });
    const pay = createRecurring(db, { title: 'Pay review', freq: 'monthly', month_day: 31, start_time: '20:00', end_time: '20:30', start_date: '2026-12-01' });
    createRecurring(db, { title: 'Team call', freq: 'monthly', month_week: -1, month_weekday: 'fri', start_time: '15:00', end_time: '16:00', start_date: '2026-12-01' });
    const days = (title, from, to) => occurrences(db, from, to).filter((o) => o.title === title).map((o) => o.date);
    assert.deepEqual(days('Gym', '2026-12-14', '2026-12-31'), ['2026-12-14', '2026-12-16', '2026-12-28', '2026-12-30']);
    assert.deepEqual(days('Pay review', '2027-02-01', '2027-02-28'), ['2027-02-28']);
    assert.deepEqual(days('Team call', '2026-12-01', '2027-01-31'), ['2026-12-25', '2027-01-29']);
    skipOccurrence(db, pay.id, '2026-12-31');
    assert.deepEqual(days('Pay review', '2026-12-01', '2026-12-31'), []);
    skipOccurrence(db, pay.id, '2026-12-31', { restore: true });
    assert.deepEqual(days('Pay review', '2026-12-01', '2026-12-31'), ['2026-12-31']);
    assert.throws(() => createRecurring(db, { title: 'Night', freq: 'daily', start_time: '22:00', end_time: '22:00' }), /same as start_time/);
  });

  it('blocks out free time and rejects sessions that clash', () => {
    createRecurring(db, { title: 'Class', freq: 'weekly', weekdays: ['tue'], start_time: '18:30', end_time: '20:00', start_date: '2026-12-01' });
    const { days } = findFreeSlots(db, '2026-12-15', '2026-12-15', { clock });
    assert.deepEqual(days[0].free_slots.map((x) => [x.start.slice(11), x.end.slice(11)]), [['10:00', '12:00'], ['18:00', '18:30'], ['20:00', '21:00']]);
    const t = createTask(db, { title: 'Essay', estimate_minutes: 60 }, { clock });
    assert.throws(
      () => scheduleSessions(db, [{ task_id: t.id, start: '2026-12-15T19:00', end: '2026-12-15T20:00' }], { clock }),
      /recurring event/,
    );
  });
});

describe('repeating events past midnight', () => {
  const shift = () => createRecurring(db, { title: 'Night shift', freq: 'weekly', weekdays: ['fri'], start_time: '22:00', end_time: '06:00', start_date: '2026-12-01' });

  it('end the next morning and count on both days', () => {
    shift();
    const [fri] = getCalendar(db, '2026-12-18', '2026-12-18', { clock }).recurring;
    assert.deepEqual([fri.start, fri.end, fri.date, fri.minutes], ['2026-12-18T22:00', '2026-12-19T06:00', '2026-12-18', 480]);
    // Saturday on its own still shows the shift it began with.
    assert.deepEqual(getCalendar(db, '2026-12-19', '2026-12-19', { clock }).recurring.map((o) => o.id), [fri.id]);
    assert.equal(getCalendar(db, '2026-12-20', '2026-12-20', { clock }).recurring.length, 0);
  });

  it('block the early hours of the next day', () => {
    const r = shift();
    updateSettings(db, { availability: { sat: [['05:00', '09:00']] }, planning: { buffer_minutes: 0 } });
    const free = () => findFreeSlots(db, '2026-12-19', '2026-12-19', { clock }).days[0].free_slots.map((s) => [s.start.slice(11), s.end.slice(11)]);
    assert.deepEqual(free(), [['06:00', '09:00']]);
    const t = createTask(db, { title: 'Read' });
    assert.throws(() => scheduleSessions(db, [{ task_id: t.id, start: '2026-12-19T05:00', end: '2026-12-19T06:00' }], { clock }), /could not be scheduled|overlaps/);
    skipOccurrence(db, r.id, '2026-12-18');
    assert.deepEqual(free(), [['05:00', '09:00']]);
  });

  it('that end exactly at midnight stay on their own day', () => {
    createRecurring(db, { title: 'Late class', freq: 'daily', start_time: '20:00', end_time: '00:00', start_date: '2026-12-15', end_date: '2026-12-15' });
    assert.equal(getCalendar(db, '2026-12-15', '2026-12-15', { clock }).recurring[0].minutes, 240);
    assert.equal(getCalendar(db, '2026-12-16', '2026-12-16', { clock }).recurring.length, 0);
  });
});

describe('editing a plan', () => {
  it('pins sessions you move, and Claude leaves them alone', () => {
    const t = createTask(db, { title: 'Essay', estimate_minutes: 120 }, { clock });
    const [a, b] = scheduleSessions(db, [
      { task_id: t.id, start: '2026-12-15T10:00', end: '2026-12-15T11:00' },
      { task_id: t.id, start: '2026-12-16T18:00', end: '2026-12-16T19:00' },
    ], { clock }).created;
    const moved = updateBlock(db, a.id, { start: '2026-12-15T10:30', end: '2026-12-15T11:30' });
    assert.equal(moved.pinned, 1);
    assert.throws(() => updateBlock(db, a.id, { start: '2026-12-15T11:00', end: '2026-12-15T12:00' }, { strict: true, clock }), /pinned/);
    updateBlock(db, a.id, { start: '2026-12-15T11:00', end: '2026-12-15T12:00' }, { strict: true, overridePin: true, clock });
    const res = removeBlocks(db, { ids: [a.id, b.id], onlyClaude: false });
    assert.deepEqual(res.pinned_kept.map((x) => x.id ?? x), [a.id]);
    assert.equal(getTask(db, t.id).sessions.length, 1);
    removeBlocks(db, { ids: [a.id], allowPinned: true });
    assert.equal(getTask(db, t.id).sessions.length, 0);
  });
});

describe('estimates', () => {
  it('keeps your estimate and Claude\'s apart and learns from real times', () => {
    const t = createTask(db, { title: 'Essay', estimate_minutes: 60 }, { clock });
    const u = updateTask(db, t.id, { claude_estimate_minutes: 90, estimate_note: 'Research takes longer than you think' }, { clock });
    assert.equal(u.estimate_minutes, 60);
    assert.equal(u.effective_estimate_minutes, 90);
    for (const [mine, real] of [[60, 120], [30, 45], [100, 200]]) {
      const x = createTask(db, { title: `Done ${mine}`, estimate_minutes: mine }, { clock });
      updateTask(db, x.id, { status: 'done', actual_minutes: real }, { clock });
    }
    const h = estimationHistory(db);
    assert.equal(h.summary.finished_with_actual_time, 3);
    assert.equal(h.summary.median_actual_over_your_estimate, 2);
    assert.match(h.summary.your_estimates, /about 2x your estimate/);
    assert.match(h.summary.claude_estimates, /not enough to judge/);
  });
});

describe('planner context', () => {
  it('reports overdue tasks and unconfirmed sessions', () => {
    createTask(db, { title: 'Late', due_date: '2026-12-01' }, { clock });
    const t = createTask(db, { title: 'Past session', estimate_minutes: 30 }, { clock });
    createBlock(db, { kind: 'task', task_id: t.id, start: '2026-12-14T18:00', end: '2026-12-14T18:30' });
    const ctx = plannerContext(db, { clock });
    assert.equal(ctx.now, '2026-12-15T10:00');
    assert.equal(ctx.weekday, 'tue');
    assert.equal(ctx.tasks.overdue.length, 1);
    assert.equal(ctx.unconfirmed_past_sessions.length, 1);
  });

  it('can leave out past sessions of tasks that are over', () => {
    const open = createTask(db, { title: 'Still open' }, { clock });
    const finished = createTask(db, { title: 'Finished' }, { clock });
    createBlock(db, { kind: 'task', task_id: open.id, start: '2026-12-14T18:00', end: '2026-12-14T18:30' });
    createBlock(db, { kind: 'task', task_id: finished.id, start: '2026-12-13T18:00', end: '2026-12-13T18:30' });
    updateTask(db, finished.id, { status: 'done' }, { clock });
    assert.equal(unconfirmedSessions(db, { clock }).length, 2);
    assert.deepEqual(unconfirmedSessions(db, { clock, openTasksOnly: true }).map((b) => b.task_title), ['Still open']);
  });
});

describe('day labels for Claude', () => {
  it('writes out the weekday so Claude does not have to work it out', () => {
    assert.equal(dayLabel('2026-12-16'), 'Wed 16 Dec');
    assert.equal(dayLabel('2024-02-29'), 'Thu 29 Feb');
    assert.equal(spanLabel('2026-12-16T18:00', '2026-12-16T19:30'), 'Wed 16 Dec 18:00-19:30');
    assert.equal(spanLabel('2026-12-18T23:00', '2026-12-19T01:00'), 'Fri 18 Dec 23:00-Sat 19 Dec 01:00');
  });
});

describe('appearance', () => {
  it('defaults to the steamship and accepts every era', () => {
    assert.equal(getSettings(db).appearance.theme, 'steamship');
    for (const theme of THEMES) assert.equal(updateSettings(db, { appearance: { theme } }).appearance.theme, theme);
    assert.equal(updateSettings(db, { appearance: { theme: 'caravel', effects: false } }).appearance.effects, false);
  });

  it('maps themes saved by earlier versions and rejects unknown ones', () => {
    const save = db.prepare("INSERT INTO settings (key, value) VALUES ('appearance', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value");
    for (const [old, now] of [
      ['midnight', 'tallship'], ['aurora', 'radar'], ['chart', 'caravel'],
      ['verdigris', 'tallship'], ['neon', 'steamship'], ['parchment', 'caravel'],
      ['green', 'radar'], ['amber', 'steamship'], ['enamel', 'satellite'], ['nonsense', 'steamship'],
    ]) {
      save.run(JSON.stringify({ theme: old, effects: true }));
      assert.equal(getSettings(db).appearance.theme, now);
      assert.equal(getSettings(db).appearance.banner, '');
    }
    assert.throws(() => updateSettings(db, { appearance: { theme: 'verdigris' } }), UserError);
  });

  it('takes built-in banner art and refuses anything else without a stored image', () => {
    assert.equal(updateSettings(db, { appearance: { banner: 'art:comet' } }).appearance.banner, 'art:comet');
    assert.equal(updateSettings(db, { appearance: { banner: '' } }).appearance.banner, '');
    for (const bad of ['art:sunflower', 'file:abc.png', 'file:../../x.png', 'https://example.com/a.png']) {
      assert.throws(() => updateSettings(db, { appearance: { banner: bad } }), UserError, bad);
    }
  });

  it('keeps a name for the greeting, trimmed and short', () => {
    assert.equal(getSettings(db).profile.name, '');
    assert.equal(updateSettings(db, { profile: { name: '  Sam ' } }).profile.name, 'Sam');
    assert.throws(() => updateSettings(db, { profile: { name: 'x'.repeat(61) } }), UserError);
  });
});

describe('calendar display setting', () => {
  it('hides spending by default and only takes true or false', () => {
    assert.equal(getSettings(db).calendar.show_spending, false);
    assert.equal(updateSettings(db, { calendar: { show_spending: true } }).calendar.show_spending, true);
    assert.throws(() => updateSettings(db, { calendar: { show_spending: 'yes' } }), UserError);
    assert.throws(() => updateSettings(db, { calendar: null }), UserError);
    assert.equal(getSettings(db).calendar.show_spending, true);
  });
});

describe('daylight saving days', () => {
  // Times are wall-clock. A US time zone must not shift them on the two change-over days.
  let saved;
  before(() => { saved = process.env.TZ; process.env.TZ = 'America/New_York'; });
  after(() => { if (saved === undefined) delete process.env.TZ; else process.env.TZ = saved; });

  it('keeps wall-clock arithmetic on change-over days', () => {
    for (const day of ['2026-03-08', '2026-11-01']) {
      assert.equal(minuteOfDay(`${day}T18:00`, day), 1080);
      assert.equal(atMinute(day, 1080), `${day}T18:00`);
      assert.equal(minutesBetween(`${day}T01:00`, `${day}T03:00`), 120);
      assert.equal(addMinutes(`${day}T01:30`, 60), `${day}T02:30`);
    }
  });

  it('offers free time inside availability and counts session length right', () => {
    updateSettings(db, { availability: { sun: [['18:00', '21:00']] } });
    const early = new Date(2026, 2, 1, 9, 0);
    for (const day of ['2026-03-08', '2026-11-01']) {
      const free = findFreeSlots(db, day, day, { clock: early }).days[0].free_slots;
      assert.deepEqual(free.map((s) => [s.start, s.end, s.minutes]), [[`${day}T18:00`, `${day}T21:00`, 180]]);
    }
    const t = createTask(db, { title: 'Night shift' }, { clock: early });
    const [s] = scheduleSessions(db, [{ task_id: t.id, start: '2026-11-01T01:00', end: '2026-11-01T03:00' }], { clock: early, allowOutsideAvailability: true }).created;
    assert.equal(s.minutes, 120);
  });
});

describe('hostile input', () => {
  it('reads amounts in both decimal styles and refuses ambiguous ones', () => {
    const ok = { '12,50': 1250, '1.234,56': 123456, '1,234': 123400, '$1,234.56': 123456, '€ 9,99': 999, '1 234,56': 123456, '.5': 50, ' 42 ': 4200 };
    for (const [text, want] of Object.entries(ok)) assert.equal(cents(text), want, text);
    assert.equal(cents(1.005), 101);
    assert.equal(cents(0.29), 29);
    for (const bad of ['1.234', '12.505', '1e3', '0x10', 'ten', '-5', '0']) assert.throws(() => cents(bad), UserError, bad);
  });

  it('takes only plain decimal whole numbers', () => {
    assert.equal(int(' 42 ', 'n'), 42);
    assert.equal(int('   ', 'n', { nullable: true }), null);
    for (const bad of ['0x10', '1e3', '1.5', 'ten']) assert.throws(() => int(bad, 'n'), UserError, bad);
  });

  it('keeps text after a NUL character instead of losing it', () => {
    const t = createTask(db, { title: 'Pay rent\u0000 and call', description: 'one\u0000two' }, { clock });
    assert.equal(t.title, 'Pay rent and call');
    assert.equal(t.description, 'onetwo');
  });

  it('refuses a rename onto another category name, in any case', () => {
    const a = createCategory(db, { name: 'Snacks' });
    createCategory(db, { name: 'Coffee' });
    assert.throws(() => updateCategory(db, a.id, { name: 'COFFEE' }), /already exists/);
    assert.equal(updateCategory(db, a.id, { name: 'SNACKS' }).name, 'SNACKS');
  });

  it('brings back an archived category when it is added again', () => {
    const c = createCategory(db, { name: 'Pets' });
    addTransaction(db, { date: '2026-12-10', description: 'Food', amount: 20, category_id: c.id }, { clock });
    assert.deepEqual(deleteCategory(db, c.id), { archived: true });
    const again = createCategory(db, { name: 'pets', monthly_estimate: 40 });
    assert.equal(again.id, c.id);
    assert.equal(again.archived, 0);
    assert.equal(again.monthly_estimate_cents, 4000);
  });

  it('answers list items that are not objects with a clear error', () => {
    assert.throws(() => categorizeTransactions(db, [null]), UserError);
    assert.throws(() => setEstimates(db, [null]), UserError);
    assert.throws(() => scheduleSessions(db, [null], { clock }), UserError);
  });

  it('does not let Claude restore a skipped session into a slot that is now taken', () => {
    const t = createTask(db, { title: 'T' }, { clock });
    const slot = { task_id: t.id, start: '2026-12-16T18:00', end: '2026-12-16T19:00' };
    const [a] = scheduleSessions(db, [slot], { clock }).created;
    updateBlock(db, a.id, { status: 'skipped' }, { clock });
    scheduleSessions(db, [slot], { clock });
    assert.throws(() => updateBlock(db, a.id, { status: 'planned' }, { clock, strict: true }), /overlaps/);
  });

  it('limits calendar reads to a sane range', () => {
    assert.throws(() => getCalendar(db, '2026-01-01', '2036-01-01'), /limited/);
    assert.throws(() => getCalendar(db, '2026-02-01', '2026-01-01'), /on or after/);
    assert.equal(getCalendar(db, '2026-12-01', '2026-12-31', { clock }).start, '2026-12-01');
  });
});
