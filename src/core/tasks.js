import { transaction } from '../db.js';
import { NotFoundError, UserError } from './errors.js';
import { nowLocal, parseDate } from './time.js';
import { has, int, oneOf, str } from './validate.js';

export const PRIORITY_LABELS = { 1: 'high', 2: 'medium', 3: 'low', 4: 'someday' };
const STATUSES = ['open', 'done', 'dropped'];

const MINUTES = (cond) =>
  `COALESCE(SUM(CASE WHEN ${cond} THEN CAST(ROUND((julianday(b.end_at) - julianday(b.start_at)) * 1440) AS INTEGER) END), 0)`;

const TASK_SELECT = `
  SELECT t.*, g.title AS goal_title,
    ${MINUTES("b.status IN ('planned', 'done')")} AS scheduled_minutes,
    ${MINUTES("b.status = 'done'")} AS done_minutes,
    MIN(CASE WHEN b.status = 'planned' AND b.start_at >= :now THEN b.start_at END) AS next_session,
    COALESCE(SUM(CASE WHEN b.status = 'planned' AND b.start_at >= :now THEN 1 ELSE 0 END), 0) AS upcoming_sessions,
    COALESCE(SUM(CASE WHEN b.status = 'planned' AND b.end_at <= :now THEN 1 ELSE 0 END), 0) AS unconfirmed_sessions
  FROM tasks t
  LEFT JOIN goals g ON g.id = t.goal_id
  LEFT JOIN blocks b ON b.task_id = t.id AND b.kind = 'task'
`;

function enrich(row) {
  const remaining = row.estimate_minutes == null ? null : Math.max(0, row.estimate_minutes - row.scheduled_minutes);
  const needsScheduling =
    row.status === 'open' &&
    (row.estimate_minutes == null ? row.upcoming_sessions === 0 && row.scheduled_minutes === 0 : remaining > 0);
  return {
    ...row,
    priority_label: PRIORITY_LABELS[row.priority],
    remaining_minutes: remaining,
    needs_scheduling: needsScheduling,
  };
}

/**
 * @param {object} opts
 * @param {'open'|'done'|'dropped'|'all'} [opts.status]
 * @param {boolean} [opts.unscheduledOnly] only open tasks that still need time on the calendar
 * @param {string} [opts.dueBefore] YYYY-MM-DD, inclusive
 */
export function listTasks(db, { status = 'open', unscheduledOnly = false, dueBefore, goalId, clock } = {}) {
  const where = [];
  const params = { now: nowLocal(clock) };
  if (status !== 'all') {
    oneOf(status, 'status', [...STATUSES, 'all']);
    where.push('t.status = :status');
    params.status = status;
  }
  if (dueBefore) {
    where.push('t.due_date IS NOT NULL AND t.due_date <= :due');
    params.due = parseDate(dueBefore, 'due_before');
  }
  if (goalId != null) {
    where.push('t.goal_id = :goal');
    params.goal = int(goalId, 'goal_id');
  }
  const sql = `${TASK_SELECT}
    ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
    GROUP BY t.id
    ORDER BY t.status = 'open' DESC, t.due_date IS NULL, t.due_date, t.priority, t.created_at`;
  let rows = db.prepare(sql).all(params).map(enrich);
  if (unscheduledOnly) rows = rows.filter((t) => t.needs_scheduling);
  return rows;
}

export function getTask(db, id, { clock, withSessions = true } = {}) {
  const row = db.prepare(`${TASK_SELECT} WHERE t.id = :id GROUP BY t.id`).get({ id: int(id, 'task id'), now: nowLocal(clock) });
  if (!row) throw new NotFoundError('Task', id);
  const task = enrich(row);
  if (withSessions) {
    task.sessions = db
      .prepare(
        `SELECT id, start_at AS start, end_at AS end, notes, status, source FROM blocks
         WHERE task_id = ? ORDER BY start_at`,
      )
      .all(task.id);
  }
  return task;
}

function goalExists(db, goalId) {
  if (goalId == null) return null;
  const id = int(goalId, 'goal_id');
  if (!db.prepare('SELECT 1 FROM goals WHERE id = ?').get(id)) throw new NotFoundError('Goal', id);
  return id;
}

function normalize(db, input, partial) {
  const out = {};
  if (!partial || has(input, 'title')) out.title = str(input.title, 'title', { max: 200, required: true });
  if (has(input, 'notes')) out.notes = str(input.notes, 'notes', { max: 10000 });
  if (has(input, 'plan')) out.plan = str(input.plan, 'plan', { max: 20000, trim: false }).trim();
  if (has(input, 'due_date')) out.due_date = input.due_date === null || input.due_date === '' ? null : parseDate(input.due_date, 'due_date');
  if (has(input, 'estimate_minutes')) {
    out.estimate_minutes = int(input.estimate_minutes, 'estimate_minutes', { min: 5, max: 10000, nullable: true });
  }
  if (has(input, 'priority')) out.priority = int(input.priority, 'priority', { min: 1, max: 4 });
  if (has(input, 'status')) out.status = oneOf(input.status, 'status', STATUSES);
  if (has(input, 'goal_id')) out.goal_id = input.goal_id === '' ? null : goalExists(db, input.goal_id);
  return out;
}

export function createTask(db, input, { clock } = {}) {
  const t = normalize(db, input, false);
  const now = nowLocal(clock);
  const status = t.status ?? 'open';
  const { lastInsertRowid } = db
    .prepare(
      `INSERT INTO tasks (title, notes, due_date, estimate_minutes, priority, status, goal_id, plan, created_at, completed_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      t.title, t.notes ?? '', t.due_date ?? null, t.estimate_minutes ?? null, t.priority ?? 2,
      status, t.goal_id ?? null, t.plan ?? '', now, status === 'done' ? now : null,
    );
  return getTask(db, Number(lastInsertRowid), { clock });
}

export function updateTask(db, id, patch, { clock } = {}) {
  const existing = getTask(db, id, { clock, withSessions: false });
  const t = normalize(db, patch ?? {}, true);
  const keys = Object.keys(t);
  if (!keys.length) throw new UserError('nothing to update');
  const now = nowLocal(clock);
  transaction(db, () => {
    const sets = keys.map((k) => `${k} = :${k}`);
    const params = { ...t, id: existing.id };
    if (t.status && t.status !== existing.status) {
      sets.push('completed_at = :completed_at');
      params.completed_at = t.status === 'open' ? null : now;
      if (t.status !== 'open') {
        // Finished or dropped: free up any sessions still waiting in the future.
        db.prepare(`DELETE FROM blocks WHERE task_id = ? AND status = 'planned' AND start_at >= ?`).run(existing.id, now);
      }
    }
    db.prepare(`UPDATE tasks SET ${sets.join(', ')} WHERE id = :id`).run(params);
  });
  return getTask(db, existing.id, { clock });
}

export function deleteTask(db, id) {
  const { changes } = db.prepare('DELETE FROM tasks WHERE id = ?').run(int(id, 'task id'));
  if (!changes) throw new NotFoundError('Task', id);
  return { deleted: true };
}
