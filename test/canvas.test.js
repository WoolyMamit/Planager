// Due dates from Canvas. The sample feed (test/fixtures/canvas.ics) was written
// by the calendar library Canvas uses, following Canvas's own code. Everything
// in it is made up.

process.env.TZ = 'America/New_York';

import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import { beforeEach, describe, it } from 'node:test';
import { canvasStatus, checkAddress, createCanvas, dueItems, newsSeen, setCourse, syncFeed } from '../src/core/canvas.js';
import { momentOf, plainText, readCalendar } from '../src/core/ical.js';
import { getCalendar } from '../src/core/overview.js';
import { proposeSessions } from '../src/core/planning.js';
import { createProject, updateProject } from '../src/core/projects.js';
import { takeReminders } from '../src/core/reminders.js';
import { createBlock } from '../src/core/schedule.js';
import { getSettings } from '../src/core/settings.js';
import { createTask, deleteTask, getTask, listTasks, updateTask } from '../src/core/tasks.js';
import { routes } from '../src/api.js';
import { openDb } from '../src/db.js';
import { createServer } from '../src/server.js';

const SAMPLE = fs.readFileSync(new URL('./fixtures/canvas.ics', import.meta.url), 'utf8');
const SECRET = 'user_Xy12AbCdEfGh34567890';
const ADDRESS = `https://school.instructure.com/feeds/calendars/${SECRET}.ics`;
// Thursday 2027-01-14 10:00 in New York.
const clock = new Date(2027, 0, 14, 10, 0);
const on = (day, h = 10) => new Date(2027, 0, day, h, 0);

/** A feed the way Canvas writes it. `at` is "20270122" (11:59 PM that day) or "20270125T150000Z". */
function feed(items) {
  const events = items.map(({ id, title, at, course = 101, code = 'MATH-221-001', uid = `assignment-${id}`, page = `assignment_${id}`, text }) => [
    'BEGIN:VEVENT', `UID:event-${uid}`, /T/.test(at) ? `DTSTART:${at}` : `DTSTART;VALUE=DATE;VALUE=DATE:${at}`,
    ...(text ? [`DESCRIPTION:${text}`] : []), `SUMMARY:${title} [${code}]`,
    `URL;VALUE=URI:https://school.instructure.com/calendar?include_contexts=course_${course}&month=01&year=2027#${page}`, 'END:VEVENT',
  ].join('\r\n'));
  return ['BEGIN:VCALENDAR', 'VERSION:2.0', ...events, 'END:VCALENDAR', ''].join('\r\n');
}

let db;
beforeEach(() => {
  db = openDb(':memory:');
});
const sync = (items, at = clock) => syncFeed(db, typeof items === 'string' ? items : feed(items), { clock: at });
const open = () => listTasks(db, { clock }).map((t) => `${t.title} ${t.due_date}${t.due_time ? ` ${t.due_time}` : ''}`);
const news = () => canvasStatus(db, { clock }).news;
const only = () => {
  const list = listTasks(db, { status: 'all', clock });
  assert.equal(list.length, 1);
  return list[0];
};
const ps = (extra = {}) => ({ id: 1, title: 'Problem Set 1', at: '20270122', ...extra });

describe('reading a calendar', () => {
  it('unfolds, unescapes and survives other line endings', () => {
    for (const text of [SAMPLE, SAMPLE.replaceAll('\r\n', '\n'), `\uFEFF${SAMPLE}`]) {
      const events = readCalendar(text);
      assert.equal(events.length, 12);
      assert.equal(plainText(events[1].DESCRIPTION.value), 'Section 1.2, exercises 3, 7 and 11; show your work.\nHand in one PDF.\nLate work loses 10% a day.');
      assert.equal(events[1].URL.value, 'https://school.instructure.com/calendar?include_contexts=course_101&month=01&year=2027#assignment_5002');
    }
    assert.equal(readCalendar('<!doctype html><title>Log in</title>'), null);
    assert.deepEqual(readCalendar('BEGIN:VCALENDAR\nBEGIN:VEVENT\nSUMMARY:Cut off'), []);
    const alarm = readCalendar('BEGIN:VCALENDAR\nBEGIN:VEVENT\nBEGIN:VALARM\nSUMMARY:Alarm\nEND:VALARM\nSUMMARY:Event\nEND:VEVENT\nEND:VCALENDAR');
    assert.equal(alarm[0].SUMMARY.value, 'Event');
  });

  it("turns any clock into this computer's", () => {
    const at = (value, params = {}) => Object.values(momentOf({ value, params }) ?? {}).join(' ').trim();
    assert.equal(at('20270125T150000Z'), '2027-01-25 10:00');
    assert.equal(at('20270715T150000Z'), '2027-07-15 11:00', 'summer time');
    assert.equal(at('20270125T150000', { TZID: 'UTC' }), '2027-01-25 10:00');
    assert.equal(at('20270314T093000', { TZID: 'America/Los_Angeles' }), '2027-03-14 12:30', 'the day the clocks change');
    assert.equal(at('20270125T150000', { TZID: 'Nowhere/Land' }), '2027-01-25 15:00');
    assert.equal(at('20270125T150000'), '2027-01-25 15:00');
    assert.equal(at('20270122'), '2027-01-22');
    for (const bad of ['', 'soon', '20271322', '20270122T2500', '2027-01-22']) assert.equal(momentOf({ value: bad, params: {} }), null, bad);
  });

  it('finds the due dates in the sample, and only those', () => {
    assert.deepEqual(dueItems(readCalendar(SAMPLE)).map((i) => [i.key, i.title, i.due_date, i.due_time, i.course.code]), [
      ['assignment-5001', 'MATH 221 Problem Set 1', '2027-01-09', null, 'MATH-221-001'],
      ['assignment-5002', 'MATH 221 Problem Set 2', '2027-01-22', null, 'MATH-221-001'],
      ['assignment-5003', 'MATH 221 Read [Chapter 3] before class', '2027-01-25', '10:00', 'MATH-221-001'],
      ['assignment-6001', 'CHEM 101 Lab 1: Density, "significant" figures & error \u2014 é', '2027-01-28', '14:30', 'CHEM 101 LAB 003'],
      ['assignment-6002', 'CHEM 101 Midnight quiz', '2027-02-01', null, 'CHEM 101 LAB 003'], // midnight ends the day before
      ['assignment-7001', 'HIST 210 Essay 1', '2027-02-05', null, '2027SP HIST210-02'], // "(1 student)" is the extension
      ['assignment-7002', 'HIST 210 Map quiz (makeup)', '2027-02-09', '13:00', '2027SP HIST210-02'],
      ['sub-assignment-9101', 'HIST 210 Week 3 discussion Reply to Topic', '2027-01-29', null, '2027SP HIST210-02'],
      ['sub-assignment-9102', 'HIST 210 Week 3 discussion Required Replies (2)', '2027-01-31', null, '2027SP HIST210-02'],
    ]);
    assert.equal(dueItems(readCalendar(SAMPLE))[1].url, 'https://school.instructure.com/courses/101/assignments/5002');
    const [odd] = dueItems(readCalendar(feed([{ id: 4, title: 'Quiz (Unit 1) (Section 2 (Evening))', at: '20270122', uid: 'assignment-override-9', code: 'ART [Studio]' }])));
    assert.deepEqual([odd.title, odd.course.code], ['ART [Studio] Quiz (Unit 1)', 'ART [Studio]']);
  });

  it('calls a task after its course, because every course has a Quiz 1', () => {
    const named = (code, title = 'Quiz 1') => dueItems(readCalendar(feed([{ id: 1, title, at: '20270122', code }])))[0].title;
    for (const [code, name] of [
      ['MATH-221-001', 'MATH 221'], ['2027SP HIST210-02', 'HIST 210'], ['SP27-MATH-221', 'MATH 221'], ['FALL2027MATH221', 'MATH 221'], ['Fall 2027 MATH 221', 'MATH 221'],
      ['CS 18000', 'CS 18000'], ['CS50', 'CS 50'], ['6.042', '6.042'], ['MATH 1A', 'MATH 1A'], ['CHEM 101L-003', 'CHEM 101L'], ['AFAM/ENGL 210', 'ENGL 210'], ['Library training', 'Library training'],
    ]) assert.equal(named(code), `${name} Quiz 1`, code);
    assert.equal(named('Introduction to Psychology, Spring Section'), 'Quiz 1', 'too long to go in front');
    assert.equal(named('MATH-221-001', 'MATH221: Quiz 3'), 'MATH221: Quiz 3', 'it says so already');
  });
});

describe('Canvas tasks', () => {
  it('come in once, under the right project, without what is over', () => {
    const [math, chem] = ['MATH 221 Calculus II', 'CHEM 101'].map((title) => createProject(db, { title }));
    createProject(db, { title: 'Robotics club' });
    assert.deepEqual(sync(SAMPLE), { added: 8, changed: 0, gone: 0, past: 1, items: 9, courses: 3 });
    const list = listTasks(db, { clock });
    assert.equal(list.find((t) => t.title.endsWith('Problem Set 1')), undefined, 'due before today');
    const two = list.find((t) => t.title === 'MATH 221 Problem Set 2');
    assert.deepEqual([two.due_date, two.project_id, two.canvas], ['2027-01-22', math.id, { url: 'https://school.instructure.com/courses/101/assignments/5002', gone: false }]);
    assert.match(two.description, /^Section 1\.2, exercises 3/);
    assert.equal(list.find((t) => t.title.startsWith('CHEM 101 Lab 1')).project_id, chem.id);
    assert.equal(list.find((t) => t.title === 'HIST 210 Essay 1').project_id, null, 'no project fits');
    assert.deepEqual(sync(SAMPLE), { added: 0, changed: 0, gone: 0, past: 0, items: 9, courses: 3 });
    assert.equal(listTasks(db, { clock }).length, 8);
    assert.equal(getCalendar(db, '2027-01-25', '2027-01-25', { clock }).tasks_due[0].due_time, '10:00');
  });

  it("follow the teacher's changes", () => {
    sync([ps({ text: 'Odd ones' })]);
    newsSeen(db);
    sync([ps({ title: 'Problem Set 1 (revised)', at: '20270120T150000Z', text: 'Even ones' })]);
    const t = only();
    assert.deepEqual([t.title, t.due_date, t.due_time, t.description], ['MATH 221 Problem Set 1 (revised)', '2027-01-20', '10:00', 'Even ones']);
    assert.deepEqual(news().moved.map((n) => [n.title, n.was_date, n.was_time, n.due_date, n.due_time]), [['MATH 221 Problem Set 1 (revised)', '2027-01-22', null, '2027-01-20', '10:00']]);
    // Twice before you looked: told from where you knew it. Back again: nothing to tell.
    sync([ps({ at: '20270126' })]);
    assert.deepEqual(news().moved.map((n) => [n.was_date, n.due_date]), [['2027-01-22', '2027-01-26']]);
    sync([ps({ at: '20270122' })]);
    assert.deepEqual(news().moved, []);
  });

  it('keep what you changed, unless the teacher moves the date to before yours', () => {
    sync([ps({ text: 'Odd ones' })]);
    const { id } = only();
    updateTask(db, id, { title: 'PS 1', description: 'My notes', due_date: '2027-01-19' }, { clock });
    sync([ps({ title: 'Problem Set One', at: '20270125', text: 'Even ones' })]);
    assert.deepEqual([only().title, only().description, only().due_date], ['PS 1', 'My notes', '2027-01-19'], 'later: your own date still works');
    sync([ps({ title: 'Problem Set One', at: '20270118', text: 'Even ones' })]);
    assert.equal(only().due_date, '2027-01-18', 'earlier: yours would be too late');
  });

  it('stay the same task through an extension, also one part of a discussion', () => {
    sync([ps(), { id: 9101, title: 'Week 3 Reply to Topic', at: '20270129', uid: 'sub-assignment-9101', page: 'assignment_7003' }, { id: 9102, title: 'Week 3 Required Replies (2)', at: '20270131', uid: 'sub-assignment-9102', page: 'assignment_7003' }]);
    const ids = listTasks(db, { clock }).map((t) => t.id).sort();
    sync([
      ps({ title: 'Problem Set 1 (1 student)', uid: 'assignment-override-55', at: '20270128' }),
      { id: 9101, title: 'Week 3 Reply to Topic (1 student)', at: '20270202', uid: 'assignment-override-56', page: 'assignment_7003' },
      { id: 9102, title: 'Week 3 Required Replies (2) (1 student)', at: '20270204', uid: 'assignment-override-57', page: 'assignment_7003' },
    ]);
    assert.deepEqual(listTasks(db, { clock }).map((t) => t.id).sort(), ids);
    assert.deepEqual(open(), ['MATH 221 Problem Set 1 2027-01-28', 'MATH 221 Week 3 Reply to Topic 2027-02-02', 'MATH 221 Week 3 Required Replies (2) 2027-02-04']);
    assert.deepEqual(news().gone, []);
  });

  it('never take a new one with an old title for the finished one', () => {
    sync([{ id: 1, title: 'Reading response', at: '20270115' }]);
    updateTask(db, only().id, { status: 'done' }, { clock });
    // Weeks later the first has left the feed, and another of the same name is there.
    sync([{ id: 2, title: 'Reading response', at: '20270326' }], new Date(2027, 2, 20, 9, 0));
    assert.deepEqual(open(), ['MATH 221 Reading response 2027-03-26']);
  });

  it('stay deleted when you delete them', () => {
    sync([ps(), ps({ id: 2, title: 'Problem Set 2' })]);
    deleteTask(db, listTasks(db, { clock })[0].id);
    sync([ps({ at: '20270130' }), ps({ id: 2, title: 'Problem Set 2' })]);
    assert.deepEqual(open(), ['MATH 221 Problem Set 2 2027-01-22']);
  });

  it('stay finished, and are right again when reopened', () => {
    sync([ps()]);
    const { id } = only();
    updateTask(db, id, { status: 'done' }, { clock });
    newsSeen(db);
    sync([ps({ at: '20270129' })]);
    assert.equal(getTask(db, id).status, 'done');
    assert.deepEqual(news().moved, []);
    assert.equal(updateTask(db, id, { status: 'open' }, { clock }).due_date, '2027-01-29');
  });

  it('say so when Canvas no longer lists them, and are never deleted for it', () => {
    sync([ps(), ps({ id: 2, title: 'Problem Set 2' })]);
    newsSeen(db);
    assert.equal(sync([ps({ id: 2, title: 'Problem Set 2' })]).gone, 1);
    const t = listTasks(db, { clock }).find((x) => x.title === 'MATH 221 Problem Set 1');
    assert.equal(t.canvas.gone, true);
    assert.deepEqual(news().gone.map((n) => n.title), ['MATH 221 Problem Set 1']);
    assert.equal(sync([ps({ id: 2, title: 'Problem Set 2' })]).gone, 0, 'told once');
    sync([ps(), ps({ id: 2, title: 'Problem Set 2' })]);
    assert.equal(getTask(db, t.id).canvas.gone, false);
    assert.deepEqual(news().gone, []);
    // Between semesters Canvas lists nothing at all. That says nothing about any one of them.
    assert.deepEqual(sync([]), { added: 0, changed: 0, gone: 0, past: 0, items: 0, courses: 0 });
    // One that was due already leaves the feed after a month. That is not news either.
    assert.equal(sync([ps({ id: 2, title: 'Problem Set 2', at: '20270322' })], new Date(2027, 1, 25)).gone, 0);
  });

  it('are the ones you had typed in yourself, where the names match', () => {
    const math = createProject(db, { title: 'MATH 221' });
    const typed = createTask(db, { title: 'problem set 1', project_id: math.id, estimate_minutes: 90 }, { clock });
    const other = createTask(db, { title: 'Problem Set 2', due_date: '2027-01-30', project_id: math.id }, { clock });
    sync([ps({ text: 'Odd ones' }), ps({ id: 2, title: 'Problem Set 2' })]);
    const t = getTask(db, typed.id);
    assert.deepEqual([t.title, t.due_date, t.description, t.estimate_minutes, !!t.canvas], ['problem set 1', '2027-01-22', 'Odd ones', 90, true]);
    assert.equal(getTask(db, other.id).canvas, undefined, 'another date, so perhaps another thing');
    assert.equal(listTasks(db, { clock }).length, 3);
    assert.deepEqual(news().new.map((n) => [n.course, n.count]), [['MATH 221', 1]]);
  });

  it('know yours with the course in its name or without', () => {
    const full = createTask(db, { title: 'Math 221: problem set 1' }, { clock });
    const bare = createTask(db, { title: 'Problem set 2', due_date: '2027-01-22' }, { clock });
    const loose = createTask(db, { title: 'Problem set 3' }, { clock });
    const chem = createTask(db, { title: 'CHEM 101 Problem Set 1', due_date: '2027-01-22' }, { clock });
    sync([1, 2, 3].map((id) => ps({ id, title: `Problem Set ${id}` })));
    assert.deepEqual([full, bare, loose, chem].map((t) => !!getTask(db, t.id).canvas), [true, true, false, false], 'no date, no course, no project: that could be any');
    assert.equal(listTasks(db, { clock }).length, 5);
  });

  it('take a title that comes back every week for the next one due', () => {
    const typed = createTask(db, { title: 'MATH 221 Reading response' }, { clock });
    sync([{ id: 3, at: '20270305' }, { id: 1, at: '20270122' }, { id: 2, at: '20270212' }].map((x) => ps({ ...x, title: 'Reading response' })));
    assert.deepEqual([getTask(db, typed.id).due_date, listTasks(db, { clock }).length], ['2027-01-22', 3]);
  });

  it('do not bring back what you had typed in and finished', () => {
    const typed = createTask(db, { title: 'Problem Set 1', due_date: '2027-01-22' }, { clock });
    updateTask(db, typed.id, { status: 'done' }, { clock });
    sync([ps()]);
    assert.deepEqual([only().id, only().status], [typed.id, 'done']);
    assert.deepEqual(news().new, []);
  });

  it('need no time on the calendar until four weeks before, unless you gave them an estimate', () => {
    sync([ps(), ps({ id: 2, title: 'Midterm paper', at: '20270211' }), ps({ id: 3, title: 'Final paper', at: '20270212' })]);
    const waiting = () => listTasks(db, { unscheduledOnly: true, clock }).map((t) => t.title);
    assert.deepEqual(waiting(), ['MATH 221 Problem Set 1', 'MATH 221 Midterm paper']);
    updateTask(db, listTasks(db, { clock })[2].id, { estimate_minutes: 600 }, { clock });
    assert.deepEqual(waiting(), ['MATH 221 Problem Set 1', 'MATH 221 Midterm paper', 'MATH 221 Final paper']);
    const own = createTask(db, { title: 'My own', due_date: '2027-05-01' }, { clock });
    assert.equal(getTask(db, own.id, { clock }).needs_scheduling, true, 'what you typed yourself always does');
  });

  it('bring what came and went while Compass was closed', () => {
    sync([ps()]);
    sync([ps(), ps({ id: 2, title: 'Quiz', at: '20270118' })], on(25));
    assert.deepEqual(open(), ['MATH 221 Quiz 2027-01-18', 'MATH 221 Problem Set 1 2027-01-22'], 'overdue, but you never saw it');
  });
});

describe('Canvas courses', () => {
  const courses = () => canvasStatus(db, { clock }).courses.map((c) => [c.code, c.project_title, c.use, c.open_tasks]);

  it('find their project by its code, and only when it is clear', () => {
    const tries = [
      ['MATH 221', 'MATH-221-001', true], ['Math 221: Calculus', '2027SP MATH221.001', true], ['MATH 22', 'MATH-221-001', false], ['MATH 221', 'MATH-2210-001', false],
      ['CHEM 101L', 'CHEM 101 LAB 003', false], ['CHEM 101L', 'CHEM 101L-003', true], ['CHEM 101', 'CHEM 101 LAB 003', true], ['Biology', 'BIO 110', false], ['Library Orientation', 'library-orientation', true],
    ];
    for (const [title, code, fits] of tries) {
      db = openDb(':memory:');
      createProject(db, { title });
      sync([ps({ code })]);
      assert.equal(courses()[0][1], fits ? title : null, `${title} and ${code}`);
    }
  });

  it('wait for you when two projects fit, and prefer the one with the letter', () => {
    createProject(db, { title: 'CHEM 101' });
    createProject(db, { title: 'CHEM 101L' });
    sync([ps({ code: 'CHEM 101L-003' }), ps({ id: 2, course: 102, code: 'CHEM 101-001' })]);
    assert.deepEqual(courses(), [['CHEM 101-001', 'CHEM 101', true, 1], ['CHEM 101L-003', 'CHEM 101L', true, 1]]);
    db = openDb(':memory:');
    createProject(db, { title: 'MATH 221' });
    createProject(db, { title: 'MATH 221 tutoring' });
    sync([ps()]);
    assert.deepEqual(courses(), [['MATH-221-001', null, true, 1]]);
  });

  it('get a project made later, and then its tasks do too', () => {
    sync([ps()]);
    assert.equal(only().project_id, null);
    const math = createProject(db, { title: 'MATH 221' });
    sync([ps()]);
    assert.equal(only().project_id, math.id);
    updateProject(db, math.id, { status: 'archived' });
    sync([ps(), ps({ id: 2, course: 105, code: 'MATH-221-002', title: 'Other' })]);
    assert.equal(courses()[1][1], null, 'an archived project takes no new course');
  });

  it('go where you put them, and stay there', () => {
    const [math, other] = ['MATH 221', 'Math things'].map((title) => createProject(db, { title }));
    sync([ps()]);
    setCourse(db, '101', { project_id: other.id }, { clock });
    assert.equal(only().project_id, other.id);
    setCourse(db, '101', { project_id: null }, { clock });
    sync([ps()]);
    assert.equal(only().project_id, null, 'none was your choice');
    updateTask(db, only().id, { project_id: math.id }, { clock });
    setCourse(db, '101', { project_id: 'new' }, { clock });
    assert.equal(only().project_id, math.id, 'a task you filed yourself stays');
    assert.equal(courses()[0][1], 'MATH-221-001');
    assert.throws(() => setCourse(db, '999', { project_id: null }), /not found/);
    assert.throws(() => setCourse(db, '101', { project_id: 999 }), /not found/);
  });

  it('can be left out and taken back', () => {
    sync([ps(), ps({ id: 2, title: 'Problem Set 2' }), { id: 3, title: 'Safety training', at: '20270120', course: 200, code: 'TRAINING' }]);
    const worked = listTasks(db, { clock }).find((t) => t.title === 'MATH 221 Problem Set 2');
    createBlock(db, { kind: 'task', task_id: worked.id, start: '2027-01-20T18:00', end: '2027-01-20T19:00' }, { clock });
    deleteTask(db, listTasks(db, { clock }).find((t) => t.title === 'Safety training').id);
    assert.deepEqual(setCourse(db, '101', { use: false }, { clock }), { removed: 1, kept: 1 });
    assert.deepEqual(open(), ['MATH 221 Problem Set 2 2027-01-22'], 'the one with a session stays');
    sync([ps({ at: '20270125' }), ps({ id: 2, title: 'Problem Set 2' })]);
    assert.equal(listTasks(db, { clock }).length, 1);
    setCourse(db, '101', { project_id: null }, { clock });
    sync([ps({ at: '20270125' }), ps({ id: 2, title: 'Problem Set 2' }), { id: 3, title: 'Safety training', at: '20270120', course: 200, code: 'TRAINING' }]);
    assert.deepEqual(open(), ['MATH 221 Problem Set 2 2027-01-22', 'MATH 221 Problem Set 1 2027-01-25']);
  });

  it('take only their own tasks along: never what you typed, wrote in or estimated', () => {
    createTask(db, { title: 'Problem Set 1', due_date: '2027-01-22' }, { clock });
    sync([ps({ text: 'Odd ones' }), ...['Noted', 'Renamed', 'Estimated', 'Plain'].map((title, i) => ps({ id: i + 2, title, text: 'Even ones' }))]);
    const id = (title) => listTasks(db, { clock }).find((t) => t.title.endsWith(title)).id;
    updateTask(db, id('Noted'), { description: 'Even ones. Ask about number 4.' }, { clock });
    updateTask(db, id('Estimated'), { estimate_minutes: 45 }, { clock });
    updateTask(db, id('Renamed'), { title: 'My name for it' }, { clock });
    assert.deepEqual(setCourse(db, '101', { use: false }, { clock }), { removed: 1, kept: 4 });
    assert.deepEqual(listTasks(db, { clock }).map((t) => t.title).sort(), ['MATH 221 Estimated', 'MATH 221 Noted', 'My name for it', 'Problem Set 1']);
    // Left out means left alone: no news about it, moved or gone.
    sync([ps({ at: '20270125' }), { id: 50, title: 'Lab 1', at: '20270120', course: 102, code: 'CHEM 101' }]);
    assert.equal(getTask(db, id('Problem Set 1')).due_date, '2027-01-22');
    assert.deepEqual([news().moved, news().gone, news().new.map((n) => n.course)], [[], [], ['CHEM 101']]);
  });

  it('are one line in the news when you drop the class, or when a teacher moves everything', () => {
    const lab = { id: 50, title: 'Lab 1', at: '20270120', course: 102, code: 'CHEM 101' };
    const sets = (shift) => Array.from({ length: 12 }, (_, i) => ps({ id: i + 1, title: `Problem Set ${i + 1}`, at: `202702${String(i + 1 + shift).padStart(2, '0')}` }));
    sync([...sets(0), lab]);
    newsSeen(db);
    assert.equal(sync([...sets(7), lab]).changed, 12);
    assert.equal(news().moved.length, 12);
    newsSeen(db);
    assert.equal(sync([...sets(7).slice(2), lab]).gone, 2);
    assert.deepEqual(news().gone.map((n) => [n.course, n.count, n.listed]), [['MATH-221-001', 2, true]], 'the course is still there');
    assert.equal(sync([lab]).gone, 10);
    assert.deepEqual(news().gone.map((n) => [n.course, n.count, n.listed]), [['MATH-221-001', 12, false]]);
    assert.deepEqual(setCourse(db, '101', { use: false }, { clock }), { removed: 12, kept: 0 });
    assert.deepEqual([news().gone, courses()], [[], [['CHEM 101', null, true, 1]]]);
  });

  it('show up by themselves once the semester starts, and leave when there is nothing left to do', () => {
    createProject(db, { title: 'MATH 221' });
    assert.equal(sync([], on(4)).items, 0);
    assert.deepEqual(courses(), []);
    // In January Canvas still lists last month's finals.
    assert.deepEqual(sync([{ id: 90, title: 'Final exam', at: '20261214', course: 90, code: 'OLD 100' }], on(5)).added, 0);
    assert.deepEqual([courses(), open()], [[], []]);
    assert.equal(sync([ps({ at: '20270118' }), ps({ id: 2, title: 'Syllabus quiz', at: '20270122' })], on(19)).added, 2);
    assert.deepEqual(courses(), [['MATH-221-001', 'MATH 221', true, 2]]);
  });
});

describe('the connection', () => {
  const answer = (text, { status = 200 } = {}) => () => new Response(text, { status });
  const asked = [];
  const make = (reply, at = clock) => createCanvas(db, { clock: at, fetch: async (url, o) => (asked.push([url, o]), typeof reply === 'function' ? reply() : reply) });
  const failing = (code) => () => {
    throw Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error(`connect ${code} ${ADDRESS}`), { code }) });
  };

  it('takes the address as people paste it, and nothing else', () => {
    for (const good of [ADDRESS, `  ${ADDRESS}\n`, ADDRESS.replace('https', 'webcal'), `${ADDRESS}#x`, 'https://canvas.school.edu/feeds/calendars/user_abc.ics']) assert.match(checkAddress(good), /^https:\/\/[\w.]+\/feeds\/calendars\/user_\w+\.ics$/);
    for (const bad of ['', 'canvas', 'https://school.instructure.com/calendar', ADDRESS.replace('https', 'http'), 'file:///etc/passwd', 'https://school.instructure.com/feeds/calendars/../../x.ics', `https://evil.example/${ADDRESS}`]) {
      assert.throws(() => checkAddress(bad), /In Canvas, open Calendar, press Calendar Feed/, bad);
    }
    assert.equal(checkAddress(ADDRESS.replace('https://', 'https://name:pass@')), ADDRESS);
  });

  it('connects, checks and disconnects, and the tasks stay', async () => {
    const canvas = make(answer(SAMPLE));
    assert.equal((await canvas.connect(ADDRESS)).added, 8);
    assert.deepEqual([canvas.changes, asked[0][0], asked[0][1].headers['User-Agent']], [1, ADDRESS, 'Compass planner']);
    const s = canvas.status();
    assert.deepEqual([s.connected, s.host, s.checked_at, s.error, s.stale, s.courses.length], [true, 'school.instructure.com', '2027-01-14T10:00', null, false, 3]);
    await canvas.check();
    assert.equal(canvas.changes, 1, 'nothing new, nothing to draw again');
    canvas.disconnect();
    assert.deepEqual([canvas.status().connected, canvas.status().host], [false, null]);
    assert.equal(listTasks(db, { clock }).length, 8);
    await assert.rejects(canvas.check(), /not connected/);
    assert.equal((await canvas.connect(ADDRESS)).added, 0, 'and connecting again makes no second copies');
  });

  it('says what went wrong, keeps the last good look, and never shows the address', async () => {
    const said = [];
    for (const [reply, message] of [
      [answer('<html>Unauthorized</html>', { status: 400 }), /does not accept this address/], [answer('<html>Log in</html>'), /does not give a calendar/], [answer('', { status: 503 }), /error 503/],
      [failing('ENOTFOUND'), /cannot be found/], [failing('ECONNREFUSED'), /could not be reached/], [failing('ERR_INTERNET_DISCONNECTED'), /no internet connection/],
      [() => { throw Object.assign(new Error('The operation was aborted due to timeout'), { name: 'TimeoutError' }); }, /took too long/],
    ]) {
      await assert.rejects(make(reply).connect(ADDRESS), (err) => said.push(err.message) && message.test(err.message));
      assert.equal(canvasStatus(db).connected, false, 'one that does not work is not kept');
    }
    await make(answer(SAMPLE)).connect(ADDRESS);
    const broken = make(failing('ENOTFOUND'), on(15));
    await assert.rejects(broken.check());
    assert.deepEqual([broken.status().error, broken.status().checked_at, broken.status().stale], ['school.instructure.com cannot be found. Check the address and your internet connection.', '2027-01-14T10:00', false]);
    assert.equal(canvasStatus(db, { clock: on(17) }).stale, true, 'three days without an answer');
    await make(answer(SAMPLE), on(17)).check();
    assert.deepEqual([canvasStatus(db, { clock: on(17) }).error, canvasStatus(db, { clock: on(17) }).stale], [null, false]);
    for (const text of [...said, JSON.stringify(canvasStatus(db)), JSON.stringify(getSettings(db)), JSON.stringify(listTasks(db))]) assert.ok(!text.includes(SECRET), text.slice(0, 80));
  });

  it('looks by itself every two hours, one look at a time', async () => {
    assert.equal(await make(answer(SAMPLE)).checkIfDue(), null, 'not connected');
    await make(answer(SAMPLE)).connect(ADDRESS);
    assert.equal(await make(answer(SAMPLE), on(14, 11)).checkIfDue(), null);
    assert.equal((await make(answer(SAMPLE), on(14, 12)).checkIfDue()).items, 9);
    assert.equal(await make(failing('ENOTFOUND'), on(15)).checkIfDue(), null, 'a failure is for the status, not a crash');
    asked.length = 0;
    const canvas = make(answer(SAMPLE), on(15));
    await Promise.all([canvas.check(), canvas.check()]);
    assert.equal(asked.length, 1);
  });

  it('gives up on a Canvas that never answers, or stops halfway, and can look again after', async () => {
    await make(answer(SAMPLE)).connect(ADDRESS);
    const halfway = () => new Response(new ReadableStream({ start: (c) => c.enqueue(new TextEncoder().encode('BEGIN:VCALENDAR')) }));
    for (const reply of [() => new Promise(() => {}), halfway]) {
      let hang = true;
      const canvas = createCanvas(db, { clock, timeout: 40, fetch: async () => (hang ? reply() : answer(SAMPLE)()) });
      await assert.rejects(canvas.check(), /took too long to answer/);
      hang = false;
      assert.equal((await canvas.check()).items, 9);
    }
    const flood = () => new Response(new ReadableStream({ pull: (c) => c.enqueue(new Uint8Array(4 * 1024 * 1024)) }));
    await assert.rejects(make(flood).check(), /too big to read/);
  });

  it('takes in nothing once you have disconnected', async () => {
    await make(answer(feed([ps()]))).connect(ADDRESS);
    let release;
    const canvas = createCanvas(db, { clock, fetch: () => new Promise((r) => (release = () => r(answer(SAMPLE)()))) });
    const look = canvas.check();
    await new Promise((r) => setTimeout(r, 5));
    canvas.disconnect();
    release();
    await assert.rejects(look, /connection to Canvas changed/);
    assert.equal(listTasks(db, { clock }).length, 1);
    assert.deepEqual([canvas.status().connected, canvas.status().error], [false, null]);
  });

  it('starts over at another school', async () => {
    await make(answer(SAMPLE)).connect(ADDRESS);
    await make(answer(feed([ps({ id: 5002, title: 'Something else' })]))).connect('https://other.instructure.com/feeds/calendars/user_zz.ics');
    const list = listTasks(db, { clock });
    assert.deepEqual([list.length, list.filter((t) => t.canvas).map((t) => t.title)], [9, ['MATH 221 Something else']]);
  });
});

describe('the address', () => {
  it('is in no answer and no log of the whole app', async (t) => {
    let reply = () => new Response(SAMPLE);
    const logged = [];
    t.mock.method(console, 'error', (...a) => logged.push(a.map((x) => x?.stack ?? String(x)).join(' ')));
    // The server answers only to the port it was made for, so find a free one first.
    const probe = net.createServer();
    await new Promise((r) => probe.listen(0, '127.0.0.1', r));
    const { port } = probe.address();
    await new Promise((r) => probe.close(r));
    const app = createServer(db, port, { fetch: async () => reply() });
    await new Promise((r) => app.listen(port, '127.0.0.1', r));
    const all = [];
    const ask = async (method, path, body) => {
      const res = await fetch(`http://127.0.0.1:${port}${path}`, { method, headers: { 'content-type': 'application/json' }, body: body && JSON.stringify(body) });
      const text = await res.text();
      all.push([`${method} ${path}`, res.status, text]);
      return { status: res.status, json: JSON.parse(text) };
    };
    try {
      assert.equal((await ask('POST', '/api/canvas/connect', { address: ADDRESS })).json.found.added > 0, true);
      reply = () => {
        throw Object.assign(new Error(`getaddrinfo ENOTFOUND ${ADDRESS}`), { code: 'ENOTFOUND' });
      };
      assert.equal((await ask('POST', '/api/canvas/check', {})).status, 400);
      reply = () => new Response(`<html>${ADDRESS}</html>`, { status: 500 });
      assert.equal((await ask('POST', '/api/canvas/check', {})).status, 400);
      reply = () => new Response(`<html>${ADDRESS}</html>`);
      assert.equal((await ask('POST', '/api/canvas/connect', { address: ADDRESS })).status, 400);
      assert.equal((await ask('POST', '/api/canvas/connect', { address: ADDRESS.replace('.ics', '.html') })).status, 400);
      const day = 'from=2027-01-01&to=2027-01-31&date=2027-01-14&month=2027-01&q=user';
      for (const r of routes) if (r.method === 'GET') await ask('GET', `${r.pattern.replace(':id', '1')}?${day}`);
    } finally {
      await new Promise((r) => app.close(r));
    }
    assert.ok(all.filter(([, status]) => status === 200).length > 20, 'most of them answer');
    for (const [what, , text] of all) assert.ok(!text.includes(SECRET), what);
    assert.ok(!logged.join('\n').includes(SECRET), 'the log');
  });
});

describe('news that cannot wait for the evening', () => {
  const given = (day, h) => takeReminders(db, { clock: on(day, h) }).map((r) => `${r.title} / ${r.body.replace('\n', ' ')}`);
  const connect = () => db.prepare("INSERT INTO settings (key, value) VALUES ('canvas', ?)").run(JSON.stringify({ connected_at: '2027-01-14T10:00', checked_at: '2027-01-14T10:00' }));

  it('is a notification when something is suddenly due by tomorrow', () => {
    connect();
    sync([ps({ at: '20270115' }), ps({ id: 2, title: 'Problem Set 2' })], on(14, 10));
    assert.deepEqual(given(14, 10), [], 'you were there when you connected it');
    newsSeen(db);
    // At eight in the evening, after the evening reminder.
    assert.deepEqual(given(14, 18), ['Due tomorrow: MATH 221 Problem Set 1 / MATH 221 Problem Set 1']);
    sync([ps({ at: '20270115' }), ps({ id: 2, title: 'Problem Set 2', at: '20270115T140000Z' }), ps({ id: 3, title: 'Pop quiz', at: '20270115' }), ps({ id: 4, title: 'Far away', at: '20270120' })], on(14, 20));
    assert.deepEqual(given(14, 20), ['Now due tomorrow: MATH 221 Problem Set 2 / From Canvas By 09:00', 'New, due tomorrow: MATH 221 Pop quiz / From Canvas']);
    assert.deepEqual(given(14, 21), [], 'once');
  });

  it('comes for something you have not looked at yet when it moves', () => {
    connect();
    sync([ps()], on(14, 11));
    assert.deepEqual(given(14, 11), []);
    createTask(db, { title: 'Laundry', due_date: '2027-01-18' });
    assert.deepEqual(given(17, 18), ['Due tomorrow: Laundry / Laundry']);
    sync([ps({ at: '20270118' })], on(17, 20));
    assert.deepEqual(given(17, 20), ['New, due tomorrow: MATH 221 Problem Set 1 / From Canvas']);
  });

  it('does not say the same thing twice when the evening reminder is still to come', () => {
    connect();
    sync([ps()], on(14, 11));
    sync([ps({ at: '20270118' })], on(17, 20));
    assert.deepEqual(given(17, 20), ['Due tomorrow: MATH 221 Problem Set 1 / MATH 221 Problem Set 1']);
    assert.deepEqual(given(17, 21), []);
    // In the morning, about today, the same.
    sync([ps({ at: '20270118' }), ps({ id: 2, title: 'Pop quiz', at: '20270119' })], on(19, 8));
    assert.deepEqual(given(19, 8), ['Due today: MATH 221 Pop quiz / MATH 221 Pop quiz']);
    assert.deepEqual(given(19, 9), []);
  });

  it('is one notification when a dozen things arrive together', () => {
    connect();
    const quizzes = (n) => Array.from({ length: n }, (_, i) => ps({ id: i + 1, title: `Quiz ${i + 1}`, at: '20270115' }));
    sync(quizzes(5), on(14, 20));
    db.prepare("INSERT INTO reminders_sent (key, at) VALUES ('due:2027-01-15', '2027-01-14T18:00')").run();
    assert.deepEqual(given(14, 20), ['5 due dates from Canvas, by tomorrow / MATH 221 Quiz 1 MATH 221 Quiz 2\nMATH 221 Quiz 3\nand 2 more']);
    assert.deepEqual(given(14, 21), []);
    sync(quizzes(6), on(14, 21));
    assert.deepEqual(given(14, 21), ['New, due tomorrow: MATH 221 Quiz 6 / From Canvas'], 'only the one not told yet');
  });

  it('is left alone when it is over or old', () => {
    connect();
    sync([ps({ at: '20270115T140000Z' })], on(15, 8));
    assert.deepEqual(given(15, 10).filter((t) => t.includes('Canvas')), [], 'it was due at nine');
    db.prepare('DELETE FROM canvas_items').run();
    db.prepare('DELETE FROM tasks').run();
    sync([ps({ at: '20270116' })], on(15, 8));
    assert.deepEqual(given(15, 12).filter((t) => t.includes('Canvas')), [], 'Compass was closed for the hours after it came');
  });
});

describe('the hour something is due', () => {
  it('is in the reminder, and no work is planned after it', () => {
    sync([ps({ at: '20270115T160000Z' })]);
    const [r] = takeReminders(db, { clock: on(14, 18) });
    assert.equal(r.title, 'Due tomorrow: MATH 221 Problem Set 1, 11:00');
    db.prepare('DELETE FROM settings').run();
    // Friday evening hours are 18:00 to 20:00, after it is due. Thursday evening is before.
    const p = proposeSessions(db, only().id, { clock: on(14, 20), minutes: 60 });
    assert.deepEqual([p.sessions.length, p.short_minutes], [1, 0]);
    assert.equal(p.sessions[0].start.slice(0, 10), '2027-01-14');
    const late = proposeSessions(db, only().id, { clock: on(15, 9), minutes: 60 });
    assert.deepEqual([late.sessions, late.short_minutes], [[], 60]);
  });

  it('can be set and cleared, and goes with the date', () => {
    const t = createTask(db, { title: 'Talk', due_date: '2027-01-20', due_time: '9:05' });
    assert.equal(t.due_time, '09:05');
    assert.equal(updateTask(db, t.id, { due_date: '2027-01-21' }).due_time, '09:05');
    assert.equal(updateTask(db, t.id, { due_time: '' }).due_time, null);
    updateTask(db, t.id, { due_time: '10:00' });
    assert.equal(updateTask(db, t.id, { due_date: null }).due_time, null);
    assert.equal(createTask(db, { title: 'No date', due_time: '10:00' }).due_time, null);
    assert.throws(() => updateTask(db, t.id, { due_date: '2027-01-21', due_time: 'noon' }), /HH:MM/);
  });
});
