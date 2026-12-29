// The semester form: one save makes the project, class times and exam of every course.

import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';
import { createBreak, listBreaks } from '../src/core/breaks.js';
import { UserError } from '../src/core/errors.js';
import { addCheckin, createProject, deleteProject, getProject, listProjects } from '../src/core/projects.js';
import { listRecurring, occurrences, updateRecurring } from '../src/core/recurring.js';
import { deleteBlock, listBlocks, updateBlock } from '../src/core/schedule.js';
import { deleteSemester, getSemester, listSemesters, saveSemester, semesterName } from '../src/core/semesters.js';
import { createTask, listTasks } from '../src/core/tasks.js';
import { openDb } from '../src/db.js';

const clock = new Date(2027, 0, 4, 10, 0);
let db;
beforeEach(() => {
  db = openDb(':memory:');
});

const spring = (extra = {}) => ({
  start_date: '2027-01-19',
  end_date: '2027-05-07',
  breaks: [{ title: 'Spring break', start_date: '2027-03-15', end_date: '2027-03-19' }, { title: 'Holiday', start_date: '2027-02-15', end_date: '' }],
  courses: [
    {
      title: 'MATH 221',
      meetings: [
        { weekdays: ['mon', 'wed', 'fri'], start_time: '10:00', end_time: '10:50', room: 'SCI 204' },
        { label: 'discussion', weekdays: ['thu'], start_time: '14:00', end_time: '14:50', room: 'SCI 101' },
      ],
      exam: { date: '2027-05-11', start_time: '08:00', end_time: '10:00', room: 'Gym' },
    },
    { title: 'ONLINE 100', meetings: [{}], exam: { date: '', start_time: '', end_time: '', room: '' } },
    { title: '', meetings: [{ weekdays: [], start_time: '', end_time: '' }] },
  ],
  ...extra,
});
const math = () => listProjects(db, { status: 'all' }).find((p) => p.title === 'MATH 221');
/** The form as it would be sent back unchanged, then edited. */
const reopened = (id, edit) => {
  const s = getSemester(db, id);
  edit?.(s);
  return s;
};

describe('semester setup', () => {
  it('names itself after its first day', () => {
    assert.deepEqual(['2027-01-19', '2027-06-01', '2027-08-25', '2027-12-13'].map(semesterName), ['Spring 2027', 'Summer 2027', 'Fall 2027', 'Winter 2027']);
  });

  it('makes projects, classes, breaks and exams in one save', () => {
    const s = saveSemester(db, null, spring(), { clock });
    assert.equal(s.title, 'Spring 2027');
    assert.deepEqual(listProjects(db, { status: 'all' }).map((p) => p.title), ['MATH 221', 'ONLINE 100']);
    assert.deepEqual(listRecurring(db).map((r) => [r.title, r.start_date, r.end_date, r.notes, r.pauses]), [
      ['MATH 221', '2027-01-19', '2027-05-07', 'SCI 204', 1],
      ['MATH 221 discussion', '2027-01-19', '2027-05-07', 'SCI 101', 1],
    ]);
    assert.deepEqual(listBreaks(db).map((b) => [b.title, b.start_date, b.end_date]), [['Holiday', '2027-02-15', '2027-02-15'], ['Spring break', '2027-03-15', '2027-03-19']]);
    const [exam] = listBlocks(db, '2027-05-11', '2027-05-11');
    assert.deepEqual([exam.kind, exam.title, exam.start, exam.end, exam.notes], ['event', 'MATH 221 final exam', '2027-05-11T08:00', '2027-05-11T10:00', 'Gym']);
    assert.deepEqual(math().final_exam, { block_id: exam.id, start: '2027-05-11T08:00', end: '2027-05-11T10:00', notes: 'Gym' });
    // Classes run from the first day to the last, without the breaks.
    const days = (from, to) => occurrences(db, from, to).map((o) => o.date);
    assert.deepEqual(days('2027-01-11', '2027-01-22'), ['2027-01-20', '2027-01-21', '2027-01-22']);
    assert.deepEqual(days('2027-02-15', '2027-02-17'), ['2027-02-17']);
    assert.deepEqual(days('2027-03-15', '2027-03-21'), []);
    assert.deepEqual(days('2027-05-07', '2027-05-14'), ['2027-05-07']);
    assert.deepEqual(listSemesters(db).map((x) => [x.title, x.course_count, x.last_exam]), [['Spring 2027', 2, '2027-05-11']]);
  });

  it('writes nothing when any line is wrong, and says which', () => {
    const bad = [
      [{ start_date: '' }, /first day of classes/],
      [{ end_date: '2027-01-01' }, /last day of classes is before/],
      [{ end_date: '2029-01-01' }, /longer than a year/],
      [{ breaks: [{ title: 'Spring break', end_date: '2027-03-19' }] }, /Spring break: pick its first day/],
      [{ courses: [{ title: 'BIO', meetings: [{ weekdays: ['mon'], start_time: '10:00' }] }] }, /BIO: fill in when class starts and ends/],
      [{ courses: [{ title: 'BIO', meetings: [{ weekdays: [], start_time: '10:00', end_time: '11:00' }] }] }, /BIO: pick the days/],
      [{ courses: [{ title: 'BIO', meetings: [{ weekdays: ['mon'], start_time: '11:00', end_time: '10:00' }] }] }, /BIO: class ends before/],
      [{ courses: [{ title: 'BIO', meetings: [{ room: 'SCI 1' }] }] }, /BIO: pick the days and times/],
      [{ courses: [{ title: '', meetings: [{ weekdays: ['mon'], start_time: '10:00', end_time: '11:00' }] }] }, /Course 1: give it a name/],
      [{ courses: [{ title: 'BIO', exam: { date: '2027-05-11' } }] }, /BIO: fill in when the final exam/],
      [{ courses: [{ title: 'BIO', exam: { start_time: '08:00', end_time: '10:00' } }] }, /BIO: pick the day of the final exam/],
      [{ courses: [{ title: 'BIO', exam: { date: '2027-01-02', start_time: '08:00', end_time: '10:00' } }] }, /BIO: the final exam is before the semester/],
      [{ courses: Array.from({ length: 21 }, () => ({ title: 'x' })) }, /at most 20 courses/],
      [{ courses: 'all of them' }, UserError],
    ];
    for (const [change, message] of bad) assert.throws(() => saveSemester(db, null, spring(change), { clock }), message, JSON.stringify(change));
    // A good first course does not stay behind when the second is wrong.
    assert.throws(() => saveSemester(db, null, spring({ courses: [spring().courses[0], { title: 'BIO', meetings: [{ weekdays: ['noday'], start_time: '10:00', end_time: '11:00' }] }] }), { clock }));
    for (const t of ['semesters', 'projects', 'recurring_events', 'breaks', 'blocks']) assert.equal(db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get().n, 0, t);
  });

  it('uses the project you already made for a course', () => {
    const mine = createProject(db, { title: 'math 221', description: 'My notes' }, { clock });
    const s = saveSemester(db, null, spring(), { clock });
    assert.equal(s.courses[0].project_id, mine.id);
    assert.equal(getProject(db, mine.id).description, 'My notes');
    assert.equal(getProject(db, mine.id).classes.length, 2);
  });

  it('opens the way it was saved, and saving it again changes nothing', () => {
    const s = saveSemester(db, null, spring(), { clock });
    const before = ['projects', 'recurring_events', 'breaks', 'blocks'].map((t) => db.prepare(`SELECT * FROM ${t}`).all());
    assert.deepEqual(getSemester(db, s.id), s);
    saveSemester(db, s.id, reopened(s.id), { clock });
    assert.deepEqual(['projects', 'recurring_events', 'breaks', 'blocks'].map((t) => db.prepare(`SELECT * FROM ${t}`).all()), before);
  });

  it('shows what was changed elsewhere, and leaves that alone', () => {
    const s = saveSemester(db, null, spring(), { clock });
    const [lecture, discussion] = listRecurring(db);
    // Half a semester, longer notes and a title of its own, all set in Routine.
    updateRecurring(db, lecture.id, { end_date: '2027-03-12', notes: 'SCI 204\nBring a calculator', start_time: '10:05' });
    updateRecurring(db, discussion.id, { title: 'Study group with TA', freq: 'monthly', month_day: 3 });
    const exam = math().final_exam;
    updateBlock(db, exam.block_id, { start: '2027-05-12T13:00', end: '2027-05-12T15:00' }, { clock });

    const form = reopened(s.id);
    const [one, two] = form.courses[0].meetings;
    assert.equal(one.start_time, '10:05');
    assert.equal(one.room, 'SCI 204 Bring a calculator');
    assert.equal(two.label, 'Study group with TA');
    assert.match(two.summary, /Every month/);
    assert.equal(form.courses[0].exam.date, '2027-05-12');

    saveSemester(db, s.id, { ...form, end_date: '2027-05-14' }, { clock });
    const after = Object.fromEntries(listRecurring(db).map((r) => [r.id, r]));
    assert.equal(after[lecture.id].end_date, '2027-03-12');
    assert.equal(after[lecture.id].notes, 'SCI 204\nBring a calculator');
    assert.equal(after[discussion.id].title, 'Study group with TA');
    assert.equal(after[discussion.id].freq, 'monthly');
    assert.equal(after[discussion.id].end_date, '2027-05-14');
  });

  it('changes names, times and rooms, and adds and removes class times', () => {
    const s = saveSemester(db, null, spring(), { clock });
    saveSemester(db, s.id, reopened(s.id, (f) => {
      f.courses[0].title = 'MATH 222';
      f.courses[0].meetings[0].room = 'SCI 300';
      f.courses[0].meetings[1] = { label: 'lab', weekdays: ['tue'], start_time: '09:00', end_time: '10:00', room: '' };
      f.courses[0].exam = null;
      f.courses.push({ title: 'BIO 1', meetings: [{ weekdays: ['tue'], start_time: '13:00', end_time: '14:15' }] });
    }), { clock });
    assert.deepEqual(listRecurring(db).map((r) => [r.title, r.notes]), [['MATH 222 lab', ''], ['MATH 222', 'SCI 300'], ['BIO 1', '']]);
    assert.deepEqual(listProjects(db, { status: 'all' }).map((p) => p.title), ['MATH 222', 'ONLINE 100', 'BIO 1']);
    assert.equal(listBlocks(db, '2027-05-01', '2027-05-30').length, 0);
  });

  it('takes out a dropped course, and keeps its project only when it holds something', () => {
    const s = saveSemester(db, null, spring(), { clock });
    const [a, b] = s.courses.map((c) => c.project_id);
    createTask(db, { title: 'Problem set 1', project_id: a }, { clock });
    saveSemester(db, s.id, { ...reopened(s.id), courses: [], removed_courses: [a, b] }, { clock });
    assert.equal(listRecurring(db).length, 0);
    assert.equal(listBlocks(db, '2027-05-01', '2027-05-30').length, 0);
    assert.deepEqual(listProjects(db, { status: 'all' }).map((p) => [p.title, p.status, p.semester_id]), [['MATH 221', 'archived', undefined]]);
    assert.equal(listTasks(db).length, 1);
    assert.deepEqual(getSemester(db, s.id).courses, []);
  });

  it('adds, changes and removes breaks', () => {
    createBreak(db, { title: 'Last year', start_date: '2026-03-15', end_date: '2026-03-20' });
    const s = saveSemester(db, null, spring(), { clock });
    assert.equal(s.breaks.length, 2, 'breaks outside the semester stay out of the form');
    const [holiday, week] = s.breaks;
    saveSemester(db, s.id, { ...reopened(s.id), breaks: [{ ...week, end_date: '2027-03-20' }, { title: 'Easter', start_date: '2027-03-29' }], removed_breaks: [holiday.id] }, { clock });
    assert.deepEqual(listBreaks(db).map((b) => [b.title, b.end_date]), [['Last year', '2026-03-20'], ['Spring break', '2027-03-20'], ['Easter', '2027-03-29']]);
  });

  it('deletes a semester with its classes and exams, and keeps the breaks', () => {
    const s = saveSemester(db, null, spring(), { clock });
    addCheckin(db, s.courses[1].project_id, { note: 'Enrolled' }, { clock });
    deleteSemester(db, s.id, { clock });
    assert.deepEqual(listSemesters(db), []);
    assert.equal(listRecurring(db).length, 0);
    assert.equal(listBreaks(db).length, 2);
    assert.deepEqual(listProjects(db, { status: 'all' }).map((p) => [p.title, p.status]), [['ONLINE 100', 'archived']]);
    assert.throws(() => getSemester(db, s.id), /not found/);
  });

  it('deleting a course project takes its classes and exam along', () => {
    saveSemester(db, null, spring(), { clock });
    deleteProject(db, math().id);
    assert.equal(listRecurring(db).length, 0);
    assert.equal(listBlocks(db, '2027-05-01', '2027-05-30').length, 0);
    // An exam deleted on the calendar is simply gone from the course.
    const s = saveSemester(db, null, spring({ breaks: [] }), { clock });
    deleteBlock(db, math().final_exam.block_id);
    assert.equal(getSemester(db, s.id).courses[0].exam, null);
    assert.equal(math().final_exam, undefined);
  });
});
