// Tasks that repeat, and repeating events that stop during breaks.

import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';
import { createBreak, deleteBreak, listBreaks, updateBreak } from '../src/core/breaks.js';
import { UserError } from '../src/core/errors.js';
import { getCalendar } from '../src/core/overview.js';
import { createRecurring, occurrences, updateRecurring } from '../src/core/recurring.js';
import { createBlock, findFreeSlots } from '../src/core/schedule.js';
import { createTask, getTask, listTasks, updateTask } from '../src/core/tasks.js';
import { addMonths } from '../src/core/time.js';
import { openDb } from '../src/db.js';

// Friday 2027-01-15 10:00 local.
const clock = new Date(2027, 0, 15, 10, 0);
const at = (day, h = 10) => new Date(2027, 0, day, h, 0);
let db;
beforeEach(() => {
  db = openDb(':memory:');
});
const open = () => listTasks(db, { status: 'open', clock }).map((t) => [t.title, t.due_date]);

describe('months', () => {
  it('cuts to the last day of a short month and finds the way back', () => {
    assert.equal(addMonths('2027-01-31', 1), '2027-02-28');
    assert.equal(addMonths('2027-02-28', 1, 31), '2027-03-31');
    assert.equal(addMonths('2027-12-15', 1), '2028-01-15');
    assert.equal(addMonths('2028-01-30', 1), '2028-02-29');
  });
});

describe('repeating tasks', () => {
  it('starts the next copy when one is finished, with its details', () => {
    const t = createTask(db, { title: 'Problem set', description: 'Odd ones', due_date: '2027-01-15', estimate_minutes: 90, priority: 1, plan: '1. Read', repeat_every: 1, repeat_unit: 'week' }, { clock });
    assert.equal(t.repeat_text, 'Every week');
    assert.equal(t.repeat_next, '2027-01-22');
    const done = updateTask(db, t.id, { status: 'done', actual_minutes: 100 }, { clock });
    assert.equal(done.next_task.due_date, '2027-01-22');
    const next = getTask(db, done.next_task.id, { clock });
    assert.deepEqual(
      [next.title, next.description, next.estimate_minutes, next.priority, next.plan, next.actual_minutes, next.repeat_next],
      ['Problem set', 'Odd ones', 90, 1, '1. Read', null, '2027-01-29'],
    );
    assert.deepEqual(open(), [['Problem set', '2027-01-22']]);
  });

  it('skips the dates that went by, so missed ones never pile up', () => {
    const t = createTask(db, { title: 'Quiz', due_date: '2027-01-15', repeat_every: 1, repeat_unit: 'week' }, { clock });
    // Three weeks late, on a Friday: the one due that day still counts.
    updateTask(db, t.id, { status: 'done' }, { clock: new Date(2027, 1, 5, 9, 0) });
    assert.deepEqual(open(), [['Quiz', '2027-02-05']]);
  });

  it('keeps the schedule when one due date moves', () => {
    const t = createTask(db, { title: 'Problem set', due_date: '2027-01-15', repeat_every: 1, repeat_unit: 'week' }, { clock });
    // An extension to Monday. The next one is still due that Friday.
    assert.equal(updateTask(db, t.id, { due_date: '2027-01-18' }, { clock }).repeat_next, '2027-01-22');
    // Handed in early: the same.
    assert.equal(updateTask(db, t.id, { due_date: '2027-01-13' }, { clock }).repeat_next, '2027-01-22');
    // Past the next one: on to the one after, still a Friday.
    assert.equal(updateTask(db, t.id, { due_date: '2027-01-25' }, { clock }).repeat_next, '2027-01-29');
    // Moving the next one moves the schedule.
    updateTask(db, t.id, { due_date: '2027-01-15', repeat_next: '2027-01-25' }, { clock });
    const done = updateTask(db, t.id, { status: 'done' }, { clock });
    assert.equal(done.next_task.due_date, '2027-01-25');
    assert.equal(getTask(db, done.next_task.id).repeat_next, '2027-02-01');
  });

  it('counts from the due date again when the rule changes', () => {
    const t = createTask(db, { title: 'Water filter', due_date: '2027-01-15', repeat_every: 1, repeat_unit: 'week' }, { clock });
    assert.equal(updateTask(db, t.id, { repeat_every: 2 }, { clock }).repeat_next, '2027-01-29');
    const monthly = updateTask(db, t.id, { repeat_every: 1, repeat_unit: 'month' }, { clock });
    assert.equal(monthly.repeat_next, '2027-02-15');
    assert.equal(monthly.repeat_text, 'Every month');
  });

  it('stays on the 31st through short months', () => {
    let t = createTask(db, { title: 'Rent check', due_date: '2027-01-31', repeat_every: 1, repeat_unit: 'month' }, { clock });
    const dates = [];
    for (let i = 0; i < 4; i++) {
      const done = updateTask(db, t.id, { status: 'done' }, { clock });
      dates.push(done.next_task.due_date);
      t = done.next_task;
    }
    assert.deepEqual(dates, ['2027-02-28', '2027-03-31', '2027-04-30', '2027-05-31']);
    // The screen sends the same date back with every save. That must not turn the 31st into the 28th.
    const u = createTask(db, { title: 'Again', due_date: '2027-01-31', repeat_every: 1, repeat_unit: 'month', repeat_next: '2027-02-28' }, { clock });
    updateTask(db, u.id, { title: 'Again', repeat_every: 1, repeat_unit: 'month', repeat_from: 'due', repeat_next: '2027-02-28' }, { clock });
    const n = updateTask(db, u.id, { status: 'done' }, { clock }).next_task;
    assert.equal(getTask(db, n.id).repeat_next, '2027-03-31');
  });

  it('waits after you finish it, when asked to', () => {
    const t = createTask(db, { title: 'Haircut', repeat_every: 6, repeat_unit: 'week', repeat_from: 'done' }, { clock });
    assert.equal(t.repeat_text, '6 weeks after you finish it');
    assert.equal(t.repeat_next, null);
    const done = updateTask(db, t.id, { status: 'done' }, { clock: at(20) });
    assert.equal(done.next_task.due_date, '2027-03-03');
  });

  it('goes on after one is dropped, and stops when told to or when deleted', () => {
    const t = createTask(db, { title: 'Gym', due_date: '2027-01-15', repeat_every: 2, repeat_unit: 'day' }, { clock });
    const { next_task: next } = updateTask(db, t.id, { status: 'dropped' }, { clock });
    assert.equal(next.due_date, '2027-01-17');
    updateTask(db, next.id, { repeat_every: null }, { clock });
    const last = updateTask(db, next.id, { status: 'done' }, { clock });
    assert.equal(last.next_task, undefined);
    assert.equal(last.repeat_text, '');
    assert.deepEqual(open(), []);
  });

  it('never leaves two open when a finished one is reopened', () => {
    const t = createTask(db, { title: 'Reading', due_date: '2027-01-15', repeat_every: 1, repeat_unit: 'week' }, { clock });
    updateTask(db, t.id, { status: 'done' }, { clock });
    const back = updateTask(db, t.id, { status: 'open' }, { clock });
    assert.equal(back.repeat_text, 'Every week');
    assert.deepEqual(open(), [['Reading', '2027-01-15']]);
    // A copy you already booked time for stays and carries on. The reopened one is a plain task.
    const { next_task: next } = updateTask(db, t.id, { status: 'done' }, { clock });
    createBlock(db, { kind: 'task', task_id: next.id, start: '2027-01-20T18:00', end: '2027-01-20T19:00' }, { clock });
    const again = updateTask(db, t.id, { status: 'open', repeat_every: 1, repeat_unit: 'week' }, { clock });
    assert.equal(again.repeat_every, null);
    assert.deepEqual(open(), [['Reading', '2027-01-15'], ['Reading', '2027-01-22']]);
    assert.equal(updateTask(db, t.id, { status: 'done' }, { clock }).next_task, undefined);
  });

  it('starts one copy only, however the first is closed', () => {
    const t = createTask(db, { title: 'Laundry', due_date: '2027-01-15', repeat_every: 1, repeat_unit: 'week' }, { clock });
    updateTask(db, t.id, { status: 'done' }, { clock });
    updateTask(db, t.id, { status: 'dropped' }, { clock });
    updateTask(db, t.id, { title: 'Laundry, whites' }, { clock });
    assert.equal(open().length, 1);
  });

  it("does not carry a plan that names Claude's sessions", () => {
    const t = createTask(db, { title: 'Essay', due_date: '2027-01-20', plan: '1. Draft (Mon 18 Jan 18:00)', repeat_every: 1, repeat_unit: 'week' }, { clock });
    createBlock(db, { kind: 'task', task_id: t.id, start: '2027-01-18T18:00', end: '2027-01-18T19:00' }, { source: 'claude', clock });
    const { next_task: next } = updateTask(db, t.id, { status: 'done' }, { clock });
    assert.equal(getTask(db, next.id).plan, '');
  });

  it('refuses a rule it cannot follow', () => {
    assert.throws(() => createTask(db, { title: 'x', repeat_every: 1, repeat_unit: 'week' }, { clock }), /needs a due date/);
    const t = createTask(db, { title: 'x', due_date: '2027-01-15', repeat_every: 1, repeat_unit: 'week' }, { clock });
    assert.throws(() => updateTask(db, t.id, { due_date: null }, { clock }), /needs a due date/);
    assert.throws(() => updateTask(db, t.id, { repeat_next: '2027-01-15' }, { clock }), /after this one/);
    for (const bad of [{ repeat_every: 0 }, { repeat_every: 366 }, { repeat_every: 1.5 }, { repeat_unit: 'year' }, { repeat_from: 'monday' }]) {
      assert.throws(() => updateTask(db, t.id, bad, { clock }), UserError, JSON.stringify(bad));
    }
    assert.equal(getTask(db, t.id).repeat_text, 'Every week');
  });
});

describe('breaks', () => {
  const klass = (extra = {}) => createRecurring(db, { title: 'MATH 221', freq: 'weekly', weekdays: ['mon', 'wed'], start_time: '10:00', end_time: '10:50', start_date: '2027-01-11', pauses: true, ...extra });
  const days = (from, to) => occurrences(db, from, to).map((o) => `${o.title} ${o.date}`);

  it('takes classes off the calendar and leaves a job on it', () => {
    klass();
    createRecurring(db, { title: 'Library', freq: 'weekly', weekdays: ['wed'], start_time: '16:00', end_time: '20:00', start_date: '2027-01-11' });
    createBreak(db, { title: 'Spring break', start_date: '2027-03-15', end_date: '2027-03-19' });
    assert.deepEqual(days('2027-03-08', '2027-03-24'), [
      'MATH 221 2027-03-08', 'MATH 221 2027-03-10', 'Library 2027-03-10', 'Library 2027-03-17', 'MATH 221 2027-03-22', 'MATH 221 2027-03-24', 'Library 2027-03-24',
    ]);
    assert.deepEqual(getCalendar(db, '2027-03-14', '2027-03-16').breaks.map((b) => b.title), ['Spring break']);
    assert.deepEqual(getCalendar(db, '2027-03-20', '2027-03-21').breaks, []);
  });

  it('frees the time for work', () => {
    klass({ weekdays: ['mon'], start_time: '18:00', end_time: '19:00' });
    const free = () => findFreeSlots(db, '2027-01-18', '2027-01-18', { clock }).days[0].total_free_minutes;
    const before = free();
    const off = createBreak(db, { title: 'Holiday', start_date: '2027-01-18' });
    assert.equal(off.end_date, '2027-01-18');
    assert.ok(free() > before);
    deleteBreak(db, off.id);
    assert.equal(free(), before);
  });

  it('can be switched per event, and keeps the switch through other edits', () => {
    const r = klass();
    createBreak(db, { title: 'Holiday', start_date: '2027-01-18' });
    assert.equal(days('2027-01-18', '2027-01-18').length, 0);
    updateRecurring(db, r.id, { title: 'MATH 221 lecture' });
    assert.equal(days('2027-01-18', '2027-01-18').length, 0);
    updateRecurring(db, r.id, { pauses: false });
    assert.equal(days('2027-01-18', '2027-01-18').length, 1);
  });

  it('checks its dates', () => {
    assert.throws(() => createBreak(db, { title: 'Spring break' }), /Spring break: pick its first day/);
    assert.throws(() => createBreak(db, { title: 'X', start_date: '2027-03-19', end_date: '2027-03-15' }), /last day is before the first/);
    assert.throws(() => createBreak(db, { title: 'X', start_date: '2027-03-19', end_date: '2028-03-15' }), /longer than 200 days/);
    const b = createBreak(db, { start_date: '2027-03-15', end_date: '2027-03-19' });
    assert.equal(b.title, 'Break');
    assert.equal(updateBreak(db, b.id, { title: 'Spring break' }).end_date, '2027-03-19');
    assert.throws(() => updateBreak(db, 99, { title: 'x' }), /not found/);
    assert.equal(createBreak(db, { title: 'spring BREAK', start_date: '2027-03-15', end_date: '2027-03-19' }).id, b.id, 'the same one twice stays one');
    assert.equal(listBreaks(db).length, 1);
  });
});
