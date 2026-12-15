import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';
import { openDb } from '../src/db.js';
import { addTransaction, budgetSummary, createBill, listBills, payBill, updateCategory } from '../src/core/budget.js';
import { UserError } from '../src/core/errors.js';
import { createGoal, getGoal, logGoalProgress } from '../src/core/goals.js';
import { plannerContext } from '../src/core/overview.js';
import { createBlock, findFreeSlots, removeBlocks, scheduleSessions, updateBlock } from '../src/core/schedule.js';
import { updateSettings } from '../src/core/settings.js';
import { createTask, getTask, listTasks, updateTask } from '../src/core/tasks.js';
import { parseDateTime } from '../src/core/time.js';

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

describe('goals', () => {
  it('computes progress from linked tasks', () => {
    const goal = createGoal(db, { title: 'Ship side project' }, { clock });
    const a = createTask(db, { title: 'A', goal_id: goal.id }, { clock });
    createTask(db, { title: 'B', goal_id: goal.id }, { clock });
    updateTask(db, a.id, { status: 'done' }, { clock });
    assert.equal(getGoal(db, goal.id).progress, 0.5);
  });

  it('logs numeric progress', () => {
    const goal = createGoal(db, { title: 'Save', kind: 'numeric', target_value: 1000, unit: 'USD' }, { clock });
    logGoalProgress(db, goal.id, { add: 250 });
    assert.equal(getGoal(db, goal.id).progress, 0.25);
    assert.throws(() => createGoal(db, { title: 'Bad', kind: 'numeric' }), /target_value/);
  });
});

describe('budget', () => {
  it('summarizes a month with limits and bills', () => {
    const groceries = updateCategory(db, 1 + 3, { monthly_limit: 400 }); // Groceries (seeded 4th)
    assert.equal(groceries.name, 'Groceries');
    addTransaction(db, { amount: '$120.50', category: 'groceries', date: '2026-12-03' }, { clock });
    addTransaction(db, { amount: 310, category: 'Groceries', date: '2026-12-10' }, { clock });
    addTransaction(db, { amount: 3000, category: 'Income', date: '2026-12-01' }, { clock });
    addTransaction(db, { amount: 9.99, date: '2026-11-30' }, { clock }); // other month, uncategorized
    const rent = createBill(db, { name: 'Rent', amount: 1500, due_day: 31, category: 'Housing' }, { clock });

    let s = budgetSummary(db, '2026-12');
    assert.equal(s.income_cents, 300000);
    assert.equal(s.expense_cents, 43050);
    const g = s.categories.find((c) => c.name === 'Groceries');
    assert.equal(g.over_limit, true);
    assert.equal(g.remaining_cents, -3050);
    assert.equal(s.bills_unpaid_cents, 150000);

    payBill(db, rent.id, { month: '2026-12' }, { clock });
    assert.throws(() => payBill(db, rent.id, { month: '2026-12' }, { clock }), /already marked paid/);
    s = budgetSummary(db, '2026-12');
    assert.equal(s.bills_unpaid_cents, 0);
    assert.equal(s.daily['2026-12-31'].expense_cents, 150000);
    // February clamps the due day.
    assert.equal(listBills(db, '2027-02')[0].due_date, '2027-02-28');
  });

  it('rejects unknown categories with a helpful message', () => {
    assert.throws(() => addTransaction(db, { amount: 5, category: 'Coffee' }, { clock }), /Existing categories: .*Groceries/);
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
});
