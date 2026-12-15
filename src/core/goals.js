import { NotFoundError, UserError } from './errors.js';
import { nowLocal, parseDate } from './time.js';
import { has, int, num, oneOf, str } from './validate.js';

const GOAL_SELECT = `
  SELECT g.*,
    COALESCE(SUM(CASE WHEN t.status != 'dropped' THEN 1 ELSE 0 END), 0) AS tasks_total,
    COALESCE(SUM(CASE WHEN t.status = 'done' THEN 1 ELSE 0 END), 0) AS tasks_done
  FROM goals g LEFT JOIN tasks t ON t.goal_id = g.id
`;

function enrich(g) {
  let progress = 0;
  if (g.kind === 'numeric') progress = g.target_value ? g.current_value / g.target_value : 0;
  else progress = g.tasks_total ? g.tasks_done / g.tasks_total : 0;
  return { ...g, progress: Math.max(0, Math.min(1, Math.round(progress * 1000) / 1000)) };
}

export function listGoals(db, { status = 'active' } = {}) {
  const where = status === 'all' ? '' : 'WHERE g.status = :status';
  if (status !== 'all') oneOf(status, 'status', ['active', 'completed', 'archived', 'all']);
  return db
    .prepare(`${GOAL_SELECT} ${where} GROUP BY g.id ORDER BY g.status = 'active' DESC, g.target_date IS NULL, g.target_date, g.id`)
    .all(status === 'all' ? {} : { status })
    .map(enrich);
}

export function getGoal(db, id) {
  const row = db.prepare(`${GOAL_SELECT} WHERE g.id = ? GROUP BY g.id`).get(int(id, 'goal id'));
  if (!row) throw new NotFoundError('Goal', id);
  const goal = enrich(row);
  goal.tasks = db
    .prepare('SELECT id, title, status, due_date, priority FROM tasks WHERE goal_id = ? ORDER BY status, due_date IS NULL, due_date')
    .all(goal.id);
  return goal;
}

function normalize(input, partial) {
  const out = {};
  if (!partial || has(input, 'title')) out.title = str(input.title, 'title', { max: 200, required: true });
  if (has(input, 'description')) out.description = str(input.description, 'description', { max: 4000 });
  if (has(input, 'kind')) out.kind = oneOf(input.kind, 'kind', ['tasks', 'numeric']);
  if (has(input, 'target_value')) out.target_value = num(input.target_value, 'target_value', { min: 0, nullable: true });
  if (has(input, 'current_value')) out.current_value = num(input.current_value, 'current_value');
  if (has(input, 'unit')) out.unit = str(input.unit, 'unit', { max: 40 });
  if (has(input, 'target_date')) out.target_date = input.target_date ? parseDate(input.target_date, 'target_date') : null;
  if (has(input, 'status')) out.status = oneOf(input.status, 'status', ['active', 'completed', 'archived']);
  return out;
}

export function createGoal(db, input, { clock } = {}) {
  const g = normalize(input, false);
  const kind = g.kind ?? 'tasks';
  if (kind === 'numeric' && !(g.target_value > 0)) throw new UserError('a numeric goal needs a target_value greater than 0');
  const { lastInsertRowid } = db
    .prepare(
      `INSERT INTO goals (title, description, kind, target_value, current_value, unit, target_date, status, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'active', ?)`,
    )
    .run(g.title, g.description ?? '', kind, g.target_value ?? null, g.current_value ?? 0, g.unit ?? '', g.target_date ?? null, nowLocal(clock));
  return getGoal(db, Number(lastInsertRowid));
}

export function updateGoal(db, id, patch, { clock } = {}) {
  const goal = getGoal(db, id);
  const g = normalize(patch ?? {}, true);
  const keys = Object.keys(g);
  if (!keys.length) throw new UserError('nothing to update');
  const kind = g.kind ?? goal.kind;
  const target = has(g, 'target_value') ? g.target_value : goal.target_value;
  if (kind === 'numeric' && !(target > 0)) throw new UserError('a numeric goal needs a target_value greater than 0');
  const sets = keys.map((k) => `${k} = :${k}`);
  const params = { ...g, id: goal.id };
  if (g.status && g.status !== goal.status) {
    sets.push('completed_at = :completed_at');
    params.completed_at = g.status === 'completed' ? nowLocal(clock) : null;
  }
  db.prepare(`UPDATE goals SET ${sets.join(', ')} WHERE id = :id`).run(params);
  return getGoal(db, goal.id);
}

/** Adds to (or sets) a numeric goal's current value. */
export function logGoalProgress(db, id, { add, set } = {}) {
  const goal = getGoal(db, id);
  if (goal.kind !== 'numeric') {
    throw new UserError(`goal ${goal.id} tracks linked tasks; its progress moves when those tasks are marked done`);
  }
  let value;
  if (set !== undefined && set !== null) value = num(set, 'set');
  else if (add !== undefined && add !== null) value = goal.current_value + num(add, 'add');
  else throw new UserError('give either add or set');
  db.prepare('UPDATE goals SET current_value = ? WHERE id = ?').run(value, goal.id);
  return getGoal(db, goal.id);
}

export function deleteGoal(db, id) {
  const { changes } = db.prepare('DELETE FROM goals WHERE id = ?').run(int(id, 'goal id'));
  if (!changes) throw new NotFoundError('Goal', id);
  return { deleted: true };
}
