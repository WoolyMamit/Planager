// Finding time and moving it, without dragging: sessions for a task, the rest
// of a late day, the next free slot for something skipped, and ending a session
// early. Find time, Running late and the slot after a skip only propose. What
// you accept is booked or moved exactly as it was shown.

import { transaction } from '../db.js';
import { NotFoundError, UserError } from './errors.js';
import { busyBlocks, findFreeSlots, getBlock, updateBlock } from './schedule.js';
import { getSettings } from './settings.js';
import { getTask } from './tasks.js';
import { addDays, addMinutes, atMinute, dateOf, dayLabel, daysBetween, minuteOfDay, minutesBetween, nowLocal, parseClock, parseDateTime, todayLocal, weekdayKey } from './time.js';
import { int, str } from './validate.js';

const LOOK_AHEAD = 14; // days to look through when nothing is due
const FARTHEST = 56; // days that work is spread over at most
const USUAL_NEED = 60; // minutes to look for when a task has no estimate
const SPREAD_SESSION = 60; // spread work comes in sessions of about this length

const roundUp = (m, step = 5) => Math.ceil(m / step) * step;
const roundDown = (m, step = 5) => Math.floor(m / step) * step;

/** Free task hours, day by day, as minute ranges that take() uses up. */
function openDays(db, from, to, { min, clock }) {
  const { days, buffer_minutes: buffer } = findFreeSlots(db, from, to, { minMinutes: Math.max(5, min), clock });
  return days.map((d) => ({
    date: d.date,
    room: d.remaining_daily_capacity_minutes,
    buffer,
    slots: d.free_slots.map((s) => [minuteOfDay(s.start, d.date), minuteOfDay(s.end, d.date)]),
  }));
}

/**
 * Planned sessions that come too late for their task: on a day after it is due,
 * or running past the hour it is. A due date that moves leaves them behind.
 */
export function lateSessions(db, taskId, { clock } = {}) {
  return db
    .prepare(
      `SELECT b.id, b.start_at AS start, b.end_at AS end FROM blocks b JOIN tasks t ON t.id = b.task_id
       WHERE t.id = ? AND t.status = 'open' AND b.status = 'planned' AND b.end_at > ?
         AND CASE WHEN t.due_time IS NULL THEN substr(b.start_at, 1, 10) > t.due_date ELSE b.end_at > t.due_date || 'T' || t.due_time END
       ORDER BY b.start_at`,
    )
    .all(taskId, nowLocal(clock));
}

/**
 * The next session out of `left` minutes of work, on one day: its earliest slot
 * that holds a whole session, or else its longest one. Leaves no scrap of work
 * shorter than a session unless `scraps` allows it. Null when the day has no place.
 */
function take(day, left, { min, max, scraps }) {
  const least = Math.min(min, left);
  let want = left <= max ? left : left - max < min ? Math.max(min, left - min) : max;
  want = Math.min(want, day.room);
  if (want < least) return null;
  const usable = day.slots.filter(([s, e]) => e - roundUp(s) >= least);
  if (!usable.length) return null;
  const slot = usable.find(([s, e]) => e - roundUp(s) >= want) ?? usable.reduce((a, b) => (b[1] - b[0] > a[1] - a[0] ? b : a));
  const start = roundUp(slot[0]);
  let len = Math.min(want, slot[1] - start);
  if (len < left) len = Math.max(least, roundDown(len));
  const rest = left - len;
  if (rest > 0 && rest < min && !scraps) {
    if (left - min < min) return null;
    len = left - min;
  }
  slot[0] = start + len + day.buffer;
  day.room -= len;
  return { start: atMinute(day.date, start), end: atMinute(day.date, start + len), minutes: len };
}

/** Puts `left` minutes into the days in order. Returns what found no place. */
function fill(days, left, out, limits) {
  for (const day of days) {
    while (left > 0) {
      const s = take(day, left, limits);
      if (!s) break;
      out.push(s);
      left -= s.minutes;
    }
  }
  return left;
}

/**
 * Sessions for a task in your free task hours: the earliest ones, or spread
 * over the days until it is due. The due day itself is used only when the days
 * before it are full. `minutes` defaults to the work not booked yet.
 */
export function proposeSessions(db, taskId, { minutes, spread = false, clock } = {}) {
  const task = getTask(db, taskId, { clock });
  if (task.status !== 'open') throw new UserError('This task is finished. Reopen it to book time for it.');
  const { min_session_minutes: min, max_session_minutes: max } = getSettings(db).planning;
  const today = todayLocal(clock);
  const due = task.due_date && task.due_date >= today ? task.due_date : null;
  // Sessions that come too late are to be replaced, so their work needs a place too.
  const late = due ? lateSessions(db, task.id, { clock }) : [];
  const need = minutes === undefined || minutes === null || minutes === ''
    ? (task.remaining_minutes ?? 0) + late.reduce((sum, s) => sum + minutesBetween(s.start, s.end), 0) || USUAL_NEED
    : int(minutes, 'The time needed', { min: 5, max: 10000 });
  const until = due ? (daysBetween(today, due) > FARTHEST ? addDays(today, FARTHEST) : due) : addDays(today, LOOK_AHEAD - 1);
  const days = openDays(db, today, until, { min: Math.min(min, need), clock });
  const dueDay = days.filter((d) => d.date === due);
  if (task.due_time) for (const d of dueDay) d.slots = d.slots.map(([s, e]) => [s, Math.min(e, parseClock(task.due_time))]).filter(([s, e]) => e > s);
  const before = days.filter((d) => d.date !== due);
  const limits = { min, max };
  const sessions = [];
  let left = need;

  if (spread) {
    const taken = new Set(task.sessions.filter((s) => s.status === 'planned').map((s) => dateOf(s.start)));
    const usable = before.filter((d) => d.slots.length && d.room >= Math.min(min, need));
    const fresh = usable.filter((d) => !taken.has(d.date));
    const pool = fresh.length ? fresh : usable;
    if (pool.length) {
      const target = Math.max(min, Math.min(max, SPREAD_SESSION));
      const count = Math.max(1, Math.min(pool.length, Math.ceil(need / target), Math.max(1, Math.floor(need / min))));
      const each = Math.min(max, roundUp(need / count));
      for (let i = 0; i < count && left > 0; i++) {
        const day = pool[Math.floor(((i + 0.5) * pool.length) / count)];
        const s = take(day, Math.min(each, left), { min, max, scraps: true });
        if (!s) continue;
        sessions.push(s);
        left -= s.minutes;
      }
    }
  }
  for (const scraps of [false, true]) {
    left = fill(before, left, sessions, { ...limits, scraps });
    left = fill(dueDay, left, sessions, { ...limits, scraps });
  }
  sessions.sort((a, b) => a.start.localeCompare(b.start));
  return { task_id: task.id, title: task.title, due_date: task.due_date, due_time: task.due_time, minutes: need, until, sessions, short_minutes: left, late };
}

const clash = (a, b) => a.start < b.end && b.start < a.end;
/** Does it start once the task is due? Without an hour, that is the day after. */
const tooLate = (start, day, time) => !!day && (time ? start >= `${day}T${time}` : dateOf(start) > day);
const when = (s) => `${dayLabel(dateOf(s.start))} ${s.start.slice(11)}`;

/** Books the sessions you accepted for a task, all or none. Any time is fine as long as nothing else is there. */
export function bookSessions(db, taskId, sessions, { instead = [], clock } = {}) {
  if (!Array.isArray(sessions) || !sessions.length) throw new UserError('Keep at least one session, or press Cancel.');
  if (sessions.length > 100) throw new UserError('That is more than 100 sessions.');
  return transaction(db, () => {
    const task = getTask(db, taskId, { clock, withSessions: false });
    if (task.status !== 'open') throw new UserError('This task is finished. Reopen it to book time for it.');
    const clean = sessions
      .map((s) => {
        const start = parseDateTime(s?.start, 'start');
        const end = parseDateTime(s?.end, 'end');
        if (end <= start) throw new UserError(`The session on ${when({ start })} ends before it starts.`);
        if (minutesBetween(start, end) > 24 * 60) throw new UserError(`The session on ${when({ start })} is longer than a day.`);
        return { start, end, notes: str(s.notes, 'notes', { max: 4000 }) };
      })
      .sort((a, b) => a.start.localeCompare(b.start));
    // The ones these replace go first, so their time is free again.
    for (const id of instead) db.prepare(`DELETE FROM blocks WHERE id = ? AND task_id = ? AND status = 'planned'`).run(int(id, 'instead'), task.id);
    const insert = db.prepare(
      `INSERT INTO blocks (kind, task_id, title, start_at, end_at, notes, source, status, created_at) VALUES ('task', ?, ?, ?, ?, ?, 'user', 'planned', ?)`,
    );
    const ids = clean.map((s, i) => {
      if (i && clash(clean[i - 1], s)) throw new UserError(`The sessions on ${when(clean[i - 1])} and ${when(s)} overlap.`);
      const hit = busyBlocks(db, s.start, s.end).find((b) => clash(s, b));
      if (hit) throw new UserError(`${when(s)} is taken by "${hit.title}". Pick another time.`);
      return s;
    }).map((s) => Number(insert.run(task.id, task.title, s.start, s.end, s.notes, nowLocal(clock)).lastInsertRowid));
    return ids.map((id) => getBlock(db, id));
  });
}

/**
 * The first free slot of `minutes` in your task hours that starts at or after
 * `after`. `taken` are slots promised to something else in the same proposal.
 */
function firstSlot(db, minutes, { after, taken = [], clock }) {
  const from = dateOf(after);
  for (const day of openDays(db, from, addDays(from, LOOK_AHEAD - 1), { min: minutes, clock })) {
    const mine = taken.filter((t) => dateOf(t.start) === day.date);
    if (day.room - mine.reduce((sum, t) => sum + minutesBetween(t.start, t.end), 0) < minutes) continue;
    for (const [s, e] of day.slots) {
      let start = Math.max(roundUp(s), day.date === from ? roundUp(minuteOfDay(after, day.date)) : 0);
      for (const t of mine) {
        const [ts, te] = [minuteOfDay(t.start, day.date), minuteOfDay(t.end, day.date)];
        if (start < te + day.buffer && start + minutes > ts - day.buffer) start = roundUp(te + day.buffer);
      }
      if (start + minutes <= e) return { start: atMinute(day.date, start), end: atMinute(day.date, start + minutes), minutes };
    }
  }
  return null;
}

/** After a skip: the next free time long enough for the session, or null. Never the time that was just skipped. */
export function nextSlotFor(db, blockId, { clock } = {}) {
  const block = getBlock(db, blockId);
  if (block.kind !== 'task') throw new UserError('only a work session can be moved to free time');
  if (block.task_id) {
    const task = getTask(db, block.task_id, { clock, withSessions: false });
    // Finished, or booked in full even without this one.
    if (task.status !== 'open' || task.remaining_minutes === 0) return { slot: null };
  }
  const now = nowLocal(clock);
  const slot = firstSlot(db, block.minutes, { after: block.end > now ? block.end : now, clock });
  return { slot: slot && { ...slot, after_due: tooLate(slot.start, block.task_due_date, block.task_due_time) } };
}

/** Books a skipped session again, at the time you accepted, with its notes. The skipped one stays as a record. */
export function bookAgain(db, blockId, { start, end }, { clock } = {}) {
  const block = getBlock(db, blockId);
  if (block.kind !== 'task') throw new UserError('only a work session can be booked again');
  if (block.task_id) return bookSessions(db, block.task_id, [{ start, end, notes: block.notes }], { clock })[0];
  const [from, to] = [parseDateTime(start, 'start'), parseDateTime(end, 'end')];
  if (to <= from) throw new UserError('It ends before it starts.');
  const hit = busyBlocks(db, from, to).find((b) => clash({ start: from, end: to }, b));
  if (hit) throw new UserError(`That time is taken by "${hit.title}". Pick another.`);
  const { lastInsertRowid } = db
    .prepare(`INSERT INTO blocks (kind, title, start_at, end_at, notes, source, status, created_at) VALUES ('task', ?, ?, ?, ?, 'user', 'planned', ?)`)
    .run(block.title, from, to, block.notes, nowLocal(clock));
  return getBlock(db, Number(lastInsertRowid));
}

// ---------- running late ----------

/** Today's sessions that are not over and not answered, in order. */
function restOfToday(db, now) {
  const today = dateOf(now);
  return db
    .prepare(
      `SELECT b.id FROM blocks b WHERE b.kind = 'task' AND b.status = 'planned' AND b.end_at > ? AND b.start_at >= ? AND b.start_at < ? ORDER BY b.start_at, b.id`,
    )
    .all(now, `${today}T00:00`, `${addDays(today, 1)}T00:00`)
    .map((r) => getBlock(db, r.id));
}

/** Booked on top of a fixed event on purpose, like studying during a quiet shift: at least half of it lies there. */
function onPurpose(s, f) {
  const overlap = minutesBetween(s.start > f.start ? s.start : f.start, s.end < f.end ? s.end : f.end);
  return overlap * 2 >= Math.min(s.minutes, minutesBetween(f.start, f.end));
}

/**
 * What the rest of today looks like `minutes` later. The next session moves by
 * that much, or, when it is already under way, ends that much later. The ones
 * after it move only as far as they have to. Events and classes stay put, and
 * sessions go around them. One that no longer fits into today gets the next
 * free slot on another day.
 */
export function lateProposal(db, { minutes = 30, clock } = {}) {
  const by = int(minutes, 'minutes', { min: 5, max: 240 });
  const now = nowLocal(clock);
  const today = dateOf(now);
  const midnight = `${addDays(today, 1)}T00:00`;
  const settings = getSettings(db);
  const buffer = settings.planning.buffer_minutes;
  const sessions = restOfToday(db, now);
  const fixed = busyBlocks(db, now, midnight, sessions.map((s) => s.id));
  // Late work may run past your task hours, or past where today was to end, by as much as you are late.
  const ends = [...(settings.availability[weekdayKey(today)] ?? []).map(([, e]) => atMinute(today, parseClock(e))), ...sessions.map((s) => s.end)];
  const latest = ends.length ? addMinutes(ends.sort().at(-1), by) : midnight;
  const limit = latest < midnight ? latest : midnight;
  const moves = [];
  const elsewhere = [];
  let last = null; // the session before: where it was and where it is now

  for (const s of sessions) {
    let { start, end } = s;
    let under = false;
    const inTheWay = fixed.filter((f) => !onPurpose(s, f));
    if (!last) {
      start = addMinutes(s.start, by);
      end = addMinutes(s.end, by);
      if (s.start <= now && start < now) {
        // Pushing it would still start it in the past, so it is under way: it takes longer.
        under = true;
        start = s.start;
        for (const f of inTheWay) if (f.end > s.end && f.start < end) end = f.start > s.end ? f.start : s.end;
      }
    } else {
      const gap = Math.max(0, Math.min(buffer, minutesBetween(last.end, s.start)));
      const earliest = addMinutes(last.now, gap);
      if (earliest > start) start = earliest;
      end = addMinutes(start, s.minutes);
    }
    if (!under) {
      // In order of time, so going around one never lands on an earlier one.
      for (const f of inTheWay) {
        if (start < addMinutes(f.end, buffer) && end > addMinutes(f.start, -buffer)) {
          start = addMinutes(f.end, buffer);
          end = addMinutes(start, s.minutes);
        }
      }
    }
    const move = { id: s.id, task_id: s.task_id, title: s.task_title || s.title, from: { start: s.start, end: s.end }, start, end, minutes: minutesBetween(start, end) };
    if (!under && (end > limit || dateOf(start) !== today)) {
      const slot = firstSlot(db, s.minutes, { after: midnight, taken: elsewhere, clock });
      if (slot) {
        elsewhere.push(slot);
        Object.assign(move, slot, { other_day: true, after_due: tooLate(slot.start, s.task_due_date, s.task_due_time) });
      } else Object.assign(move, { start: s.start, end: s.end, minutes: s.minutes, no_room: true });
    } else last = { end: s.end, now: end };
    move.changed = move.start !== s.start || move.end !== s.end;
    moves.push(move);
  }
  return { minutes: by, now, moves };
}

/** Moves the sessions the way the proposal showed them, all or none. Their pins stay as they were. */
export function applyMoves(db, moves, { clock } = {}) {
  if (!Array.isArray(moves) || !moves.length) throw new UserError('Nothing to move.');
  if (moves.length > 100) throw new UserError('That is more than 100 sessions.');
  return transaction(db, () => {
    const clean = moves.map((m) => {
      const block = getBlock(db, m?.id);
      if (block.kind !== 'task' || block.status !== 'planned') throw new UserError(`"${block.task_title || block.title}" changed in the meantime. Close this and try again.`);
      return { id: block.id, title: block.task_title || block.title, pinned: !!block.pinned, start: parseDateTime(m.start, 'start'), end: parseDateTime(m.end, 'end') };
    });
    const ids = clean.map((m) => m.id);
    for (const m of clean) {
      const before = getBlock(db, m.id);
      const hit = busyBlocks(db, m.start, m.end, ids).find((b) => clash(m, b) && !clash(before, b));
      if (hit) throw new UserError(`"${m.title}" would now run into "${hit.title}". Close this and try again.`);
    }
    for (const m of clean) updateBlock(db, m.id, { start: m.start, end: m.end, pinned: m.pinned }, { clock });
    return { moved: clean.length };
  });
}

/** Ends a running session now and marks it done. The rest of its time is free again. */
export function finishNow(db, blockId, { clock } = {}) {
  const block = getBlock(db, blockId);
  if (!block) throw new NotFoundError('Block', blockId);
  const now = nowLocal(clock);
  if (block.kind !== 'task') throw new UserError('only a work session can be finished');
  if (block.status !== 'planned' || now < block.start || now >= block.end) throw new UserError('That session is not running right now.');
  // To the nearest five minutes, like every other time on the calendar.
  const spent = Math.max(5, Math.round(minutesBetween(block.start, now) / 5) * 5);
  const end = spent < block.minutes ? addMinutes(block.start, spent) : block.end;
  const saved = updateBlock(db, block.id, { status: 'done', pinned: !!block.pinned, ...(end === block.end ? {} : { end }) }, { clock });
  return { ...saved, freed_minutes: block.minutes - saved.minutes };
}
