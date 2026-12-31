// Find time, Running late, Finish now, and the slot offered after a skip.

import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';
import { createBreak } from '../src/core/breaks.js';
import { applyMoves, bookAgain, bookSessions, finishNow, lateProposal, nextSlotFor, proposeSessions } from '../src/core/planning.js';
import { createRecurring } from '../src/core/recurring.js';
import { createBlock, getBlock, listBlocks, updateBlock } from '../src/core/schedule.js';
import { updateSettings } from '../src/core/settings.js';
import { createTask, getTask, updateTask } from '../src/core/tasks.js';
import { minutesBetween } from '../src/core/time.js';
import { openDb } from '../src/db.js';

// Monday 2027-01-18 12:00 local.
const noon = new Date(2027, 0, 18, 12, 0);
const time = (h, m = 0) => new Date(2027, 0, 18, h, m);
let db;
beforeEach(() => {
  db = openDb(':memory:');
  const evening = [['18:00', '21:00']];
  updateSettings(db, {
    availability: { mon: evening, tue: evening, wed: evening, thu: evening, fri: [], sat: [['10:00', '14:00']], sun: [] },
    planning: { min_session_minutes: 25, max_session_minutes: 90, buffer_minutes: 10, max_planned_minutes_per_day: 180 },
  });
});
const task = (input) => createTask(db, { title: 'Essay', ...input }, { clock: noon });
const session = (task_id, day, from, to, extra = {}) => createBlock(db, { kind: 'task', task_id, start: `2027-01-${day}T${from}`, end: `2027-01-${day}T${to}`, ...extra }, { clock: noon });
const event = (title, day, from, to) => createBlock(db, { kind: 'event', title, start: `2027-01-${day}T${from}`, end: `2027-01-${day}T${to}` }, { clock: noon });
const short = (s) => `${s.start.slice(8, 16)}-${s.end.slice(11)}`.replace('T', ' ');
const find = (t, opts = {}) => {
  const p = proposeSessions(db, t.id, { clock: noon, ...opts });
  return [...p.sessions.map(short), ...(p.short_minutes ? [`short ${p.short_minutes}`] : [])];
};

describe('find time', () => {
  it('takes the earliest free task hours, around what is booked', () => {
    event('Dinner', 18, '18:00', '19:00');
    createRecurring(db, { title: 'Club', freq: 'weekly', weekdays: ['tue'], start_time: '19:30', end_time: '21:00', start_date: '2027-01-01' });
    assert.deepEqual(find(task({ estimate_minutes: 240, due_date: '2027-01-22' })), ['18 19:10-20:40', '19 18:00-19:20', '20 18:00-19:10']);
  });

  it('asks only for what is not booked yet, and one hour when there is no estimate', () => {
    const t = task({ estimate_minutes: 150 });
    session(t.id, 18, '18:00', '19:30');
    assert.deepEqual(find(t), ['18 19:40-20:40']);
    assert.deepEqual(find(task({ title: 'No estimate' })), ['18 19:40-20:40']);
  });

  it('spreads the work over the days until it is due', () => {
    const t = task({ estimate_minutes: 180, due_date: '2027-01-28' });
    assert.deepEqual(find(t, { spread: true }), ['19 18:00-19:00', '23 10:00-11:00', '26 18:00-19:00']);
    // A second round lands on other days than the first.
    bookSessions(db, t.id, proposeSessions(db, t.id, { clock: noon, spread: true }).sessions, { clock: noon });
    const more = proposeSessions(db, t.id, { clock: noon, spread: true, minutes: 120 }).sessions;
    assert.ok(more.every((s) => !['2027-01-19', '2027-01-23', '2027-01-26'].includes(s.start.slice(0, 10))), more.map(short).join());
  });

  it('uses the due day only when the days before it are full', () => {
    assert.deepEqual(find(task({ estimate_minutes: 60, due_date: '2027-01-18' })), ['18 18:00-19:00']);
    const t = task({ estimate_minutes: 330, due_date: '2027-01-19' });
    assert.deepEqual(find(t), ['18 18:00-19:30', '18 19:40-21:00', '19 18:00-19:30', '19 19:40-20:50']);
    assert.deepEqual(find(task({ estimate_minutes: 60, due_date: '2027-01-19' }), { spread: true }), ['18 18:00-19:00']);
  });

  it('says how much found no place', () => {
    assert.deepEqual(find(task({ estimate_minutes: 600, due_date: '2027-01-19' })), ['18 18:00-19:30', '18 19:40-21:00', '19 18:00-19:30', '19 19:40-21:00', 'short 260']);
    updateSettings(db, { availability: {} });
    assert.deepEqual(find(task({ estimate_minutes: 60 })), ['short 60']);
  });

  it('leaves no scraps and respects the limits, whatever the numbers', () => {
    event('Call', 19, '18:35', '19:10');
    event('Call', 20, '18:20', '18:40');
    for (const spread of [false, true]) {
      for (const due_date of [null, '2027-01-19', '2027-01-21', '2027-02-10', '2027-09-01', '2027-01-04']) {
        for (let minutes = 5; minutes <= 900; minutes += 35) {
          const t = task({ due_date });
          const p = proposeSessions(db, t.id, { clock: noon, minutes, spread });
          const total = p.sessions.reduce((sum, s) => sum + s.minutes, 0);
          const label = `${minutes} min, due ${due_date}, ${spread ? 'spread' : 'soon'}: ${p.sessions.map(short).join(' ')}`;
          assert.equal(total + p.short_minutes, minutes, label);
          const perDay = {};
          for (const [i, s] of p.sessions.entries()) {
            assert.equal(minutesBetween(s.start, s.end), s.minutes, label);
            assert.ok(s.minutes >= Math.min(25, minutes) || i === p.sessions.length - 1 || spread, label);
            assert.ok(s.minutes >= 5 && s.minutes <= 90, label);
            assert.ok(!due_date || due_date < '2027-01-18' || s.start.slice(0, 10) <= due_date, label);
            if (i) assert.ok(p.sessions[i - 1].end < s.start, label);
            perDay[s.start.slice(0, 10)] = (perDay[s.start.slice(0, 10)] ?? 0) + s.minutes;
          }
          assert.ok(Object.values(perDay).every((m) => m <= 180), label);
          // Whatever is proposed can be booked as it is.
          if (p.sessions.length) {
            bookSessions(db, t.id, p.sessions, { clock: noon });
            db.prepare("DELETE FROM blocks WHERE kind = 'task'").run();
          }
        }
      }
    }
  });

  it('replaces sessions that come too late once the due date has moved', () => {
    const t = task({ due_date: '2027-01-22', estimate_minutes: 120 });
    const [a, b] = ['20', '21'].map((d) => session(t.id, d, '18:00', '19:00'));
    const late = (id = t.id) => proposeSessions(db, id, { clock: noon }).late.map((s) => s.id);
    assert.deepEqual(late(), []);
    updateTask(db, t.id, { due_date: '2027-01-20' });
    const p = proposeSessions(db, t.id, { clock: noon });
    assert.deepEqual([late(), p.minutes], [[b.id], 60], 'booked in full, but an hour of it is worth nothing');
    const [fresh] = bookSessions(db, t.id, p.sessions, { instead: late(), clock: noon });
    assert.deepEqual([short(fresh), getTask(db, t.id).sessions.map((s) => s.id).sort()], ['18 18:00-19:00', [a.id, fresh.id]]);
    // To the hour, when it has one.
    updateTask(db, t.id, { due_time: '18:30' });
    assert.deepEqual(late(), [a.id]);
    // Only its own sessions can go.
    const other = task({ title: 'Other' });
    const theirs = session(other.id, '26', '18:00', '19:00');
    bookSessions(db, t.id, [{ start: '2027-01-25T18:00', end: '2027-01-25T19:00' }], { instead: [theirs.id], clock: noon });
    assert.equal(getTask(db, other.id).sessions.length, 1);
    // Overdue already: every session is after the date, and that is the point of it.
    updateTask(db, t.id, { due_date: '2027-01-04', due_time: null });
    assert.deepEqual(late(), []);
  });

  it('books what you accept, or nothing', () => {
    const t = task();
    event('Dentist', 19, '18:00', '18:30');
    const ok = { start: '2027-01-20T18:00', end: '2027-01-20T19:00' };
    assert.throws(() => bookSessions(db, t.id, [ok, { start: '2027-01-19T18:15', end: '2027-01-19T19:00' }], { clock: noon }), /Tue 19 Jan 18:15 is taken by "Dentist"/);
    assert.throws(() => bookSessions(db, t.id, [ok, { start: '2027-01-20T18:30', end: '2027-01-20T19:30' }], { clock: noon }), /overlap/);
    assert.throws(() => bookSessions(db, t.id, [{ start: '2027-01-20T19:00', end: '2027-01-20T18:00' }], { clock: noon }), /ends before it starts/);
    assert.throws(() => bookSessions(db, t.id, [], { clock: noon }), /at least one/);
    assert.equal(listBlocks(db, '2027-01-18', '2027-01-30').filter((b) => b.kind === 'task').length, 0);
    // Outside task hours is fine when you typed it yourself.
    const [b] = bookSessions(db, t.id, [{ start: '2027-01-22T06:00', end: '2027-01-22T07:00' }], { clock: noon });
    assert.deepEqual([b.source, b.pinned, b.task_id], ['user', 0, t.id]);
    updateTask(db, t.id, { status: 'done' }, { clock: noon });
    assert.throws(() => proposeSessions(db, t.id, { clock: noon }), /finished/);
    assert.throws(() => bookSessions(db, t.id, [ok], { clock: noon }), /finished/);
  });
});

describe('running late', () => {
  const late = (minutes, clock) => lateProposal(db, { minutes, clock }).moves.map((m) => `${m.title} ${short(m)}${m.other_day ? ' other day' : ''}${m.after_due ? ' after due' : ''}${m.changed ? '' : ' stays'}${m.no_room ? ' no room' : ''}`);

  it('pushes the next session and only what it runs into', () => {
    const [a, b, c] = ['A', 'B', 'C'].map((title) => task({ title }));
    session(a.id, 18, '18:00', '19:00');
    session(b.id, 18, '19:10', '19:40');
    session(c.id, 18, '20:30', '21:00');
    assert.deepEqual(late(30, time(17, 50)), ['A 18 18:30-19:30', 'B 18 19:40-20:10', 'C 18 20:30-21:00 stays']);
    assert.deepEqual(late(60, time(17, 50)), ['A 18 19:00-20:00', 'B 18 20:10-20:40', 'C 18 20:50-21:20']);
  });

  it('goes around classes and events, which never move', () => {
    const [a, b] = ['A', 'B'].map((title) => task({ title }));
    event('Dinner', 18, '19:00', '19:30');
    session(a.id, 18, '18:00', '18:50');
    session(b.id, 18, '19:40', '20:10');
    // A no longer fits before dinner, so it follows it, and B follows A.
    assert.deepEqual(late(15, time(17, 50)), ['A 18 19:40-20:30', 'B 18 20:40-21:10']);
  });

  it('never goes deeper into a class it already touched, but leaves work booked inside a quiet shift there', () => {
    const [a, b] = ['A', 'B'].map((title) => task({ title }));
    event('Lecture', 18, '19:00', '20:00');
    session(a.id, 18, '18:00', '19:10');
    assert.deepEqual(late(30, time(17, 50)), ['A 18 20:10-21:20'], 'not started yet');
    assert.deepEqual(late(30, time(18, 40)), ['A 18 18:00-19:10 stays'], 'under way');
    db.prepare("DELETE FROM blocks WHERE kind = 'task'").run();
    createRecurring(db, { title: 'Library shift', freq: 'daily', start_time: '14:00', end_time: '18:00', start_date: '2027-01-01' });
    session(b.id, 18, '14:30', '15:30');
    assert.deepEqual(late(30, time(14, 20)), ['B 18 15:00-16:00']);
  });

  it('gives a running session more time instead of a start in the past', () => {
    const [a, b] = ['A', 'B'].map((title) => task({ title }));
    session(a.id, 18, '18:00', '19:30');
    session(b.id, 18, '19:40', '20:40');
    assert.deepEqual(late(30, time(18, 10)), ['A 18 18:30-20:00', 'B 18 20:10-21:10'], 'not started yet');
    assert.deepEqual(late(30, time(19, 20)), ['A 18 18:00-20:00', 'B 18 20:10-21:10'], 'under way');
    event('Call', 18, '19:35', '19:40');
    assert.deepEqual(late(30, time(19, 20))[0], 'A 18 18:00-19:35', 'only until the next fixed thing');
  });

  it('sends what no longer fits today to the next free slot', () => {
    const [a, b, c] = ['A', 'B', 'C'].map((title) => task({ title, due_date: title === 'B' ? '2027-01-18' : null }));
    session(a.id, 18, '18:00', '19:30');
    event('Game', 18, '20:00', '21:30');
    session(b.id, 18, '21:40', '22:40');
    session(c.id, 18, '22:50', '23:20');
    // A has to wait for the end of the game, which leaves no place for B before midnight. C is shorter and still fits.
    assert.deepEqual(late(60, time(17, 50)), ['A 18 21:40-23:10', 'B 19 18:00-19:00 other day after due', 'C 18 23:20-23:50']);
    // Two that move to other days do not get the same slot, and one with nowhere to go stays where it is.
    session(a.id, 18, '23:25', '23:55');
    assert.deepEqual(late(120, time(17, 50)), ['A 18 21:40-23:10', 'B 19 18:00-19:00 other day after due', 'C 18 23:20-23:50', 'A 19 19:10-19:40 other day']);
    updateSettings(db, { availability: {} });
    assert.deepEqual(late(60, time(17, 50))[1], 'B 18 21:40-22:40 stays no room');
  });

  it('ignores answered sessions, other days and an empty evening', () => {
    const a = task({ title: 'A' });
    const done = session(a.id, 18, '18:00', '19:00');
    updateBlock(db, done.id, { status: 'done' }, { clock: noon });
    session(a.id, 19, '18:00', '19:00');
    assert.deepEqual(late(30, time(17, 50)), []);
  });

  it('moves exactly what was shown, and keeps pins as they were', () => {
    const a = task({ title: 'A' });
    const one = session(a.id, 18, '18:00', '19:00');
    const two = session(a.id, 18, '19:10', '20:00');
    updateBlock(db, two.id, { pinned: true }, { clock: noon });
    const { moves } = lateProposal(db, { minutes: 15, clock: time(17, 55) });
    assert.deepEqual(applyMoves(db, moves, { clock: noon }), { moved: 2 });
    assert.deepEqual([getBlock(db, one.id), getBlock(db, two.id)].map((b) => [short(b), b.pinned]), [['18 18:15-19:15', 0], ['18 19:25-20:15', 1]]);
    // Something else took the slot since.
    const again = lateProposal(db, { minutes: 15, clock: time(17, 55) }).moves;
    event('Visitor', 18, '20:20', '20:40');
    assert.throws(() => applyMoves(db, again, { clock: noon }), /run into "Visitor"/);
    assert.equal(short(getBlock(db, one.id)), '18 18:15-19:15');
    updateBlock(db, one.id, { status: 'skipped' }, { clock: noon });
    assert.throws(() => applyMoves(db, [again[0]], { clock: noon }), /changed in the meantime/);
    assert.throws(() => applyMoves(db, [], { clock: noon }), /Nothing to move/);
  });
});

describe('finish now', () => {
  it('ends the session now and frees the rest', () => {
    const s = session(task().id, 18, '18:00', '19:30');
    const f = finishNow(db, s.id, { clock: time(18, 47) });
    assert.deepEqual([short(f), f.status, f.freed_minutes, f.pinned], ['18 18:00-18:45', 'done', 45, 0]);
    assert.throws(() => finishNow(db, s.id, { clock: time(18, 50) }), /not running/);
  });

  it('works in the first and last minute, and only while it runs', () => {
    const t = task();
    const first = session(t.id, 18, '18:00', '19:30');
    assert.throws(() => finishNow(db, first.id, { clock: time(17, 59) }), /not running/);
    assert.throws(() => finishNow(db, first.id, { clock: time(19, 30) }), /not running/);
    assert.equal(finishNow(db, first.id, { clock: time(18, 0) }).minutes, 5);
    const last = session(t.id, 18, '20:00', '21:00');
    assert.deepEqual([finishNow(db, last.id, { clock: time(20, 59) }).minutes, getBlock(db, last.id).status], [60, 'done']);
    assert.throws(() => finishNow(db, event('Dinner', 18, '18:00', '19:00').id, { clock: time(18, 30) }), /only a work session/);
  });
});

describe('after a skip', () => {
  it('offers the next free time, not the one just skipped', () => {
    const t = task({ due_date: '2027-01-19' });
    const s = session(t.id, 18, '18:00', '19:30');
    updateBlock(db, s.id, { status: 'skipped' }, { clock: noon });
    const { slot } = nextSlotFor(db, s.id, { clock: noon });
    assert.deepEqual([short(slot), slot.after_due], ['18 19:30-21:00', false]);
    event('Game', 18, '19:40', '21:00');
    event('Game', 19, '18:00', '21:00');
    const later = nextSlotFor(db, s.id, { clock: noon }).slot;
    assert.deepEqual([short(later), later.after_due], ['20 18:00-19:30', true]);
    const again = bookAgain(db, s.id, later, { clock: noon });
    assert.deepEqual([again.status, again.task_id, short(again)], ['planned', t.id, '20 18:00-19:30']);
    assert.equal(getBlock(db, s.id).status, 'skipped');
  });

  it('offers nothing for finished work or when nothing is free', () => {
    const t = task();
    const s = session(t.id, 18, '07:00', '11:00');
    assert.deepEqual(nextSlotFor(db, s.id, { clock: noon }), { slot: null }, 'no day has room for four hours');
    updateTask(db, t.id, { status: 'done' }, { clock: noon });
    assert.deepEqual(nextSlotFor(db, s.id, { clock: noon }), { slot: null });
    // Two sessions for one hour of work: skipping one leaves enough.
    const full = task({ title: 'Quiz', estimate_minutes: 60 });
    const extra = session(full.id, 18, '18:00', '19:00');
    session(full.id, 19, '18:00', '19:00');
    updateBlock(db, extra.id, { status: 'skipped' }, { clock: noon });
    assert.deepEqual(nextSlotFor(db, extra.id, { clock: noon }), { slot: null });
  });

  it('uses the time a break frees', () => {
    createRecurring(db, { title: 'Lab', freq: 'weekly', weekdays: ['mon', 'tue', 'wed', 'thu'], start_time: '18:00', end_time: '21:00', start_date: '2027-01-01', pauses: true });
    createBreak(db, { title: 'Holiday', start_date: '2027-01-20' });
    const s = session(task().id, 18, '09:00', '10:00');
    assert.equal(short(nextSlotFor(db, s.id, { clock: noon }).slot), '20 18:00-19:00');
  });
});
