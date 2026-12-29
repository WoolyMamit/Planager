// Breaks: days without classes, such as spring break or a holiday. A repeating
// event that is marked to stop during breaks disappears for those days, and
// comes back by itself.

import { NotFoundError, UserError } from './errors.js';
import { daysBetween, nowLocal, parseDate } from './time.js';
import { has, int, str } from './validate.js';

const LONGEST = 200;

export const listBreaks = (db) => db.prepare('SELECT id, title, start_date, end_date FROM breaks ORDER BY start_date, id').all();

/** Breaks that touch the days [from, to]. */
export function breaksBetween(db, from, to) {
  return db.prepare('SELECT id, title, start_date, end_date FROM breaks WHERE start_date <= ? AND end_date >= ? ORDER BY start_date, id').all(to, from);
}

export const inBreak = (breaks, day) => breaks.some((b) => b.start_date <= day && day <= b.end_date);

function getBreak(db, id) {
  const row = db.prepare('SELECT id, title, start_date, end_date FROM breaks WHERE id = ?').get(int(id, 'break id'));
  if (!row) throw new NotFoundError('Break', id);
  return row;
}

function normalize(input) {
  const title = str(input.title, 'title', { max: 100 }) || 'Break';
  if (!input.start_date) throw new UserError(`${title}: pick its first day.`);
  const start = parseDate(input.start_date, 'start_date');
  // One day off needs only one date.
  const end = input.end_date ? parseDate(input.end_date, 'end_date') : start;
  if (end < start) throw new UserError(`${title}: the last day is before the first.`);
  if (daysBetween(start, end) > LONGEST) throw new UserError(`${title} is longer than ${LONGEST} days. Check its dates.`);
  return { title, start_date: start, end_date: end };
}

export function createBreak(db, input, { clock } = {}) {
  const b = normalize(input ?? {});
  // The same one again, from a second semester form say, stays one.
  const same = db.prepare('SELECT id FROM breaks WHERE title = ? COLLATE NOCASE AND start_date = ? AND end_date = ?').get(b.title, b.start_date, b.end_date);
  if (same) return getBreak(db, same.id);
  const { lastInsertRowid } = db
    .prepare('INSERT INTO breaks (title, start_date, end_date, created_at) VALUES (?, ?, ?, ?)')
    .run(b.title, b.start_date, b.end_date, nowLocal(clock));
  return getBreak(db, Number(lastInsertRowid));
}

export function updateBreak(db, id, patch) {
  const old = getBreak(db, id);
  const b = normalize({ ...old, ...Object.fromEntries(['title', 'start_date', 'end_date'].filter((k) => has(patch ?? {}, k)).map((k) => [k, patch[k]])) });
  db.prepare('UPDATE breaks SET title = ?, start_date = ?, end_date = ? WHERE id = ?').run(b.title, b.start_date, b.end_date, old.id);
  return getBreak(db, old.id);
}

export function deleteBreak(db, id) {
  const { changes } = db.prepare('DELETE FROM breaks WHERE id = ?').run(int(id, 'break id'));
  if (!changes) throw new NotFoundError('Break', id);
  return { deleted: true };
}
