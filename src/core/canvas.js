// Due dates from Canvas. Canvas gives every student a private calendar address
// (Calendar, Calendar Feed) that lists the assignments of their courses. It
// says when something is due, not whether it was handed in.
//
// The rules, in short:
// - A due date becomes a task once. Delete the task and it stays deleted.
// - The teacher's changes come through. What you changed yourself stays, except
//   when the teacher moves a due date to before yours.
// - Nothing is ever deleted because it left Canvas. The task says so instead.
//
// The address works like a password for reading your Canvas calendar. It is
// kept in the database and used for the request, and appears in no answer, no
// error and no log.

import crypto from 'node:crypto';
import { transaction } from '../db.js';
import { NotFoundError, UserError } from './errors.js';
import { momentOf, plainText, readCalendar } from './ical.js';
import { lateSessions } from './planning.js';
import { createProject } from './projects.js';
import { createTask, deleteTask } from './tasks.js';
import { addDays, dateOf, minutesBetween, nowLocal } from './time.js';
import { int } from './validate.js';

const MAX_DETAILS = 6000;
const MAX_BYTES = 20 * 1024 * 1024;
const TIMEOUT = 30_000;
const EVERY_MINUTES = 120; // how often to look by itself
export const ON_OPENING = 20; // and when Compass opens, if the last look is this many minutes ago
const NEWS_DAYS = 14; // nobody pressed Got it, and it is news no more
const STALE_MINUTES = 2 * 1440; // after this long without an answer, Overview says so
const COPY_AGAIN = 'In Canvas, open Calendar, press Calendar Feed and copy the address again.';

// ---------- the connection ----------

function connection(db) {
  const row = db.prepare("SELECT value FROM settings WHERE key = 'canvas'").get();
  return row ? JSON.parse(row.value) : {};
}

function remember(db, change) {
  db.prepare("INSERT INTO settings (key, value) VALUES ('canvas', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
    .run(JSON.stringify({ ...connection(db), ...change }));
}

/** The pasted address, checked to be a Canvas calendar feed. */
export function checkAddress(raw) {
  const text = String(raw ?? '').trim().replace(/^webcals?:/i, 'https:');
  let url;
  try {
    url = new URL(text);
  } catch {
    throw new UserError(`Paste the whole address, starting with https. ${COPY_AGAIN}`);
  }
  const here = ['127.0.0.1', 'localhost'].includes(url.hostname); // a Canvas made for testing
  if (url.protocol !== 'https:' && !(here && url.protocol === 'http:')) throw new UserError(`The address has to start with https. ${COPY_AGAIN}`);
  if (!/^\/feeds\/calendars\/[\w-]+\.ics$/i.test(url.pathname)) throw new UserError(`That is a different page of Canvas. The right address ends in .ics. ${COPY_AGAIN}`);
  return `${url.origin}${url.pathname}`;
}

// ---------- what a course is called ----------

const words = (s) => s.toUpperCase().match(/\p{L}+|\d+/gu) ?? [];
const plain = (s) => words(s).join(' ');
const TERMS = /^(FALL|FA|AUTUMN|AU|WINTER|WIN|WI|SPRING|SPR|SP|SUMMER|SUM|SU|SEMESTER|SEM|TERM|YEAR|AY|SECTION|SEC)$/i;

/** The subject and number in a course code or a project title: MATH and 221 in "SP27-MATH-221-001". */
function subject(text) {
  for (const [, name, number, letter = ''] of text.matchAll(/(\p{L}{2,})[\s\-_.]*(\d{1,5})(?!\d)(\p{L})?(?!\p{L})/gu)) {
    if (!TERMS.test(name)) return { name, number, letter };
  }
  return null;
}

/** What to call a course: "MATH 221", or its whole code if that is short. */
function courseName(code) {
  const s = subject(code);
  if (s) return `${s.name} ${s.number}${s.letter}`;
  return code.length <= 30 ? code : '';
}

/** Five courses each have a "Quiz 1", so the task is called "MATH 221 Quiz 1", unless the title says so already. */
function withCourse(title, code) {
  const name = courseName(code);
  return name && !` ${plain(title)} `.includes(` ${plain(name)} `) ? `${name} ${title}` : title;
}

// ---------- reading the feed ----------

/** Cuts "(...)" or "[...]" off the end, pairs inside it included. Gives [the rest, what was inside or null]. */
function cutLast(text, open, close) {
  if (text.endsWith(close)) {
    let depth = 0;
    for (let i = text.length - 1; i > 0; i--) {
      if (text[i] === close) depth += 1;
      else if (text[i] === open && (depth -= 1) === 0) return [text.slice(0, i).trimEnd(), text.slice(i + 1, -1).trim()];
    }
  }
  return [text, null];
}

/** Due at 11:59 PM means by the end of the day, and so does midnight, which Canvas counts to the next one. */
function endOfDay({ date, time }) {
  if (time === '23:59') return { date, time: null };
  if (time === '00:00') return { date: addDays(date, -1), time: null };
  return { date, time };
}

/**
 * Everything with a due date in a Canvas feed: assignments, quizzes and graded
 * discussions. Calendar events are left out. `key` stays the same when a
 * teacher gives an extension, although Canvas then changes the event's own ID.
 */
export function dueItems(events) {
  const items = [];
  for (const e of events) {
    const uid = /^event-((assignment-override|sub-assignment|assignment)-\d+)$/.exec(e.UID?.value ?? '');
    const start = uid && momentOf(e.DTSTART);
    if (!start) continue;
    const due = endOfDay(start);
    let [title, code] = cutLast(plainText(e.SUMMARY?.value).replace(/\s+/g, ' ').trim(), '[', ']');
    // An extension for you or your section: "Essay 1 (Section 2)".
    if (uid[2] === 'assignment-override') [title] = cutLast(title, '(', ')');
    const link = e.URL?.value ?? '';
    const course = /[?&]include_contexts=course_(\d+)/.exec(link)?.[1] ?? '0';
    const assignment = /#assignment_(\d+)$/.exec(link)?.[1];
    title = title || 'Untitled';
    const origin = /^https:\/\/[\w.-]+(?::\d+)?(?=\/)/.exec(link)?.[0];
    items.push({
      uid: uid[1],
      key: uid[2] === 'sub-assignment' || !assignment ? uid[1] : `assignment-${assignment}`,
      course: { id: course, code: code || 'Canvas' },
      title: (code ? withCourse(title, code) : title).slice(0, 200),
      bare: title.slice(0, 200),
      due_date: due.date,
      due_time: due.time,
      url: origin && assignment && course !== '0' ? `${origin}/courses/${course}/assignments/${assignment}` : '',
      details: plainText(e.DESCRIPTION?.value).trim().slice(0, MAX_DETAILS),
    });
  }
  // The two parts of a discussion share one assignment, also after an extension.
  const times = new Map();
  for (const i of items) times.set(i.key, (times.get(i.key) ?? 0) + 1);
  const seen = new Set();
  return items
    .map((i) => (times.get(i.key) > 1 ? { ...i, key: i.uid } : i))
    .filter((i) => !seen.has(i.key) && seen.add(i.key));
}

// ---------- which project a course belongs to ----------

/** How well a project title such as "MATH 221 Calculus" fits a course code such as "2027SP MATH-221-001". 0: not at all. */
function fit(title, code) {
  const course = words(code);
  const s = subject(title);
  if (!s) return words(title).join(' ') === course.join(' ') ? 2 : 0;
  const at = course.findIndex((w, i) => w === s.name.toUpperCase() && course[i + 1] === s.number);
  if (at < 0) return 0;
  if (s.letter) return course[at + 2] === s.letter.toUpperCase() ? 3 : 0;
  return 2;
}

/** The one active project that fits a course, or null when none does or several do. */
function guessProject(db, code, today) {
  const fits = db
    .prepare(`SELECT p.id, p.title, COALESCE(s.end_date, '') >= ? AS running FROM projects p LEFT JOIN semesters s ON s.id = p.semester_id WHERE p.status = 'active'`)
    .all(today)
    .map((p) => ({ ...p, score: fit(p.title, code) * 2 + (p.running ? 1 : 0) }))
    .filter((p) => p.score > 1)
    .sort((a, b) => b.score - a.score);
  return fits.length && fits[0].score > (fits[1]?.score ?? 0) ? fits[0].id : null;
}

// ---------- syncing ----------

const print = (text) => (text ? crypto.createHash('sha256').update(text).digest('hex').slice(0, 24) : '');

/** The rows of the courses in the feed, new ones added, with a project where one fits. */
function syncCourses(db, items, { now }) {
  const courses = new Map();
  if (items.length) db.prepare('UPDATE canvas_courses SET listed = 0').run();
  for (const { course } of items) {
    if (courses.has(course.id)) continue;
    let row = db.prepare('SELECT * FROM canvas_courses WHERE id = ?').get(course.id);
    if (!row) db.prepare('INSERT INTO canvas_courses (id, code, created_at) VALUES (?, ?, ?)').run(course.id, course.code, now);
    db.prepare('UPDATE canvas_courses SET code = ?, listed = 1 WHERE id = ?').run(course.code, course.id);
    row = db.prepare('SELECT * FROM canvas_courses WHERE id = ?').get(course.id);
    if (!row.project_id && !row.chosen && row.use) {
      row.project_id = guessProject(db, course.code, dateOf(now));
      if (row.project_id) giveProject(db, row.id, null, row.project_id);
    }
    courses.set(course.id, row);
  }
  return courses;
}

/** Puts a course under a project, with the tasks it had under the one before. */
function giveProject(db, courseId, before, after) {
  db.prepare('UPDATE canvas_courses SET project_id = ? WHERE id = ?').run(after, courseId);
  db.prepare('UPDATE tasks SET project_id = ? WHERE project_id IS ? AND id IN (SELECT task_id FROM canvas_items WHERE course_id = ?)').run(after, before, courseId);
}

/** A task you typed in yourself for the same thing, before Canvas brought it. It may be finished by now. */
function typedBefore(db, item, projectId) {
  return db
    .prepare(
      `SELECT id, title, description, due_date, project_id, status FROM tasks t
       WHERE (due_date = ? OR (due_date IS NULL AND status = 'open')) AND (project_id IS NULL OR project_id IS ?)
         AND NOT EXISTS (SELECT 1 FROM canvas_items i WHERE i.task_id = t.id)
       ORDER BY status = 'open' DESC, id`,
    )
    .all(item.due_date, projectId)
    // Without the course in its title, the project or the same date has to vouch for it.
    .find((t) => plain(t.title) === plain(item.title) || (plain(t.title) === plain(item.bare) && ((projectId && t.project_id === projectId) || t.due_date === item.due_date)));
}

const setDue = (db, taskId, item) => db.prepare('UPDATE tasks SET due_date = ?, due_time = ? WHERE id = ?').run(item.due_date, item.due_time, taskId);
const tell = (db, taskId, kind, now, was = {}) =>
  // Moved twice before you looked: what counts is where it was when you last knew.
  db.prepare('INSERT INTO canvas_news (task_id, kind, was_date, was_time, at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(task_id, kind) DO UPDATE SET at = excluded.at')
    .run(taskId, kind, was.due_date ?? null, was.due_time ?? null, now);
const untell = (db, taskId, kind) => db.prepare('DELETE FROM canvas_news WHERE task_id = ? AND kind = ?').run(taskId, kind);

/** The task for a due date: one you had typed in already, or a new one. */
function toTask(db, item, course, { now, clock }) {
  const typed = typedBefore(db, item, course.project_id);
  if (typed && typed.status !== 'open') return { id: typed.id, own: 1 };
  if (typed) {
    setDue(db, typed.id, item);
    if (!typed.description && item.details) db.prepare('UPDATE tasks SET description = ? WHERE id = ?').run(item.details, typed.id);
    if (!typed.project_id && course.project_id) db.prepare('UPDATE tasks SET project_id = ? WHERE id = ?').run(course.project_id, typed.id);
    return { id: typed.id, own: 1 };
  }
  const { id } = createTask(db, { title: item.title, description: item.details, due_date: item.due_date, due_time: item.due_time, project_id: course.project_id }, { clock });
  tell(db, id, 'new', now);
  return { id, own: 0 };
}

const later = (a, b) => a.due_date > b.due_date || (a.due_date === b.due_date && (a.due_time ?? '24:00') > (b.due_time ?? '24:00'));
const sameDue = (a, b) => a.due_date === b.due_date && (a.due_time ?? null) === (b.due_time ?? null);

/** Brings a task up to what the feed says now. Returns whether anything changed that you would see. */
function follow(db, row, item, { now }) {
  const task = db.prepare('SELECT id, title, description, due_date, due_time, status FROM tasks WHERE id = ?').get(row.task_id);
  if (task.status !== 'open') {
    // Finished: nothing to tell, but right again should you reopen it.
    if (!sameDue(row, item) && sameDue(task, row)) setDue(db, task.id, item);
    return false;
  }
  let changed = false;
  if (!sameDue(row, item)) {
    const yours = !sameDue(task, row);
    if (!yours || !task.due_date || later(task, item)) {
      if (!sameDue(task, item)) {
        const told = db.prepare('SELECT was_date, was_time FROM canvas_news WHERE task_id = ? AND kind = ?');
        const first = told.get(task.id, 'moved');
        setDue(db, task.id, item);
        // Moved back before you looked: nothing to tell after all.
        if (first && sameDue({ due_date: first.was_date, due_time: first.was_time }, item)) untell(db, task.id, 'moved');
        // One you have not seen yet is still new, wherever it moves.
        else tell(db, task.id, told.get(task.id, 'new') ? 'new' : 'moved', now, task);
        changed = true;
      }
    }
  }
  if (row.title !== item.title && task.title === row.title) {
    db.prepare('UPDATE tasks SET title = ? WHERE id = ?').run(item.title, task.id);
    changed = true;
  }
  if (print(item.details) !== row.details && item.details && (!task.description || print(task.description) === row.details)) {
    db.prepare('UPDATE tasks SET description = ? WHERE id = ?').run(item.details, task.id);
    changed = true;
  }
  if (row.gone) {
    untell(db, task.id, 'gone');
    changed = true;
  }
  return changed;
}

/**
 * Takes in a feed. The first time, what was due before today is left out: it
 * is over, and Canvas cannot say whether you handed it in. Later on, only what
 * was over before the last look is.
 */
export function syncFeed(db, text, { clock } = {}) {
  const events = readCalendar(text);
  if (!events) throw new UserError(`That address does not give a calendar. ${COPY_AGAIN}`);
  // Soonest first, so that a "Reading response" you typed in is the next one, not the last.
  const items = dueItems(events).sort((a, b) => a.due_date.localeCompare(b.due_date));
  return transaction(db, () => {
    const now = nowLocal(clock);
    const today = dateOf(now);
    const { checked_at: last } = connection(db);
    const since = last && dateOf(last) < today ? dateOf(last) : today;
    const courses = syncCourses(db, items, { now });
    const rows = new Map(db.prepare('SELECT * FROM canvas_items').all().map((r) => [r.key, r]));
    const inFeed = new Set(items.map((i) => i.key));
    const save = db.prepare(
      `INSERT INTO canvas_items (key, course_id, task_id, title, due_date, due_time, url, details, skipped, own, gone)
       VALUES (:key, :course_id, :task_id, :title, :due_date, :due_time, :url, :details, :skipped, :own, 0)
       ON CONFLICT(key) DO UPDATE SET course_id = excluded.course_id, task_id = excluded.task_id, title = excluded.title, due_date = excluded.due_date, due_time = excluded.due_time,
         url = excluded.url, details = excluded.details, skipped = excluded.skipped, own = excluded.own, gone = 0`,
    );
    const done = { added: 0, changed: 0, gone: 0, past: 0 };

    for (const item of items) {
      const course = courses.get(item.course.id);
      let row = rows.get(item.key);
      if (!row) {
        // The same thing under another ID, as when one part of a discussion gets an
        // extension: the same page of Canvas, the same title, and the old ID left as
        // this one came. The title alone would not do. Teachers use one again and
        // again, and a new "Reading response" is not the one you finished in January.
        row = item.url ? [...rows.values()].find((r) => r.url === item.url && !inFeed.has(r.key) && plain(r.title) === plain(item.title)) : null;
        if (row) {
          db.prepare('UPDATE canvas_items SET key = ? WHERE key = ?').run(item.key, row.key);
          rows.delete(row.key);
          row = { ...row, key: item.key };
          rows.set(item.key, row);
        }
      }
      let taskId = row?.task_id ?? null;
      let skipped = row?.skipped ?? 0;
      let own = row?.own ?? 0;
      if (!row || skipped) {
        const over = item.due_date < (row ? today : since);
        if (course.use && !over) {
          ({ id: taskId, own } = toTask(db, item, course, { now, clock }));
          skipped = 0;
          done.added += 1;
        } else {
          skipped = 1;
          if (!row && course.use) done.past += 1;
        }
      } else if (taskId && course.use && follow(db, row, item, { now })) done.changed += 1;
      save.run({
        key: item.key, course_id: course.id, task_id: taskId, title: item.title, due_date: item.due_date, due_time: item.due_time,
        url: item.url, details: print(item.details), skipped, own,
      });
    }

    // Due dates still ahead that Canvas no longer lists. An empty feed says
    // nothing about any of them: between semesters it lists no courses at all.
    if (items.length) {
      const leftOut = new Set(db.prepare('SELECT id FROM canvas_courses WHERE use = 0').all().map((c) => c.id));
      for (const r of rows.values()) {
        if (inFeed.has(r.key) || r.gone || !r.task_id || r.due_date < today || leftOut.has(r.course_id)) continue;
        if (!db.prepare(`SELECT 1 FROM tasks WHERE id = ? AND status = 'open'`).get(r.task_id)) continue;
        db.prepare('UPDATE canvas_items SET gone = 1 WHERE key = ?').run(r.key);
        untell(db, r.task_id, 'moved');
        tell(db, r.task_id, 'gone', now);
        done.gone += 1;
      }
    }
    db.prepare('DELETE FROM canvas_news WHERE at < ?').run(`${addDays(today, -NEWS_DAYS)}T00:00`);
    remember(db, { checked_at: now, error: '' });
    return { ...done, items: items.length, courses: courses.size };
  });
}

// ---------- what the screens show ----------

/** The connection, its courses, and what is new since you last looked. Never the address. */
export function canvasStatus(db, { clock } = {}) {
  const c = connection(db);
  const now = nowLocal(clock);
  const courses = db
    .prepare(
      `SELECT c.id, c.code, c.project_id, c.use, c.chosen, p.title AS project_title, c.listed,
         (SELECT COUNT(*) FROM canvas_items i JOIN tasks t ON t.id = i.task_id WHERE i.course_id = c.id AND t.status = 'open') AS open_tasks,
         EXISTS (SELECT 1 FROM canvas_items i WHERE i.course_id = c.id AND i.due_date >= ?) AS ahead
       FROM canvas_courses c LEFT JOIN projects p ON p.id = c.project_id ORDER BY c.code`,
    )
    .all(dateOf(now))
    // Canvas lists last semester's courses for a month. With nothing left to do they are only in the way.
    .filter((x) => x.open_tasks || (x.ahead && x.listed))
    .map(({ listed: _l, ahead: _a, ...x }) => ({ ...x, use: !!x.use, chosen: !!x.chosen }));
  const news = db
    .prepare(
      `SELECT n.kind, n.was_date, n.was_time, t.id, t.title, t.due_date, t.due_time, c.id AS course_id, c.listed, COALESCE(p.title, c.code) AS course
       FROM canvas_news n JOIN tasks t ON t.id = n.task_id JOIN canvas_items i ON i.task_id = t.id
         JOIN canvas_courses c ON c.id = i.course_id LEFT JOIN projects p ON p.id = c.project_id
       WHERE t.status = 'open' ORDER BY t.due_date, t.due_time IS NULL, t.due_time, t.id`,
    )
    .all();
  // One line per course: a teacher posts a semester at a time, and a class you
  // drop takes all of its due dates with it.
  const byCourse = (kind) => {
    const courses = new Map();
    for (const { course_id, course, listed, id, title, due_date, due_time } of news.filter((n) => n.kind === kind)) {
      const had = courses.get(course_id);
      if (had) had.count += 1;
      else courses.set(course_id, { course_id, course, listed: !!listed, count: 1, id, title, due_date, due_time });
    }
    return [...courses.values()];
  };
  return {
    connected: !!c.address,
    host: c.address ? c.host : null,
    checked_at: c.checked_at || null,
    error: c.address ? c.error || null : null,
    stale: !!c.address && !!c.error && minutesBetween(c.checked_at || c.connected_at || now, now) > STALE_MINUTES,
    courses,
    news: {
      new: byCourse('new'),
      moved: news.filter((n) => n.kind === 'moved').map(({ kind: _k, course_id: _c, listed: _l, ...n }) => ({ ...n, late_sessions: lateSessions(db, n.id, { clock }).length })),
      gone: byCourse('gone'),
    },
  };
}

/** Got it: forgets the news. */
export function newsSeen(db) {
  db.prepare('DELETE FROM canvas_news').run();
  return { seen: true };
}

/** The open tasks of a course that hold nothing of yours: no time, no plan, no files, no words, and not typed in by you. */
function untouched(db, courseId) {
  return db
    .prepare(
      `SELECT t.id, t.title, t.description, i.title AS its_title, i.details FROM canvas_items i JOIN tasks t ON t.id = i.task_id
       WHERE i.course_id = ? AND i.own = 0 AND t.status = 'open' AND t.plan = '' AND t.estimate_minutes IS NULL AND t.repeat_every IS NULL
         AND NOT EXISTS (SELECT 1 FROM blocks WHERE task_id = t.id) AND NOT EXISTS (SELECT 1 FROM task_files WHERE task_id = t.id)`,
    )
    .all(courseId)
    .filter((t) => t.title === t.its_title && (!t.description || print(t.description) === t.details));
}

/**
 * Puts a course under a project (null for none, 'new' for one named after it),
 * or leaves it out. Leaving one out takes its open tasks away, except those
 * that hold something of yours.
 */
export function setCourse(db, id, change, { clock } = {}) {
  const course = db.prepare('SELECT * FROM canvas_courses WHERE id = ?').get(String(id));
  if (!course) throw new NotFoundError('Canvas course', id);
  return transaction(db, () => {
    if (change.use === false) {
      const tasks = untouched(db, course.id);
      const skip = db.prepare('UPDATE canvas_items SET skipped = 1 WHERE task_id = ?');
      for (const t of tasks) {
        skip.run(t.id);
        deleteTask(db, t.id);
      }
      db.prepare('DELETE FROM canvas_news WHERE task_id IN (SELECT task_id FROM canvas_items WHERE course_id = ?)').run(course.id);
      db.prepare('UPDATE canvas_courses SET use = 0, chosen = 1 WHERE id = ?').run(course.id);
      const { kept } = db.prepare(`SELECT COUNT(*) AS kept FROM canvas_items i JOIN tasks t ON t.id = i.task_id WHERE i.course_id = ? AND t.status = 'open'`).get(course.id);
      return { removed: tasks.length, kept };
    }
    let project = null;
    if (change.project_id === 'new') project = createProject(db, { title: course.code }, { clock }).id;
    else if (change.project_id != null && change.project_id !== '') {
      project = int(change.project_id, 'project_id');
      if (!db.prepare('SELECT 1 FROM projects WHERE id = ?').get(project)) throw new NotFoundError('Project', project);
    }
    giveProject(db, course.id, course.project_id, project);
    db.prepare('UPDATE canvas_courses SET use = 1, chosen = 1 WHERE id = ?').run(course.id);
    return { project_id: project, back: !course.use };
  });
}

// ---------- asking Canvas ----------

/** Why Canvas could not be read, in words, and never with the address in them. */
function reason(err, host) {
  const what = `${err?.cause?.code ?? ''} ${err?.code ?? ''} ${err?.name ?? ''} ${err?.message ?? ''}`;
  if (/ENOTFOUND|NAME_NOT_RESOLVED/.test(what)) return `${host} cannot be found. Check the address and your internet connection.`;
  if (/INTERNET_DISCONNECTED|ENETUNREACH|EAI_AGAIN|NETWORK_CHANGED/.test(what)) return 'There is no internet connection right now.';
  if (/Timeout|TIMED_OUT|ETIMEDOUT|Abort/i.test(what)) return `${host} took too long to answer.`;
  return `${host} could not be reached.`;
}

/** Gives up after `ms`, also when the network never lets go: a look that hangs would block every one after it. */
async function within(ms, job) {
  const stop = new AbortController();
  let timer;
  const late = new Promise((_, reject) => {
    timer = setTimeout(() => {
      const err = new DOMException('Took too long', 'TimeoutError');
      stop.abort(err);
      reject(err);
    }, ms);
  });
  try {
    return await Promise.race([job(stop.signal), late]);
  } finally {
    clearTimeout(timer);
  }
}

async function download(address, fetchIt, timeout) {
  const { host } = new URL(address);
  let answer;
  try {
    answer = await within(timeout, async (signal) => {
      const res = await fetchIt(address, { headers: { Accept: 'text/calendar', 'User-Agent': 'Compass planner' }, signal });
      const parts = [];
      let size = 0;
      for await (const part of res.body ?? []) {
        size += part.length;
        if (size > MAX_BYTES) throw new UserError('That calendar is too big to read.');
        parts.push(part);
      }
      return { status: res.status, text: Buffer.concat(parts).toString('utf8') };
    });
  } catch (err) {
    if (err instanceof UserError) throw err;
    throw new UserError(reason(err, host));
  }
  const { status, text } = answer;
  if ([400, 401, 403, 404, 410].includes(status)) throw new UserError(`Canvas does not accept this address. ${COPY_AGAIN}`);
  if (status < 200 || status > 299) throw new UserError(`Canvas has a problem of its own right now (error ${status}).`);
  return text;
}

/**
 * The connection while the app runs. `changes` goes up whenever a look at
 * Canvas changed something on screen, so the page knows to draw itself again.
 */
export function createCanvas(db, { fetch: fetchIt = globalThis.fetch, clock, timeout = TIMEOUT } = {}) {
  let running = null;
  const canvas = {
    changes: 0,
    status: () => canvasStatus(db, { clock }),

    /** Tries the address first. Nothing is kept of one that does not work. */
    async connect(raw) {
      const address = checkAddress(raw);
      const { host } = new URL(address);
      const text = await download(address, fetchIt, timeout);
      const found = transaction(db, () => {
        const before = connection(db);
        // Another school numbers its courses and assignments its own way.
        if (before.host && before.host !== host) {
          for (const t of ['canvas_news', 'canvas_items', 'canvas_courses']) db.prepare(`DELETE FROM ${t}`).run();
          remember(db, { checked_at: '' });
        }
        remember(db, { address, host, connected_at: nowLocal(clock), error: '' });
        return syncFeed(db, text, { clock });
      });
      canvas.changes += 1;
      return found;
    },

    /** Looks at Canvas now. One look at a time. An error is remembered and thrown. */
    check() {
      running ??= (async () => {
        const { address } = connection(db);
        if (!address) throw new UserError('Canvas is not connected.');
        try {
          const text = await download(address, fetchIt, timeout);
          // Disconnected, or connected anew, while Canvas was answering.
          if (connection(db).address !== address) throw new UserError('The connection to Canvas changed. Check again.');
          const found = syncFeed(db, text, { clock });
          if (found.added || found.changed || found.gone) canvas.changes += 1;
          return found;
        } catch (err) {
          if (connection(db).address === address) remember(db, { error: err instanceof UserError ? err.message : 'Compass could not read the calendar.' });
          throw err;
        }
      })().finally(() => (running = null));
      return running;
    },

    /** For the clock in chores.js: looks when the last look is `age` minutes ago or more. */
    async checkIfDue(age = EVERY_MINUTES) {
      const { address, checked_at: last } = connection(db);
      if (!address || (last && minutesBetween(last, nowLocal(clock)) < age)) return null;
      return canvas.check().catch((err) => {
        if (!(err instanceof UserError)) console.error('Compass could not take in the Canvas calendar:', err);
        return null;
      });
    },

    /** Forgets the address. The tasks stay, and connecting again picks up where it was. */
    disconnect() {
      remember(db, { address: '', error: '' });
      return { connected: false };
    },
  };
  return canvas;
}

