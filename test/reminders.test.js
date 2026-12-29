// Which reminder comes when, and that none comes twice.

import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';
import { createBreak } from '../src/core/breaks.js';
import { createBill, payBill } from '../src/core/budget.js';
import { createProject } from '../src/core/projects.js';
import { createRecurring } from '../src/core/recurring.js';
import { remindersOn, takeReminders } from '../src/core/reminders.js';
import { createBlock, updateBlock } from '../src/core/schedule.js';
import { saveSemester } from '../src/core/semesters.js';
import { getSettings, updateSettings } from '../src/core/settings.js';
import { createTask, updateTask } from '../src/core/tasks.js';
import { openDb } from '../src/db.js';

const at = (day, h, m = 0) => new Date(2027, 0, day, h, m);
let db;
beforeEach(() => {
  db = openDb(':memory:');
});
const given = (day, h, m) => takeReminders(db, { clock: at(day, h, m) }).map((r) => r.title);

describe('reminders', () => {
  it('comes ten minutes before a class, an event and a session, once', () => {
    createRecurring(db, { title: 'MATH 221', freq: 'weekly', weekdays: ['mon'], start_time: '10:00', end_time: '10:50', start_date: '2027-01-01', notes: '\nSCI 204\nBring a calculator' });
    createBlock(db, { kind: 'event', title: 'Dentist', start: '2027-01-18T12:00', end: '2027-01-18T12:30' });
    const t = createTask(db, { title: 'Essay' });
    createBlock(db, { kind: 'task', task_id: t.id, start: '2027-01-18T18:00', end: '2027-01-18T19:00', notes: 'Outline' });
    assert.deepEqual(given(18, 9, 49), []);
    const [r] = takeReminders(db, { clock: at(18, 9, 50) });
    assert.deepEqual(r, { key: 'start:r1:2027-01-18T10:00', title: 'MATH 221 in 10 minutes', body: '10:00 - 10:50\nSCI 204', open: '#/calendar/week/2027-01-18', until: '2027-01-18T10:50' });
    assert.deepEqual(given(18, 9, 51), []);
    assert.deepEqual(given(18, 11, 55), ['Dentist in 5 minutes']);
    const [s] = takeReminders(db, { clock: at(18, 17, 59) });
    assert.deepEqual([s.title, s.body, s.open], ['Essay in 1 minute', '18:00 - 19:00\nOutline', `#/tasks/${t.id}`]);
    assert.deepEqual(given(25, 9, 50), ['MATH 221 in 10 minutes'], 'and again next week');
  });

  it('is still given just after the start, and not hours later', () => {
    createBlock(db, { kind: 'event', title: 'Lab', start: '2027-01-18T12:00', end: '2027-01-18T14:00' });
    createBlock(db, { kind: 'event', title: 'Call', start: '2027-01-18T15:00', end: '2027-01-18T16:00' });
    assert.deepEqual(given(18, 12, 3), ['Lab started at 12:00']);
    assert.deepEqual(given(18, 15, 0), ['Call starts now']);
    createBlock(db, { kind: 'event', title: 'Missed', start: '2027-01-18T16:00', end: '2027-01-18T17:00' });
    assert.deepEqual(given(18, 16, 30), []);
  });

  it('follows a session that moves, and drops one that is answered, skipped or on a break', () => {
    const t = createTask(db, { title: 'Essay' });
    const s = createBlock(db, { kind: 'task', task_id: t.id, start: '2027-01-18T18:00', end: '2027-01-18T19:00' });
    assert.deepEqual(given(18, 17, 55), ['Essay in 5 minutes']);
    updateBlock(db, s.id, { start: '2027-01-18T18:30', end: '2027-01-18T19:30' });
    assert.deepEqual(given(18, 18, 20), ['Essay in 10 minutes']);
    for (const status of ['done', 'skipped']) {
      const b = createBlock(db, { kind: 'task', task_id: t.id, start: '2027-01-19T18:00', end: '2027-01-19T19:00' });
      updateBlock(db, b.id, { status });
    }
    createRecurring(db, { title: 'MATH 221', freq: 'daily', start_time: '18:00', end_time: '19:00', start_date: '2027-01-01', pauses: true });
    createBreak(db, { title: 'Holiday', start_date: '2027-01-19' });
    assert.deepEqual(given(19, 17, 55), []);
    assert.deepEqual(given(20, 17, 55), ['MATH 221 in 5 minutes']);
  });

  it('sees past midnight', () => {
    createBlock(db, { kind: 'event', title: 'Night bus', start: '2027-01-19T00:05', end: '2027-01-19T01:00' });
    assert.deepEqual(given(18, 23, 56), ['Night bus in 9 minutes']);
  });

  it('comes the evening before something is due', () => {
    const t = createTask(db, { title: 'Problem set 4', due_date: '2027-01-20' });
    assert.deepEqual(given(19, 17, 59), []);
    const [r] = takeReminders(db, { clock: at(19, 18, 0) });
    assert.deepEqual([r.title, r.open, r.until], ['Due tomorrow: Problem set 4', `#/tasks/${t.id}`, '2027-01-21T00:00']);
    assert.deepEqual(given(19, 22), []);
    assert.deepEqual(given(20, 8), [], 'the morning after the evening it was given');
  });

  it('comes on the day itself when Compass was closed the evening before', () => {
    createTask(db, { title: 'Problem set 4', due_date: '2027-01-20' });
    createProject(db, { title: 'Scholarship', target_date: '2027-01-20' });
    const [r] = takeReminders(db, { clock: at(20, 8) });
    assert.deepEqual([r.title, r.body, r.open], ['2 things due today', 'Problem set 4\nScholarship', '#/overview']);
    assert.deepEqual(given(20, 12), []);
  });

  it('puts everything due into one, exams first, and leaves out what is finished', () => {
    saveSemester(db, null, { start_date: '2027-01-04', end_date: '2027-01-15', courses: [{ title: 'MATH 221', exam: { date: '2027-01-20', start_time: '08:00', end_time: '10:00' } }] });
    assert.deepEqual(given(19, 18), ['Tomorrow: MATH 221 final exam, 08:00']);
    for (const title of ['A', 'B', 'C', 'D', 'Done']) createTask(db, { title, due_date: '2027-01-22' });
    updateTask(db, 5, { status: 'done' });
    const [r] = takeReminders(db, { clock: at(21, 19) });
    assert.deepEqual([r.title, r.body], ['4 things due tomorrow', 'A\nB\nC\nD']);
    db.prepare('DELETE FROM reminders_sent').run();
    createTask(db, { title: 'E', due_date: '2027-01-22' });
    assert.equal(takeReminders(db, { clock: at(21, 19) })[0].body, 'A\nB\nC\nand 2 more');
  });

  it('comes the morning a bill is due, without the amount, unless it is paid', () => {
    const rent = createBill(db, { name: 'Rent', amount: 650, due_day: 20 });
    assert.deepEqual(given(20, 8, 59), []);
    const [r] = takeReminders(db, { clock: at(20, 9, 0) });
    assert.deepEqual([r.title, r.body, r.open], ['Rent is due today', 'Rent', '#/money']);
    assert.ok(!JSON.stringify(r).includes('650'));
    assert.deepEqual(given(20, 12), []);
    createBill(db, { name: 'Phone', amount: 30, due_day: 21 });
    createBill(db, { name: 'Gym', amount: 20, due_day: 21 });
    assert.deepEqual(given(21, 21, 0), [], 'not at night');
    assert.deepEqual(given(21, 9, 30), ['2 bills due today']);
    db.prepare('DELETE FROM reminders_sent').run();
    payBill(db, rent.id, { month: '2027-01' });
    assert.deepEqual(given(20, 9, 0), []);
  });

  it('gives only the kinds that are switched on', () => {
    createBlock(db, { kind: 'event', title: 'Lab', start: '2027-01-18T18:10', end: '2027-01-18T19:00' });
    createTask(db, { title: 'Quiz', due_date: '2027-01-19' });
    createBill(db, { name: 'Rent', amount: 650, due_day: 18 });
    assert.equal(remindersOn(getSettings(db)), true);
    updateSettings(db, { reminders: { start: false, due: false, bills: false } });
    assert.equal(remindersOn(getSettings(db)), false);
    assert.deepEqual(given(18, 18, 0), []);
    updateSettings(db, { reminders: { due: true } });
    assert.deepEqual(given(18, 18, 0), ['Due tomorrow: Quiz']);
    updateSettings(db, { reminders: { start: true, bills: true } });
    assert.deepEqual(given(18, 18, 1), ['Lab in 9 minutes', 'Rent is due today']);
  });

  it('fits a Windows notification, keeps the time readable, and forgets old records', () => {
    createBlock(db, { kind: 'event', title: 'A very long name for an event that goes on and on and does not stop', start: '2027-01-18T12:00', end: '2027-01-18T12:30', notes: 'x'.repeat(4000) });
    db.prepare("INSERT INTO reminders_sent VALUES ('old', '2026-10-01T10:00')").run();
    const [r] = takeReminders(db, { clock: at(18, 11, 50) });
    assert.ok(r.title.length <= 63 && r.title.endsWith('… in 10 minutes'), r.title);
    assert.ok(r.body.length <= 250);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM reminders_sent WHERE key = 'old'").get().n, 0);
  });
});
