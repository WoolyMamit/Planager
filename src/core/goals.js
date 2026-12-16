// Goals are looser than tasks: a direction you are working toward, which may
// never have a clear finish line. Progress shows up as linked tasks, time
// invested, check-in notes and, only if you want one, a measure.

import { transaction } from '../db.js';
import { NotFoundError, UserError } from './errors.js';
import { monthBounds, nowLocal, parseDate, todayLocal, currentMonth } from './time.js';
import { has, int, num, oneOf, str } from './validate.js';

const SESSION_MIN = "CAST(ROUND((julianday(b.end_at) - julianday(b.start_at)) * 1440) AS INTEGER)";

const GOAL_SELECT = `
  SELECT g.*,
    (SELECT COUNT(*) FROM tasks t WHERE t.goal_id = g.id AND t.status != 'dropped') AS tasks_total,
    (SELECT COUNT(*) FROM tasks t WHERE t.goal_id = g.id AND t.status = 'done') AS tasks_done,
    (SELECT COUNT(*) FROM tasks t WHERE t.goal_id = g.id AND t.status = 'open') AS tasks_open,
    (SELECT COALESCE(SUM(${SESSION_MIN}), 0) FROM blocks b JOIN tasks t ON t.id = b.task_id
       WHERE t.goal_id = g.id AND b.status = 'done') AS session_minutes,
    (SELECT COALESCE(SUM(t.actual_minutes), 0) FROM tasks t WHERE t.goal_id = g.id AND t.status = 'done'
       AND NOT EXISTS (SELECT 1 FROM blocks b WHERE b.task_id = t.id AND b.status = 'done')) AS unsessioned_minutes,
    (SELECT COALESCE(SUM(${SESSION_MIN}), 0) FROM blocks b JOIN tasks t ON t.id = b.task_id
       WHERE t.goal_id = g.id AND b.status = 'done' AND b.start_at >= :month_start) AS month_minutes,
    (SELECT COUNT(*) FROM goal_checkins c WHERE c.goal_id = g.id) AS checkin_count,
    (SELECT MAX(c.date) FROM goal_checkins c WHERE c.goal_id = g.id) AS last_checkin,
    (SELECT c.note FROM goal_checkins c WHERE c.goal_id = g.id ORDER BY c.date DESC, c.id DESC LIMIT 1) AS last_note
  FROM goals g
`;

const measurable = (g) => g.target_value != null && g.target_value > 0;

function enrich(g) {
  let progress = null;
  if (measurable(g)) progress = g.current_value / g.target_value;
  else if (g.tasks_total) progress = g.tasks_done / g.tasks_total;
  const invested = g.session_minutes + g.unsessioned_minutes;
  const { session_minutes: _s, unsessioned_minutes: _u, month_minutes: month, ...rest } = g;
  return {
    ...rest,
    measurable: measurable(g),
    progress: progress == null ? null : Math.max(0, Math.min(1, Math.round(progress * 1000) / 1000)),
    invested_minutes: invested,
    invested_minutes_this_month: month,
  };
}

const params = (clock) => ({ month_start: `${monthBounds(currentMonth(clock)).first}T00:00` });

export function listGoals(db, { status = 'active', clock } = {}) {
  if (status !== 'all') oneOf(status, 'status', ['active', 'completed', 'archived', 'all']);
  const where = status === 'all' ? '' : 'WHERE g.status = :status';
  return db
    .prepare(`${GOAL_SELECT} ${where} ORDER BY g.status = 'active' DESC, g.target_date IS NULL, g.target_date, g.id`)
    .all(status === 'all' ? params(clock) : { ...params(clock), status })
    .map(enrich);
}

export function getGoal(db, id, { clock } = {}) {
  const row = db.prepare(`${GOAL_SELECT} WHERE g.id = :id`).get({ ...params(clock), id: int(id, 'goal id') });
  if (!row) throw new NotFoundError('Goal', id);
  const goal = enrich(row);
  goal.tasks = db
    .prepare(
      `SELECT id, title, status, due_date, priority, actual_minutes FROM tasks WHERE goal_id = ?
       ORDER BY status = 'open' DESC, due_date IS NULL, due_date, completed_at DESC`,
    )
    .all(goal.id);
  goal.checkins = db.prepare('SELECT id, date, note FROM goal_checkins WHERE goal_id = ? ORDER BY date DESC, id DESC LIMIT 50').all(goal.id);
  return goal;
}

function normalize(input, partial) {
  const out = {};
  if (!partial || has(input, 'title')) out.title = str(input.title, 'title', { max: 200, required: true });
  if (has(input, 'description')) out.description = str(input.description, 'description', { max: 8000 });
  if (has(input, 'target_value')) out.target_value = num(input.target_value, 'target_value', { min: 0, nullable: true }) || null;
  if (has(input, 'current_value')) out.current_value = num(input.current_value, 'current_value');
  if (has(input, 'unit')) out.unit = str(input.unit, 'unit', { max: 40 });
  if (has(input, 'target_date')) out.target_date = input.target_date ? parseDate(input.target_date, 'target_date') : null;
  if (has(input, 'status')) out.status = oneOf(input.status, 'status', ['active', 'completed', 'archived']);
  return out;
}

export function createGoal(db, input, { clock } = {}) {
  const g = normalize(input, false);
  const kind = g.target_value ? 'numeric' : 'tasks';
  const { lastInsertRowid } = db
    .prepare(
      `INSERT INTO goals (title, description, kind, target_value, current_value, unit, target_date, status, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'active', ?)`,
    )
    .run(g.title, g.description ?? '', kind, g.target_value ?? null, g.current_value ?? 0, g.unit ?? '', g.target_date ?? null, nowLocal(clock));
  return getGoal(db, Number(lastInsertRowid), { clock });
}

export function updateGoal(db, id, patch, { clock } = {}) {
  const goal = getGoal(db, id, { clock });
  const g = normalize(patch ?? {}, true);
  if (!Object.keys(g).length) throw new UserError('nothing to update');
  if (has(g, 'target_value')) g.kind = g.target_value ? 'numeric' : 'tasks';
  const sets = Object.keys(g).map((k) => `${k} = :${k}`);
  const p = { ...g, id: goal.id };
  if (g.status && g.status !== goal.status) {
    sets.push('completed_at = :completed_at');
    p.completed_at = g.status === 'completed' ? nowLocal(clock) : null;
  }
  db.prepare(`UPDATE goals SET ${sets.join(', ')} WHERE id = :id`).run(p);
  return getGoal(db, goal.id, { clock });
}

/** Adds to (or sets) a measurable goal's current value. */
export function logGoalProgress(db, id, change, options) {
  // Read and write under one lock: two adds at once must both count.
  return transaction(db, () => logProgressUnlocked(db, id, change, options));
}

function logProgressUnlocked(db, id, { add, set } = {}, { clock } = {}) {
  const goal = getGoal(db, id, { clock });
  if (!goal.measurable) throw new UserError(`goal ${goal.id} has no measure. Add a check-in note instead, or give it a target_value first.`);
  let value;
  if (set !== undefined && set !== null) value = num(set, 'set');
  else if (add !== undefined && add !== null) value = num(goal.current_value + num(add, 'add'), 'the new total');
  else throw new UserError('give either add or set');
  db.prepare('UPDATE goals SET current_value = ? WHERE id = ?').run(value, goal.id);
  return getGoal(db, goal.id, { clock });
}

/** A dated note on how a goal is going: the main way to track goals without a finish line. */
export function addCheckin(db, id, { note, date } = {}, { clock } = {}) {
  const goal = getGoal(db, id, { clock });
  const text = str(note, 'note', { max: 4000, required: true });
  const day = date ? parseDate(date, 'date') : todayLocal(clock);
  db.prepare('INSERT INTO goal_checkins (goal_id, date, note, created_at) VALUES (?, ?, ?, ?)').run(goal.id, day, text, nowLocal(clock));
  return getGoal(db, goal.id, { clock });
}

export function deleteCheckin(db, checkinId) {
  const { changes } = db.prepare('DELETE FROM goal_checkins WHERE id = ?').run(int(checkinId, 'check-in id'));
  if (!changes) throw new NotFoundError('Check-in', checkinId);
  return { deleted: true };
}

export function deleteGoal(db, id) {
  const { changes } = db.prepare('DELETE FROM goals WHERE id = ?').run(int(id, 'goal id'));
  if (!changes) throw new NotFoundError('Goal', id);
  return { deleted: true };
}
