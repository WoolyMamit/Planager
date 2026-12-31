// Calendar blocks: work sessions (kind='task') and fixed events (kind='event'),
// plus the free-time math Claude uses to plan.

import { transaction } from '../db.js';
import { NotFoundError, UserError } from './errors.js';
import { occurrences } from './recurring.js';
import { getSettings } from './settings.js';
import { addDays, atMinute, dateOf, dayLabel, eachDay, minuteOfDay, minutesBetween, nowLocal, parseClock, parseDate, parseDateTime, weekdayKey } from './time.js';
import { has, int, oneOf, str } from './validate.js';

const BLOCK_SELECT = `
  SELECT b.id, b.kind, b.task_id, b.title, b.start_at AS start, b.end_at AS end, b.notes,
         b.source, b.status, b.pinned, b.created_at,
         t.title AS task_title, t.due_date AS task_due_date, t.due_time AS task_due_time, t.status AS task_status, t.priority AS task_priority,
         t.project_id AS project_id, p.title AS project_title
  FROM blocks b LEFT JOIN tasks t ON t.id = b.task_id LEFT JOIN projects p ON p.id = t.project_id
`;

const withDuration = (b) => ({ ...b, minutes: minutesBetween(b.start, b.end) });

/** Blocks overlapping the days [from, to] (inclusive). */
export function listBlocks(db, from, to, { includeSkipped = true } = {}) {
  const f = parseDate(from, 'start_date');
  const t = parseDate(to, 'end_date');
  if (t < f) throw new UserError('end_date must be on or after start_date');
  return db
    .prepare(
      `${BLOCK_SELECT}
       WHERE b.end_at > ? AND b.start_at < ? ${includeSkipped ? '' : "AND b.status != 'skipped'"}
       ORDER BY b.start_at, b.id`,
    )
    .all(`${f}T00:00`, `${addDays(t, 1)}T00:00`)
    .map(withDuration);
}

export function getBlock(db, id) {
  const row = db.prepare(`${BLOCK_SELECT} WHERE b.id = ?`).get(int(id, 'block id'));
  if (!row) throw new NotFoundError('Block', id);
  return withDuration(row);
}

/** Everything that takes up time: blocks (except skipped ones) and recurring events. */
export function busyBlocks(db, fromDT, toDT, excludeIds = []) {
  const blocks = db
    .prepare(
      `SELECT id, kind, title, start_at AS start, end_at AS end FROM blocks
       WHERE status != 'skipped' AND end_at > ? AND start_at < ? ORDER BY start_at`,
    )
    .all(fromDT, toDT)
    .filter((b) => !excludeIds.includes(b.id));
  const lastDay = toDT.slice(11) === '00:00' ? addDays(dateOf(toDT), -1) : dateOf(toDT);
  const repeats = lastDay >= dateOf(fromDT)
    ? occurrences(db, dateOf(fromDT), lastDay).filter((o) => o.end > fromDT && o.start < toDT)
    : [];
  return [...blocks, ...repeats].sort((a, b) => a.start.localeCompare(b.start));
}

/** Subtract sorted busy intervals from free intervals (all in minutes). */
function subtract(free, busy) {
  let result = free.map(([s, e]) => [s, e]);
  for (const [bs, be] of busy) {
    const next = [];
    for (const [s, e] of result) {
      if (be <= s || bs >= e) next.push([s, e]);
      else {
        if (bs > s) next.push([s, bs]);
        if (be < e) next.push([be, e]);
      }
    }
    result = next;
  }
  return result;
}

function windowsFor(settings, day) {
  return (settings.availability[weekdayKey(day)] ?? []).map(([s, e]) => [parseClock(s), parseClock(e)]);
}

const roundUp = (m, step) => Math.ceil(m / step) * step;

/**
 * Free time inside your availability windows, minus existing blocks (padded
 * by the buffer), minus anything already in the past.
 */
export function findFreeSlots(db, from, to, { minMinutes, clock } = {}) {
  const f = parseDate(from, 'start_date');
  const t = parseDate(to, 'end_date');
  if (t < f) throw new UserError('end_date must be on or after start_date');
  if (minutesBetween(`${f}T00:00`, `${t}T00:00`) > 62 * 1440) throw new UserError('range is limited to 62 days');
  const settings = getSettings(db);
  const { buffer_minutes: buffer, max_planned_minutes_per_day: dailyCap } = settings.planning;
  const min = minMinutes == null ? settings.planning.min_session_minutes : int(minMinutes, 'min_minutes', { min: 5, max: 1440 });
  const now = nowLocal(clock);
  const busy = busyBlocks(db, `${f}T00:00`, `${addDays(t, 1)}T00:00`);
  const plannedTask = db
    .prepare(
      `SELECT substr(start_at, 1, 10) AS day,
              SUM(CAST(ROUND((julianday(end_at) - julianday(start_at)) * 1440) AS INTEGER)) AS minutes
       FROM blocks WHERE kind = 'task' AND status != 'skipped' AND start_at >= ? AND start_at < ?
       GROUP BY day`,
    )
    .all(`${f}T00:00`, `${addDays(t, 1)}T00:00`);
  const plannedByDay = Object.fromEntries(plannedTask.map((r) => [r.day, r.minutes]));

  const days = [];
  for (const day of eachDay(f, t)) {
    if (day < dateOf(now)) continue;
    let free = windowsFor(settings, day);
    const dayBusy = busy
      .filter((b) => b.start < `${addDays(day, 1)}T00:00` && b.end > `${day}T00:00`)
      .map((b) => [minuteOfDay(b.start, day) - buffer, minuteOfDay(b.end, day) + buffer]);
    free = subtract(free, dayBusy);
    if (day === dateOf(now)) free = subtract(free, [[-Infinity, roundUp(minuteOfDay(now, day), 5)]]);
    const slots = free
      .filter(([s, e]) => e - s >= min)
      .map(([s, e]) => ({ start: atMinute(day, s), end: atMinute(day, e), minutes: e - s }));
    const planned = plannedByDay[day] ?? 0;
    days.push({
      date: day,
      label: dayLabel(day),
      weekday: weekdayKey(day),
      availability: (settings.availability[weekdayKey(day)] ?? []).map(([s, e]) => `${s}-${e}`),
      planned_task_minutes: planned,
      remaining_daily_capacity_minutes: Math.max(0, dailyCap - planned),
      free_slots: slots,
      total_free_minutes: slots.reduce((sum, s) => sum + s.minutes, 0),
    });
  }
  return { min_minutes: min, buffer_minutes: buffer, daily_cap_minutes: dailyCap, days };
}

function insideAvailability(settings, start, end) {
  const day = dateOf(start);
  const s = minuteOfDay(start, day);
  const e = minuteOfDay(end, day);
  return windowsFor(settings, day).some(([ws, we]) => s >= ws && e <= we);
}

function normalizeTimes(input, { requireSameDay }) {
  const start = parseDateTime(input.start, 'start');
  const end = parseDateTime(input.end, 'end');
  if (end <= start) throw new UserError(`end (${end}) must be after start (${start})`);
  if (requireSameDay && dateOf(start) !== dateOf(end) && end !== `${addDays(dateOf(start), 1)}T00:00`) {
    throw new UserError('a session must start and end on the same day');
  }
  if (minutesBetween(start, end) > 24 * 60) throw new UserError('a block cannot be longer than 24 hours');
  return { start, end };
}

function taskForBlock(db, taskId) {
  if (taskId == null) return null;
  const id = int(taskId, 'task_id');
  const task = db.prepare('SELECT id, title, status, due_date FROM tasks WHERE id = ?').get(id);
  if (!task) throw new NotFoundError('Task', id);
  return task;
}

const overlaps = (a, b) => a.start < b.end && b.start < a.end;
const describe = (b) =>
  `"${b.title}" ${b.start.replace('T', ' ')}-${b.end.slice(11)} (${b.kind === 'recurring' ? `recurring event ${b.recurring_id}` : `block ${b.id}`})`;

/**
 * Creates work sessions with strict checks. Used by Claude. All-or-nothing:
 * if any session is invalid, nothing is written and every problem is reported.
 */
export function scheduleSessions(db, sessions, options) {
  // The clash check and the insert share one lock, so two Claude sessions
  // working at once cannot book the same free slot.
  return transaction(db, () => scheduleUnlocked(db, sessions, options));
}

function scheduleUnlocked(db, sessions, { allowOutsideAvailability = false, source = 'claude', clock } = {}) {
  if (!Array.isArray(sessions) || sessions.length === 0) throw new UserError('sessions must be a non-empty list');
  if (sessions.length > 100) throw new UserError('at most 100 sessions per call');
  const settings = getSettings(db);
  const now = nowLocal(clock);
  const errors = [];
  const warnings = [];
  const prepared = [];

  sessions.forEach((input, i) => {
    const label = `sessions[${i}]`;
    try {
      if (!input || typeof input !== 'object') throw new UserError('must be an object with start, end and task_id or title');
      const { start, end } = normalizeTimes(input, { requireSameDay: true });
      const task = taskForBlock(db, input.task_id);
      if (task && task.status !== 'open') throw new UserError(`task ${task.id} is ${task.status}, not open`);
      const title = str(input.title, 'title', { max: 200 }) || task?.title;
      if (!title) throw new UserError('give either task_id or title');
      const notes = str(input.notes, 'notes', { max: 4000 });
      if (start < now) throw new UserError(`starts in the past (${start}; now is ${now})`);
      if (!allowOutsideAvailability && !insideAvailability(settings, start, end)) {
        const av = settings.availability[weekdayKey(dateOf(start))] ?? [];
        throw new UserError(
          `${start.replace('T', ' ')}-${end.slice(11)} is outside availability for ${weekdayKey(dateOf(start))} ` +
            `(${av.length ? av.map(([s, e]) => `${s}-${e}`).join(', ') : 'no availability'})`,
        );
      }
      const minutes = minutesBetween(start, end);
      if (minutes > settings.planning.max_session_minutes) {
        warnings.push(`${label}: ${minutes} min is longer than max_session_minutes (${settings.planning.max_session_minutes})`);
      }
      if (task?.due_date && dateOf(start) > task.due_date) {
        warnings.push(`${label}: scheduled after task ${task.id}'s due date (${task.due_date})`);
      }
      prepared.push({ i, label, start, end, title, notes, task_id: task?.id ?? null });
    } catch (err) {
      if (!(err instanceof UserError)) throw err;
      errors.push(`${label}: ${err.message}`);
    }
  });

  // Conflicts with existing blocks and with each other.
  if (prepared.length) {
    const minStart = prepared.reduce((m, p) => (p.start < m ? p.start : m), prepared[0].start);
    const maxEnd = prepared.reduce((m, p) => (p.end > m ? p.end : m), prepared[0].end);
    const existing = busyBlocks(db, minStart, maxEnd);
    for (const p of prepared) {
      const hit = existing.find((b) => overlaps(p, b));
      if (hit) errors.push(`${p.label}: overlaps existing ${describe(hit)}`);
    }
    for (let a = 0; a < prepared.length; a++) {
      for (let b = a + 1; b < prepared.length; b++) {
        if (overlaps(prepared[a], prepared[b])) errors.push(`${prepared[b].label}: overlaps ${prepared[a].label}`);
      }
    }
    // Soft check: daily capacity.
    const perDay = {};
    for (const p of prepared) perDay[dateOf(p.start)] = (perDay[dateOf(p.start)] ?? 0) + minutesBetween(p.start, p.end);
    for (const [day, added] of Object.entries(perDay)) {
      const { m = 0 } =
        db
          .prepare(
            `SELECT SUM(CAST(ROUND((julianday(end_at) - julianday(start_at)) * 1440) AS INTEGER)) AS m
             FROM blocks WHERE kind = 'task' AND status != 'skipped' AND start_at >= ? AND start_at < ?`,
          )
          .get(`${day}T00:00`, `${addDays(day, 1)}T00:00`) ?? {};
      const total = (m ?? 0) + added;
      if (total > settings.planning.max_planned_minutes_per_day) {
        warnings.push(`${day}: ${total} planned minutes exceeds the daily cap of ${settings.planning.max_planned_minutes_per_day}`);
      }
    }
  }

  if (errors.length) {
    throw new UserError(`No sessions were scheduled. Fix these problems and try again:\n- ${errors.join('\n- ')}`, { errors, warnings });
  }

  const created = transaction(db, () => {
    const insert = db.prepare(
      `INSERT INTO blocks (kind, task_id, title, start_at, end_at, notes, source, status, created_at)
       VALUES ('task', ?, ?, ?, ?, ?, ?, 'planned', ?)`,
    );
    return prepared.map((p) => Number(insert.run(p.task_id, p.title, p.start, p.end, p.notes, source, now).lastInsertRowid));
  });
  return { created: created.map((id) => getBlock(db, id)), warnings };
}

/** Lenient create used by the app UI: overlaps and past times are allowed. */
export function createBlock(db, input, { source = 'user', clock } = {}) {
  const kind = oneOf(input.kind ?? 'event', 'kind', ['task', 'event']);
  const { start, end } = normalizeTimes(input, { requireSameDay: false });
  const task = kind === 'task' ? taskForBlock(db, input.task_id) : null;
  const title = str(input.title, 'title', { max: 200 }) || task?.title;
  if (!title) throw new UserError('title is required');
  const notes = str(input.notes, 'notes', { max: 4000 });
  const status = oneOf(input.status ?? 'planned', 'status', ['planned', 'done', 'skipped']);
  const { lastInsertRowid } = db
    .prepare(
      `INSERT INTO blocks (kind, task_id, title, start_at, end_at, notes, source, status, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(kind, task?.id ?? null, title, start, end, notes, source, status, nowLocal(clock));
  return getBlock(db, Number(lastInsertRowid));
}

/**
 * Updates a block. With `strict`, a time change is re-validated like
 * scheduleSessions (availability, overlaps, not in the past).
 */
export function updateBlock(db, id, patch, options) {
  return transaction(db, () => updateBlockUnlocked(db, id, patch, options));
}

function updateBlockUnlocked(db, id, patch, { strict = false, allowOutsideAvailability = false, overridePin = false, clock } = {}) {
  const block = getBlock(db, id);
  const fields = {};
  const timeChange = has(patch, 'start') || has(patch, 'end');
  if (strict && timeChange && block.pinned && !overridePin) {
    throw new UserError(
      `block ${block.id} is pinned: the user placed it there themselves. Ask before moving it, then pass confirmed_by_user=true.`,
    );
  }
  if (has(patch, 'pinned')) fields.pinned = patch.pinned ? 1 : 0;
  // You moving or resizing a session pins it, so Claude's replanning leaves it be.
  else if (!strict && timeChange && block.kind === 'task') fields.pinned = 1;
  if (has(patch, 'title')) fields.title = str(patch.title, 'title', { max: 200, required: true });
  if (has(patch, 'task_id') && Number(patch.task_id) !== block.task_id) {
    if (block.kind !== 'task') throw new UserError('only a work session belongs to a task');
    const task = taskForBlock(db, patch.task_id);
    if (!task) throw new UserError('pick the task this session is for');
    fields.task_id = task.id;
    // A session named after its old task takes the new one's name.
    if ((fields.title ?? block.title) === block.task_title) fields.title = task.title;
  }
  if (has(patch, 'notes')) fields.notes = str(patch.notes, 'notes', { max: 4000 });
  if (has(patch, 'status')) fields.status = oneOf(patch.status, 'status', ['planned', 'done', 'skipped']);
  if (has(patch, 'start') || has(patch, 'end')) {
    const { start, end } = normalizeTimes(
      { start: patch.start ?? block.start, end: patch.end ?? block.end },
      { requireSameDay: strict },
    );
    if (strict) {
      const settings = getSettings(db);
      if (start < nowLocal(clock)) throw new UserError('cannot move a block into the past');
      if (!allowOutsideAvailability && block.kind === 'task' && !insideAvailability(settings, start, end)) {
        throw new UserError('new time is outside your availability (pass allow_outside_availability if the user asked for it)');
      }
      const hit = busyBlocks(db, start, end, [block.id]).find((b) => overlaps({ start, end }, b));
      if (hit) throw new UserError(`new time overlaps ${describe(hit)}`);
    }
    fields.start_at = start;
    fields.end_at = end;
  } else if (strict && block.status === 'skipped' && fields.status && fields.status !== 'skipped') {
    // A skipped session frees its slot, so something else may be there now.
    const hit = busyBlocks(db, block.start, block.end, [block.id]).find((b) => overlaps(block, b));
    if (hit) throw new UserError(`cannot restore block ${block.id}: its time now overlaps ${describe(hit)}`);
  }
  const keys = Object.keys(fields);
  if (!keys.length) throw new UserError('nothing to update');
  db.prepare(`UPDATE blocks SET ${keys.map((k) => `${k} = :${k}`).join(', ')} WHERE id = :id`).run({ ...fields, id: block.id });
  return getBlock(db, block.id);
}

export function deleteBlock(db, id) {
  const { changes } = db.prepare('DELETE FROM blocks WHERE id = ?').run(int(id, 'block id'));
  if (!changes) throw new NotFoundError('Block', id);
  return { deleted: true };
}

/**
 * Removes blocks by id, or every *planned work session that hasn't started
 * yet* in a date range (optionally only Claude's). Completed or past sessions
 * and events are never removed by a range clear.
 */
export function removeBlocks(db, { ids, from, to, onlyClaude = true, allowPinned = false, clock } = {}) {
  if (Array.isArray(ids) && ids.length) {
    const clean = ids.map((v) => int(v, 'id'));
    const pinned = allowPinned
      ? []
      : clean.filter((id) => db.prepare('SELECT pinned FROM blocks WHERE id = ?').get(id)?.pinned);
    const removed = transaction(db, () =>
      clean.filter((id) => !pinned.includes(id) && db.prepare('DELETE FROM blocks WHERE id = ?').run(id).changes > 0),
    );
    return { removed, pinned_kept: pinned, not_found: clean.filter((id) => !removed.includes(id) && !pinned.includes(id)) };
  }
  if (!from || !to) throw new UserError('give either ids, or start_date and end_date');
  const f = parseDate(from, 'start_date');
  const t = parseDate(to, 'end_date');
  const rows = db
    .prepare(
      `SELECT id FROM blocks WHERE kind = 'task' AND status = 'planned' AND pinned = 0
       AND start_at >= ? AND start_at >= ? AND start_at < ?
       ${onlyClaude ? "AND source = 'claude'" : ''}`,
    )
    .all(nowLocal(clock), `${f}T00:00`, `${addDays(t, 1)}T00:00`)
    .map((r) => r.id);
  transaction(db, () => {
    for (const id of rows) db.prepare('DELETE FROM blocks WHERE id = ?').run(id);
  });
  return { removed: rows, pinned_kept: [], not_found: [] };
}

/**
 * Past sessions still marked 'planned': you never said whether they happened.
 * openTasksOnly leaves out tasks already finished or dropped, so the app does
 * not keep asking about work that is over.
 */
export function unconfirmedSessions(db, { clock, limit = 20, openTasksOnly = false } = {}) {
  const open = openTasksOnly ? "AND t.status = 'open'" : '';
  return db
    .prepare(`${BLOCK_SELECT} WHERE b.kind = 'task' AND b.status = 'planned' AND b.end_at <= ? ${open} ORDER BY b.start_at DESC LIMIT ?`)
    .all(nowLocal(clock), limit)
    .map(withDuration);
}

