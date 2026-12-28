import { transaction } from '../db.js';
import { NotFoundError, UserError } from './errors.js';
import { listTaskFiles, removeTaskFolder } from './files.js';
import { nowLocal, parseDate } from './time.js';
import { has, int, oneOf, str } from './validate.js';

export const PRIORITY_LABELS = { 1: 'high', 2: 'medium', 3: 'low', 4: 'someday' };
const STATUSES = ['open', 'done', 'dropped'];

const MINUTES = (cond) =>
  `COALESCE(SUM(CASE WHEN ${cond} THEN CAST(ROUND((julianday(b.end_at) - julianday(b.start_at)) * 1440) AS INTEGER) END), 0)`;

const TASK_SELECT = `
  SELECT t.*, g.title AS project_title,
    (SELECT COUNT(*) FROM task_files f WHERE f.task_id = t.id) AS file_count,
    ${MINUTES("b.status IN ('planned', 'done')")} AS scheduled_minutes,
    ${MINUTES("b.status = 'done'")} AS done_minutes,
    MIN(CASE WHEN b.status = 'planned' AND b.start_at >= :now THEN b.start_at END) AS next_session,
    COALESCE(SUM(CASE WHEN b.status = 'planned' AND b.start_at >= :now THEN 1 ELSE 0 END), 0) AS upcoming_sessions,
    COALESCE(SUM(CASE WHEN b.status = 'planned' AND b.end_at <= :now THEN 1 ELSE 0 END), 0) AS unconfirmed_sessions,
    COALESCE(SUM(CASE WHEN b.status = 'planned' AND b.start_at >= :now AND b.source = 'claude' AND b.pinned = 0 THEN 1 ELSE 0 END), 0) AS claude_sessions
  FROM tasks t
  LEFT JOIN projects g ON g.id = t.project_id
  LEFT JOIN blocks b ON b.task_id = t.id AND b.kind = 'task'
`;

/** Claude's estimate wins when it has one: it is made with your track record in mind. */
export const effectiveEstimate = (t) => t.claude_estimate_minutes ?? t.estimate_minutes ?? null;

function enrich(row) {
  const estimate = effectiveEstimate(row);
  const remaining = estimate == null ? null : Math.max(0, estimate - row.scheduled_minutes);
  const needsScheduling =
    row.status === 'open' && (estimate == null ? row.upcoming_sessions === 0 && row.scheduled_minutes === 0 : remaining > 0);
  return {
    ...row,
    priority_label: PRIORITY_LABELS[row.priority],
    effective_estimate_minutes: estimate,
    remaining_minutes: remaining,
    needs_scheduling: needsScheduling,
  };
}

/**
 * @param {object} opts
 * @param {'open'|'done'|'dropped'|'all'} [opts.status]
 * @param {boolean} [opts.unscheduledOnly] only open tasks that still need time on the calendar
 * @param {string} [opts.dueBefore] YYYY-MM-DD, inclusive
 * @param {number} [opts.limit] at most this many. Open tasks come first, soonest due, then the rest, latest finished
 */
export function listTasks(db, { status = 'open', unscheduledOnly = false, dueBefore, projectId, limit, clock } = {}) {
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
  if (projectId != null) {
    where.push('t.project_id = :project');
    params.project = int(projectId, 'project_id');
  }
  const max = limit == null ? null : int(limit, 'limit', { min: 1, max: 5000 });
  const order = `ORDER BY t.status = 'open' DESC, CASE WHEN t.status != 'open' THEN t.completed_at END DESC,
    t.due_date IS NULL, t.due_date, t.priority, t.created_at, t.id`;
  if (max && !unscheduledOnly) {
    // Pick the rows first, so session times are only added up for the ones returned.
    const picked = `SELECT t.id FROM tasks t ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ${order} LIMIT :limit`;
    where.splice(0, where.length, `t.id IN (${picked})`);
    params.limit = max;
  }
  const sql = `${TASK_SELECT}
    ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
    GROUP BY t.id
    ${order}`;
  let rows = db.prepare(sql).all(params).map(enrich);
  if (unscheduledOnly) rows = rows.filter((t) => t.needs_scheduling);
  return max ? rows.slice(0, max) : rows;
}

export function getTask(db, id, { clock, withSessions = true } = {}) {
  const row = db.prepare(`${TASK_SELECT} WHERE t.id = :id GROUP BY t.id`).get({ id: int(id, 'task id'), now: nowLocal(clock) });
  if (!row) throw new NotFoundError('Task', id);
  const task = enrich(row);
  if (withSessions) {
    task.sessions = db
      .prepare(
        `SELECT id, start_at AS start, end_at AS end, notes, status, source, pinned FROM blocks
         WHERE task_id = ? ORDER BY start_at`,
      )
      .all(task.id);
    task.files = listTaskFiles(db, task.id);
  }
  return task;
}

function projectExists(db, projectId) {
  if (projectId == null) return null;
  const id = int(projectId, 'project_id');
  if (!db.prepare('SELECT 1 FROM projects WHERE id = ?').get(id)) throw new NotFoundError('Project', id);
  return id;
}

function normalize(db, input, partial) {
  const out = {};
  if (!partial || has(input, 'title')) out.title = str(input.title, 'title', { max: 200, required: true });
  // "notes" is the old name for the description.
  const description = has(input, 'description') ? input.description : input.notes;
  if (description !== undefined) out.description = str(description, 'description', { max: 20000 });
  if (has(input, 'plan')) out.plan = str(input.plan, 'plan', { max: 20000, trim: false }).trim();
  if (has(input, 'claude_estimate_minutes')) {
    out.claude_estimate_minutes = int(input.claude_estimate_minutes, 'claude_estimate_minutes', { min: 5, max: 10000, nullable: true });
  }
  if (has(input, 'estimate_note')) out.estimate_note = str(input.estimate_note, 'estimate_note', { max: 2000 });
  if (has(input, 'actual_minutes')) out.actual_minutes = int(input.actual_minutes, 'actual_minutes', { min: 1, max: 100000, nullable: true });
  if (has(input, 'due_date')) out.due_date = input.due_date === null || input.due_date === '' ? null : parseDate(input.due_date, 'due_date');
  if (has(input, 'estimate_minutes')) {
    out.estimate_minutes = int(input.estimate_minutes, 'estimate_minutes', { min: 5, max: 10000, nullable: true });
  }
  if (has(input, 'priority')) out.priority = int(input.priority, 'priority', { min: 1, max: 4 });
  if (has(input, 'status')) out.status = oneOf(input.status, 'status', STATUSES);
  if (has(input, 'project_id')) out.project_id = input.project_id === '' ? null : projectExists(db, input.project_id);
  return out;
}

export function createTask(db, input, { clock } = {}) {
  const t = normalize(db, input, false);
  const now = nowLocal(clock);
  const status = t.status ?? 'open';
  const { lastInsertRowid } = db
    .prepare(
      `INSERT INTO tasks (title, description, due_date, estimate_minutes, priority, status, project_id, plan, created_at, completed_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      t.title, t.description ?? '', t.due_date ?? null, t.estimate_minutes ?? null, t.priority ?? 2,
      status, t.project_id ?? null, t.plan ?? '', now, status === 'done' ? now : null,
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
    if (has(t, 'plan')) {
      sets.push('planned_at = :planned_at');
      params.planned_at = t.plan ? now : null;
    }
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
  const taskId = int(id, 'task id');
  const { changes } = db.prepare('DELETE FROM tasks WHERE id = ?').run(taskId);
  if (!changes) throw new NotFoundError('Task', id);
  removeTaskFolder(db, taskId);
  return { deleted: true };
}

const median = (xs) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
};
const round2 = (x) => (x == null ? null : Math.round(x * 100) / 100);

/**
 * How long finished tasks really took compared to the estimates. Uses the
 * actual time you entered, or else the time in sessions you marked done.
 */
export function estimationHistory(db, { limit = 30 } = {}) {
  const rows = db
    .prepare(
      `SELECT t.id, t.title, t.description, t.estimate_minutes, t.claude_estimate_minutes, t.actual_minutes, t.completed_at,
         COALESCE((SELECT SUM(CAST(ROUND((julianday(b.end_at) - julianday(b.start_at)) * 1440) AS INTEGER))
                   FROM blocks b WHERE b.task_id = t.id AND b.status = 'done'), 0) AS done_minutes
       FROM tasks t WHERE t.status = 'done' ORDER BY t.completed_at DESC LIMIT ?`,
    )
    .all(int(limit, 'limit', { min: 1, max: 200 }))
    .map((r) => {
      const actual = r.actual_minutes ?? (r.done_minutes > 0 ? r.done_minutes : null);
      return {
        id: r.id,
        title: r.title,
        description: r.description.slice(0, 300),
        your_estimate_minutes: r.estimate_minutes,
        claude_estimate_minutes: r.claude_estimate_minutes,
        actual_minutes: actual,
        actual_source: r.actual_minutes != null ? 'entered' : actual != null ? 'done sessions' : null,
        completed_at: r.completed_at,
      };
    })
    .filter((r) => r.actual_minutes != null);
  const ratios = (key) => rows.filter((r) => r[key]).map((r) => r.actual_minutes / r[key]);
  const yours = ratios('your_estimate_minutes');
  const claude = ratios('claude_estimate_minutes');
  const line = (xs, who) =>
    xs.length < 3
      ? `${xs.length} finished task${xs.length === 1 ? '' : 's'} with ${who} estimate and a real time: not enough to judge yet`
      : `tasks take about ${round2(median(xs))}x ${who} estimate (median of ${xs.length})`;
  return {
    tasks: rows,
    summary: {
      finished_with_actual_time: rows.length,
      median_actual_over_your_estimate: round2(median(yours)),
      median_actual_over_claude_estimate: round2(median(claude)),
      your_estimates: line(yours, 'your'),
      claude_estimates: line(claude, "Claude's"),
    },
  };
}
