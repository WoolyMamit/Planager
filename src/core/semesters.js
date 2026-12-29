// A semester: its dates, its breaks and its courses, set up in one form. A
// course is made of things Compass already has: a project, a repeating event
// for each time it meets, and one event for the final exam. The form reads them
// back from there, so a class you move in Routine or an exam you drag on the
// calendar shows its new time in the form too.

import { transaction } from '../db.js';
import { breaksBetween, createBreak, deleteBreak, updateBreak } from './breaks.js';
import { NotFoundError, UserError } from './errors.js';
import { createProject, deleteProject, removeCourseTimes, updateProject } from './projects.js';
import { createRecurring, deleteRecurring, listRecurring, updateRecurring } from './recurring.js';
import { createBlock, updateBlock } from './schedule.js';
import { daysBetween, nowLocal, parseClock, parseDate } from './time.js';
import { int, str } from './validate.js';

const MAX_COURSES = 20;
const MAX_MEETINGS = 8;
const LONGEST = 366;

const oneLine = (s) => s.replace(/\s+/g, ' ').trim();
const list = (v, what) => {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v)) throw new UserError(`${what} must be a list`);
  return v;
};

/** "Spring 2027", from the first day. Used when no name is given. */
export function semesterName(date) {
  const [y, m] = date.split('-').map(Number);
  return `${m <= 4 ? 'Spring' : m <= 7 ? 'Summer' : m <= 11 ? 'Fall' : 'Winter'} ${y}`;
}

const examTitle = (course) => `${course} final exam`;
const meetingTitle = (course, label) => (label ? `${course} ${label}` : course);
/** What a class is called besides its course: "lab" for "MATH 221 lab". A title of its own comes back whole. */
const labelOf = (title, course) => (title === course ? '' : title.startsWith(`${course} `) ? title.slice(course.length + 1) : title);

function semesterRow(db, id) {
  const row = db.prepare('SELECT id, title, start_date, end_date FROM semesters WHERE id = ?').get(int(id, 'semester id'));
  if (!row) throw new NotFoundError('Semester', id);
  return row;
}

export function listSemesters(db) {
  return db
    .prepare(
      `SELECT s.id, s.title, s.start_date, s.end_date,
         (SELECT COUNT(*) FROM projects p WHERE p.semester_id = s.id) AS course_count,
         (SELECT MAX(substr(b.end_at, 1, 10)) FROM projects p JOIN blocks b ON b.id = p.exam_id WHERE p.semester_id = s.id) AS last_exam
       FROM semesters s ORDER BY s.start_date DESC, s.id DESC`,
    )
    .all();
}

const coursesOf = (db, semesterId) => db.prepare('SELECT id, title, exam_id FROM projects WHERE semester_id = ? ORDER BY id').all(semesterId);
const blockRow = (db, id) => (id == null ? null : db.prepare('SELECT id, title, start_at AS start, end_at AS end, notes FROM blocks WHERE id = ?').get(id) ?? null);

/** The semester the way the form shows it. */
export function getSemester(db, id) {
  const s = semesterRow(db, id);
  const rules = listRecurring(db);
  return {
    ...s,
    breaks: breaksBetween(db, s.start_date, s.end_date),
    courses: coursesOf(db, s.id).map((p) => {
      const exam = blockRow(db, p.exam_id);
      return {
        project_id: p.id,
        title: p.title,
        meetings: rules.filter((r) => r.project_id === p.id).map((r) => ({
          id: r.id,
          label: labelOf(r.title, p.title),
          weekdays: r.weekdays,
          start_time: r.start_time,
          end_time: r.end_time,
          room: oneLine(r.notes),
          // Changed in Routine to something the form's day buttons cannot say.
          ...(r.freq === 'weekly' ? {} : { summary: r.summary }),
        })),
        exam: exam ? { date: exam.start.slice(0, 10), start_time: exam.start.slice(11), end_time: exam.end.slice(11), room: oneLine(exam.notes) } : null,
      };
    }),
  };
}

function readMeeting(m, course) {
  if (!m || typeof m !== 'object') throw new UserError(`${course}: a class time must be an object`);
  const id = m.id == null || m.id === '' ? null : int(m.id, 'class id');
  if (id && m.summary) return { id, untouched: true };
  const weekdays = list(m.weekdays, 'weekdays');
  const start = str(m.start_time, 'start_time', { max: 10 });
  const end = str(m.end_time, 'end_time', { max: 10 });
  const room = oneLine(str(m.room, 'room', { max: 200 }));
  const label = oneLine(str(m.label, 'label', { max: 60 }));
  if (!weekdays.length && !start && !end) {
    if (room || label) throw new UserError(`${course}: pick the days and times it meets${label ? ` for ${label}` : ''}.`);
    return null; // an empty line, or a course that never meets
  }
  if (!weekdays.length) throw new UserError(`${course}: pick the days it meets.`);
  if (!start || !end) throw new UserError(`${course}: fill in when class starts and ends.`);
  if (parseClock(end, 'end_time') <= parseClock(start, 'start_time')) throw new UserError(`${course}: class ends before it starts.`);
  return { id, weekdays, start_time: start, end_time: end, room, label };
}

function readExam(e, course, semesterStart) {
  if (!e) return null;
  if (typeof e !== 'object') throw new UserError(`${course}: the final exam must be an object`);
  const [date, start, end] = [str(e.date, 'date', { max: 10 }), str(e.start_time, 'start_time', { max: 10 }), str(e.end_time, 'end_time', { max: 10 })];
  const room = oneLine(str(e.room, 'room', { max: 200 }));
  if (!date && !start && !end && !room) return null;
  if (!date) throw new UserError(`${course}: pick the day of the final exam, or empty its line.`);
  if (!start || !end) throw new UserError(`${course}: fill in when the final exam starts and ends, or empty its line.`);
  if (parseClock(end, 'end_time') <= parseClock(start, 'start_time')) throw new UserError(`${course}: the final exam ends before it starts.`);
  if (parseDate(date, 'exam date') < semesterStart) throw new UserError(`${course}: the final exam is before the semester starts.`);
  return { start: `${date}T${start}`, end: `${date}T${end}`, room };
}

function readForm(input) {
  if (!input || typeof input !== 'object') throw new UserError('a semester must be an object');
  if (!input.start_date) throw new UserError('Pick the first day of classes.');
  if (!input.end_date) throw new UserError('Pick the last day of classes.');
  const start = parseDate(input.start_date, 'start_date');
  const end = parseDate(input.end_date, 'end_date');
  if (end < start) throw new UserError('The last day of classes is before the first.');
  if (daysBetween(start, end) > LONGEST) throw new UserError('That is longer than a year. Check the first and last day.');
  const courses = list(input.courses, 'courses');
  if (courses.length > MAX_COURSES) throw new UserError(`A semester can have at most ${MAX_COURSES} courses.`);
  return {
    title: oneLine(str(input.title, 'title', { max: 100 })) || semesterName(start),
    start,
    end,
    breaks: list(input.breaks, 'breaks').filter((b) => b && (b.title || b.start_date || b.end_date || b.id)),
    courses: courses
      .map((c, i) => {
        if (!c || typeof c !== 'object') throw new UserError('a course must be an object');
        const name = oneLine(str(c.title, 'course name', { max: 200 }));
        const called = name || `Course ${i + 1}`;
        const meetings = list(c.meetings, 'meetings');
        if (meetings.length > MAX_MEETINGS) throw new UserError(`${called}: at most ${MAX_MEETINGS} class times.`);
        const times = meetings.map((m) => readMeeting(m, called)).filter(Boolean);
        const exam = readExam(c.exam, called, start);
        const project = c.project_id == null || c.project_id === '' ? null : int(c.project_id, 'project_id');
        if (!name && !project && !times.length && !exam) return null; // an empty line
        if (!name) throw new UserError(`${called}: give it a name.`);
        return { project_id: project, title: name, meetings: times, exam };
      })
      .filter(Boolean),
    removedCourses: list(input.removed_courses, 'removed_courses').map((v) => int(v, 'removed course')),
    removedBreaks: list(input.removed_breaks, 'removed_breaks').map((v) => int(v, 'removed break')),
  };
}

/** A project you already made for this course, not in a semester yet. */
const findProject = (db, title) =>
  db.prepare(`SELECT id FROM projects WHERE title = ? COLLATE NOCASE AND status = 'active' AND semester_id IS NULL ORDER BY id LIMIT 1`).get(title)?.id;

function saveCourse(db, course, semester, old, { clock }) {
  let id = course.project_id;
  let was = null;
  if (id) {
    was = db.prepare('SELECT id, title, exam_id FROM projects WHERE id = ? AND semester_id = ?').get(id, semester.id);
    if (!was) throw new UserError(`${course.title} is no longer part of this semester. Close the form and open it again.`);
    if (was.title !== course.title) updateProject(db, id, { title: course.title }, { clock });
  } else {
    id = findProject(db, course.title) ?? createProject(db, { title: course.title }, { clock }).id;
    db.prepare('UPDATE projects SET semester_id = ? WHERE id = ?').run(semester.id, id);
  }

  // ---- class times ----
  const existing = new Map(listRecurring(db).filter((r) => r.project_id === id).map((r) => [r.id, r]));
  const kept = new Set(course.meetings.map((m) => m.id).filter(Boolean));
  if (was) for (const r of existing.values()) if (!kept.has(r.id)) deleteRecurring(db, r.id);
  for (const m of course.meetings) {
    const r = m.id ? existing.get(m.id) : null;
    if (m.id && !r) throw new UserError(`${course.title}: one of its class times is gone. Close the form and open it again.`);
    if (!r) {
      createRecurring(
        db,
        {
          title: meetingTitle(course.title, m.label), freq: 'weekly', interval: 1, weekdays: m.weekdays, start_time: m.start_time, end_time: m.end_time,
          start_date: semester.start, end_date: semester.end, notes: m.room, pauses: true,
        },
        { clock, projectId: id },
      );
      continue;
    }
    const patch = {};
    // A class that keeps its own dates (half a semester, say) keeps them.
    if (old && r.start_date === old.start_date) patch.start_date = semester.start;
    if (old && r.end_date === old.end_date) patch.end_date = semester.end;
    const oldLabel = labelOf(r.title, was.title);
    const ownTitle = oldLabel === r.title && r.title !== was.title;
    const label = m.untouched ? oldLabel : m.label;
    if (!(ownTitle && label === oldLabel)) patch.title = meetingTitle(course.title, label);
    if (!m.untouched) {
      Object.assign(patch, { weekdays: m.weekdays, start_time: m.start_time, end_time: m.end_time });
      if (m.room !== oneLine(r.notes)) patch.notes = m.room;
    }
    updateRecurring(db, r.id, patch);
  }

  // ---- final exam ----
  const exam = blockRow(db, was?.exam_id ?? db.prepare('SELECT exam_id FROM projects WHERE id = ?').get(id).exam_id);
  if (course.exam && exam) {
    const patch = {};
    if (exam.start !== course.exam.start || exam.end !== course.exam.end) Object.assign(patch, { start: course.exam.start, end: course.exam.end });
    if (course.exam.room !== oneLine(exam.notes)) patch.notes = course.exam.room;
    if (was && exam.title === examTitle(was.title) && was.title !== course.title) patch.title = examTitle(course.title);
    if (Object.keys(patch).length) updateBlock(db, exam.id, patch, { clock });
  } else if (course.exam) {
    const block = createBlock(db, { kind: 'event', title: examTitle(course.title), start: course.exam.start, end: course.exam.end, notes: course.exam.room }, { clock });
    db.prepare('UPDATE projects SET exam_id = ? WHERE id = ?').run(block.id, id);
  } else if (exam && was) {
    db.prepare('DELETE FROM blocks WHERE id = ?').run(exam.id);
  }
}

/**
 * Takes a course out: its class times and exam go. The project goes too when
 * it holds nothing of yours. With tasks, check-ins or a description it is
 * archived instead.
 */
function dropCourse(db, projectId, semesterId, { clock }) {
  const p = db
    .prepare(
      `SELECT id, description, image, status,
         (SELECT COUNT(*) FROM tasks WHERE project_id = p.id) + (SELECT COUNT(*) FROM project_checkins WHERE project_id = p.id) AS used
       FROM projects p WHERE id = ? AND semester_id = ?`,
    )
    .get(projectId, semesterId);
  if (!p) return;
  if (!p.used && !p.description && !p.image) return void deleteProject(db, p.id);
  removeCourseTimes(db, p.id);
  db.prepare('UPDATE projects SET semester_id = NULL WHERE id = ?').run(p.id);
  if (p.status === 'active') updateProject(db, p.id, { status: 'archived' }, { clock });
}

/** Creates (id null) or saves a semester with everything in it, all or nothing. */
export function saveSemester(db, id, input, { clock } = {}) {
  const form = readForm(input);
  return transaction(db, () => {
    const old = id == null ? null : semesterRow(db, id);
    let semesterId = old?.id;
    if (old) db.prepare('UPDATE semesters SET title = ?, start_date = ?, end_date = ? WHERE id = ?').run(form.title, form.start, form.end, old.id);
    else {
      semesterId = Number(
        db.prepare('INSERT INTO semesters (title, start_date, end_date, created_at) VALUES (?, ?, ?, ?)').run(form.title, form.start, form.end, nowLocal(clock)).lastInsertRowid,
      );
    }
    const semester = { id: semesterId, start: form.start, end: form.end };
    if (old) for (const p of form.removedCourses) dropCourse(db, p, semesterId, { clock });
    for (const b of form.removedBreaks) deleteBreak(db, b);
    for (const { id: breakId, ...b } of form.breaks) {
      if (breakId) updateBreak(db, breakId, b);
      else createBreak(db, b, { clock });
    }
    for (const c of form.courses) saveCourse(db, c, semester, old, { clock });
    return getSemester(db, semesterId);
  });
}

/** Deletes a semester: every course goes as it would with Remove. Breaks stay. */
export function deleteSemester(db, id, { clock } = {}) {
  return transaction(db, () => {
    const s = semesterRow(db, id);
    for (const p of coursesOf(db, s.id)) dropCourse(db, p.id, s.id, { clock });
    db.prepare('DELETE FROM semesters WHERE id = ?').run(s.id);
    return { deleted: true };
  });
}
