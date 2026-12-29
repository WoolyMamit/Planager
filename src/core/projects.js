// A project groups the tasks behind one thing you are working on: a course, a
// club, an application, a habit you are building. Some have a deadline, some
// never finish. Progress shows up as finished tasks, time invested, check-in
// notes and, only if you want one, a measure. (Before Compass V2 these were
// called goals.)

import { transaction } from '../db.js';
import { checkImageRef, pruneImages } from './images.js';
import { NotFoundError, UserError } from './errors.js';
import { listRecurring } from './recurring.js';
import { monthBounds, nowLocal, parseDate, todayLocal, currentMonth } from './time.js';
import { has, int, num, oneOf, str } from './validate.js';

const SESSION_MIN = "CAST(ROUND((julianday(b.end_at) - julianday(b.start_at)) * 1440) AS INTEGER)";

const PROJECT_SELECT = `
  SELECT g.*,
    (SELECT COUNT(*) FROM tasks t WHERE t.project_id = g.id AND t.status != 'dropped') AS tasks_total,
    (SELECT COUNT(*) FROM tasks t WHERE t.project_id = g.id AND t.status = 'done') AS tasks_done,
    (SELECT COUNT(*) FROM tasks t WHERE t.project_id = g.id AND t.status = 'open') AS tasks_open,
    (SELECT COALESCE(SUM(${SESSION_MIN}), 0) FROM blocks b JOIN tasks t ON t.id = b.task_id
       WHERE t.project_id = g.id AND b.status = 'done') AS session_minutes,
    (SELECT COALESCE(SUM(t.actual_minutes), 0) FROM tasks t WHERE t.project_id = g.id AND t.status = 'done'
       AND NOT EXISTS (SELECT 1 FROM blocks b WHERE b.task_id = t.id AND b.status = 'done')) AS unsessioned_minutes,
    (SELECT COALESCE(SUM(${SESSION_MIN}), 0) FROM blocks b JOIN tasks t ON t.id = b.task_id
       WHERE t.project_id = g.id AND b.status = 'done' AND b.start_at >= :month_start) AS month_minutes,
    (SELECT COUNT(*) FROM project_checkins c WHERE c.project_id = g.id) AS checkin_count,
    (SELECT MAX(c.date) FROM project_checkins c WHERE c.project_id = g.id) AS last_checkin,
    (SELECT c.note FROM project_checkins c WHERE c.project_id = g.id ORDER BY c.date DESC, c.id DESC LIMIT 1) AS last_note,
    e.start_at AS exam_start, e.end_at AS exam_end, e.notes AS exam_notes
  FROM projects g LEFT JOIN blocks e ON e.id = g.exam_id
`;

const measurable = (g) => g.target_value != null && g.target_value > 0;

function enrich(g) {
  let progress = null;
  if (measurable(g)) progress = g.current_value / g.target_value;
  else if (g.tasks_total) progress = g.tasks_done / g.tasks_total;
  const invested = g.session_minutes + g.unsessioned_minutes;
  const {
    session_minutes: _s, unsessioned_minutes: _u, month_minutes: month,
    semester_id: semester, exam_id: examId, exam_start: start, exam_end: end, exam_notes: notes, ...rest
  } = g;
  return {
    ...rest,
    // Only a course has these. See semesters.js.
    ...(semester ? { semester_id: semester } : {}),
    ...(start ? { final_exam: { block_id: examId, start, end, notes } } : {}),
    measurable: measurable(g),
    progress: progress == null ? null : Math.max(0, Math.min(1, Math.round(progress * 1000) / 1000)),
    invested_minutes: invested,
    invested_minutes_this_month: month,
  };
}

const params = (clock) => ({ month_start: `${monthBounds(currentMonth(clock)).first}T00:00` });

export function listProjects(db, { status = 'active', clock } = {}) {
  if (status !== 'all') oneOf(status, 'status', ['active', 'completed', 'archived', 'all']);
  const where = status === 'all' ? '' : 'WHERE g.status = :status';
  return db
    .prepare(`${PROJECT_SELECT} ${where} ORDER BY g.status = 'active' DESC, g.target_date IS NULL, g.target_date, g.id`)
    .all(status === 'all' ? params(clock) : { ...params(clock), status })
    .map(enrich);
}

export function getProject(db, id, { clock } = {}) {
  const row = db.prepare(`${PROJECT_SELECT} WHERE g.id = :id`).get({ ...params(clock), id: int(id, 'project id') });
  if (!row) throw new NotFoundError('Project', id);
  const project = enrich(row);
  project.tasks = db
    .prepare(
      `SELECT id, title, status, due_date, priority, actual_minutes FROM tasks WHERE project_id = ?
       ORDER BY status = 'open' DESC, due_date IS NULL, due_date, completed_at DESC`,
    )
    .all(project.id);
  project.checkins = db.prepare('SELECT id, date, note FROM project_checkins WHERE project_id = ? ORDER BY date DESC, id DESC LIMIT 50').all(project.id);
  const classes = listRecurring(db).filter((r) => r.project_id === project.id);
  if (classes.length) project.classes = classes.map((r) => ({ id: r.id, title: r.title, summary: r.summary, notes: r.notes, start_date: r.start_date, end_date: r.end_date }));
  return project;
}

function normalize(db, input, partial) {
  const out = {};
  if (has(input, 'image')) out.image = checkImageRef(db, input.image);
  if (!partial || has(input, 'title')) out.title = str(input.title, 'title', { max: 200, required: true });
  if (has(input, 'description')) out.description = str(input.description, 'description', { max: 8000 });
  if (has(input, 'target_value')) out.target_value = num(input.target_value, 'target_value', { min: 0, nullable: true }) || null;
  if (has(input, 'current_value')) out.current_value = num(input.current_value, 'current_value');
  if (has(input, 'unit')) out.unit = str(input.unit, 'unit', { max: 40 });
  if (has(input, 'target_date')) out.target_date = input.target_date ? parseDate(input.target_date, 'target_date') : null;
  if (has(input, 'status')) out.status = oneOf(input.status, 'status', ['active', 'completed', 'archived']);
  return out;
}

export function createProject(db, input, { clock } = {}) {
  const g = normalize(db, input, false);
  const kind = g.target_value ? 'numeric' : 'tasks';
  const { lastInsertRowid } = db
    .prepare(
      `INSERT INTO projects (title, description, kind, target_value, current_value, unit, target_date, status, image, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'active', ?, ?)`,
    )
    .run(g.title, g.description ?? '', kind, g.target_value ?? null, g.current_value ?? 0, g.unit ?? '', g.target_date ?? null, g.image ?? '', nowLocal(clock));
  return getProject(db, Number(lastInsertRowid), { clock });
}

export function updateProject(db, id, patch, { clock } = {}) {
  const project = getProject(db, id, { clock });
  const g = normalize(db, patch ?? {}, true);
  if (!Object.keys(g).length) throw new UserError('nothing to update');
  if (has(g, 'target_value')) g.kind = g.target_value ? 'numeric' : 'tasks';
  const sets = Object.keys(g).map((k) => `${k} = :${k}`);
  const p = { ...g, id: project.id };
  if (g.status && g.status !== project.status) {
    sets.push('completed_at = :completed_at');
    p.completed_at = g.status === 'completed' ? nowLocal(clock) : null;
  }
  db.prepare(`UPDATE projects SET ${sets.join(', ')} WHERE id = :id`).run(p);
  if (has(g, 'image') && project.image !== g.image) pruneImages(db);
  return getProject(db, project.id, { clock });
}

/** Adds to (or sets) a measurable project's current value. */
export function logProjectProgress(db, id, change, options) {
  // Read and write under one lock: two adds at once must both count.
  return transaction(db, () => logProgressUnlocked(db, id, change, options));
}

function logProgressUnlocked(db, id, { add, set } = {}, { clock } = {}) {
  const project = getProject(db, id, { clock });
  if (!project.measurable) throw new UserError(`project ${project.id} has no measure. Add a check-in note instead, or give it a target_value first.`);
  let value;
  if (set !== undefined && set !== null) value = num(set, 'set');
  else if (add !== undefined && add !== null) value = num(project.current_value + num(add, 'add'), 'the new total');
  else throw new UserError('give either add or set');
  db.prepare('UPDATE projects SET current_value = ? WHERE id = ?').run(value, project.id);
  return getProject(db, project.id, { clock });
}

/** A dated note on how a project is going: the main way to track projects without a finish line. */
export function addCheckin(db, id, { note, date } = {}, { clock } = {}) {
  const project = getProject(db, id, { clock });
  const text = str(note, 'note', { max: 4000, required: true });
  const day = date ? parseDate(date, 'date') : todayLocal(clock);
  db.prepare('INSERT INTO project_checkins (project_id, date, note, created_at) VALUES (?, ?, ?, ?)').run(project.id, day, text, nowLocal(clock));
  return getProject(db, project.id, { clock });
}

export function deleteCheckin(db, checkinId) {
  const { changes } = db.prepare('DELETE FROM project_checkins WHERE id = ?').run(int(checkinId, 'check-in id'));
  if (!changes) throw new NotFoundError('Check-in', checkinId);
  return { deleted: true };
}

/** Takes a course's class times and final exam off the calendar. */
export function removeCourseTimes(db, projectId) {
  db.prepare('DELETE FROM recurring_events WHERE project_id = ?').run(projectId);
  db.prepare('DELETE FROM blocks WHERE id = (SELECT exam_id FROM projects WHERE id = ?)').run(projectId);
}

/** Deletes a project. Its tasks stay. A course takes its class times and exam with it. */
export function deleteProject(db, id) {
  const projectId = int(id, 'project id');
  transaction(db, () => {
    removeCourseTimes(db, projectId);
    const { changes } = db.prepare('DELETE FROM projects WHERE id = ?').run(projectId);
    if (!changes) throw new NotFoundError('Project', id);
  });
  pruneImages(db);
  return { deleted: true };
}
