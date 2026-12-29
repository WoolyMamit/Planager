// Repeating blocked-out time: daily, weekly or monthly at fixed times.
// Occurrences are computed when needed, never stored, so editing the rule
// moves every future occurrence at once.

import { transaction } from '../db.js';
import { breaksBetween, inBreak } from './breaks.js';
import { NotFoundError, UserError } from './errors.js';
import { WEEKDAYS, addDays, daysBetween, daysInMonth, eachDay, nowLocal, parseClock, parseDate, weekdayKey } from './time.js';
import { int, oneOf, str } from './validate.js';

const FREQS = ['daily', 'weekly', 'monthly'];

function row(r) {
  return {
    ...r,
    weekdays: r.weekdays ? r.weekdays.split(',') : [],
    skip_dates: r.skip_dates ? r.skip_dates.split(',') : [],
    summary: describeRule(r),
  };
}

const ORD = { 1: 'first', 2: 'second', 3: 'third', 4: 'fourth', '-1': 'last' };
const DAY_NAME = { sun: 'Sunday', mon: 'Monday', tue: 'Tuesday', wed: 'Wednesday', thu: 'Thursday', fri: 'Friday', sat: 'Saturday' };

/** Plain-English rule, e.g. "Every 2 weeks on Mon, Wed, 09:00-17:00". */
export function describeRule(r) {
  const every = (unit) => (r.interval > 1 ? `Every ${r.interval} ${unit}s` : `Every ${unit}`);
  let when;
  if (r.freq === 'daily') when = r.interval > 1 ? `Every ${r.interval} days` : 'Every day';
  else if (r.freq === 'weekly') {
    const days = (Array.isArray(r.weekdays) ? r.weekdays : r.weekdays.split(',')).filter(Boolean);
    const list = days.length === 5 && !days.includes('sat') && !days.includes('sun') ? 'weekdays' : days.map((d) => d[0].toUpperCase() + d.slice(1)).join(', ');
    when = `${every('week')} on ${list}`;
  } else if (r.month_day) when = `${every('month')} on day ${r.month_day}`;
  else when = `${every('month')} on the ${ORD[r.month_week]} ${DAY_NAME[r.month_weekday]}`;
  return `${when}, ${r.start_time}-${r.end_time}`;
}

function normalize(input, existing) {
  const merged = { ...(existing ?? {}), ...input };
  const out = {};
  out.title = str(merged.title, 'title', { max: 200, required: true });
  out.freq = oneOf(merged.freq, 'freq', FREQS);
  out.interval = int(merged.interval ?? 1, 'interval', { min: 1, max: 52 });
  const start = parseClock(merged.start_time, 'start_time');
  const end = parseClock(merged.end_time, 'end_time');
  // An end before the start means the next morning.
  if (end === start) throw new UserError('end_time is the same as start_time');
  out.start_time = String(merged.start_time).trim().padStart(5, '0');
  out.end_time = String(merged.end_time).trim().padStart(5, '0');
  out.start_date = parseDate(merged.start_date, 'start_date');
  out.end_date = merged.end_date ? parseDate(merged.end_date, 'end_date') : null;
  if (out.end_date && out.end_date < out.start_date) throw new UserError('end_date must be on or after start_date');
  out.notes = str(merged.notes, 'notes', { max: 2000 });
  // Stops during breaks, like a class. A job goes on.
  out.pauses = merged.pauses ? 1 : 0;
  out.weekdays = '';
  out.month_day = null;
  out.month_week = null;
  out.month_weekday = null;
  if (out.freq === 'weekly') {
    const days = Array.isArray(merged.weekdays) ? merged.weekdays : String(merged.weekdays ?? '').split(',');
    const clean = [...new Set(days.map((d) => String(d).trim().toLowerCase().slice(0, 3)).filter(Boolean))];
    for (const d of clean) oneOf(d, 'weekdays', WEEKDAYS);
    if (!clean.length) throw new UserError('a weekly event needs at least one weekday');
    out.weekdays = WEEKDAYS.filter((d) => clean.includes(d)).join(',');
  } else if (out.freq === 'monthly') {
    if (merged.month_day != null && merged.month_day !== '') out.month_day = int(merged.month_day, 'month_day', { min: 1, max: 31 });
    else {
      out.month_week = int(merged.month_week, 'month_week (1-4, or -1 for last)');
      oneOf(out.month_week, 'month_week', [1, 2, 3, 4, -1]);
      out.month_weekday = oneOf(String(merged.month_weekday ?? '').slice(0, 3).toLowerCase(), 'month_weekday', WEEKDAYS);
    }
  }
  const skips = Array.isArray(merged.skip_dates) ? merged.skip_dates : String(merged.skip_dates ?? '').split(',').filter(Boolean);
  out.skip_dates = [...new Set(skips.map((d) => parseDate(d, 'skip_dates')))].sort().join(',');
  return out;
}

export function listRecurring(db) {
  return db.prepare('SELECT * FROM recurring_events ORDER BY start_time, title').all().map(row);
}

export function getRecurring(db, id) {
  const r = db.prepare('SELECT * FROM recurring_events WHERE id = ?').get(int(id, 'recurring event id'));
  if (!r) throw new NotFoundError('Recurring event', id);
  return row(r);
}

/** `projectId` is the course a class belongs to (see semesters.js). */
export function createRecurring(db, input, { clock, projectId = null } = {}) {
  const r = { ...normalize({ start_date: nowLocal(clock).slice(0, 10), ...input }), project_id: projectId };
  const cols = Object.keys(r);
  const { lastInsertRowid } = db
    .prepare(`INSERT INTO recurring_events (${cols.join(', ')}, created_at) VALUES (${cols.map((c) => `:${c}`).join(', ')}, :created_at)`)
    .run({ ...r, created_at: nowLocal(clock) });
  return getRecurring(db, Number(lastInsertRowid));
}

export function updateRecurring(db, id, patch) {
  const existing = getRecurring(db, id);
  const r = normalize(patch ?? {}, existing);
  db.prepare(`UPDATE recurring_events SET ${Object.keys(r).map((k) => `${k} = :${k}`).join(', ')} WHERE id = :id`).run({ ...r, id: existing.id });
  return getRecurring(db, existing.id);
}

export function deleteRecurring(db, id) {
  const { changes } = db.prepare('DELETE FROM recurring_events WHERE id = ?').run(int(id, 'recurring event id'));
  if (!changes) throw new NotFoundError('Recurring event', id);
  return { deleted: true };
}

/** Skips (or restores) one occurrence without touching the rest. */
export function skipOccurrence(db, id, date, options) {
  // skip_dates is read, changed and written back: hold the lock throughout.
  return transaction(db, () => skipUnlocked(db, id, date, options));
}

function skipUnlocked(db, id, date, { restore = false } = {}) {
  const r = getRecurring(db, id);
  const d = parseDate(date, 'date');
  const skips = new Set(r.skip_dates);
  if (restore) skips.delete(d);
  else skips.add(d);
  db.prepare('UPDATE recurring_events SET skip_dates = ? WHERE id = ?').run([...skips].sort().join(','), r.id);
  return getRecurring(db, r.id);
}

function nthWeekday(day) {
  const [y, m, d] = day.split('-').map(Number);
  const n = Math.ceil(d / 7);
  const last = d + 7 > daysInMonth(y, m);
  return { n, last };
}

/** Does rule r occur on date day? */
export function occursOn(r, day) {
  if (day < r.start_date || (r.end_date && day > r.end_date)) return false;
  const skips = Array.isArray(r.skip_dates) ? r.skip_dates : r.skip_dates.split(',');
  if (skips.includes(day)) return false;
  if (r.freq === 'daily') return daysBetween(r.start_date, day) % r.interval === 0;
  if (r.freq === 'weekly') {
    const days = Array.isArray(r.weekdays) ? r.weekdays : r.weekdays.split(',');
    if (!days.includes(weekdayKey(day))) return false;
    // Weeks counted Monday to Sunday from the start date's week.
    const monday = (d) => addDays(d, -((WEEKDAYS.indexOf(weekdayKey(d)) + 6) % 7));
    return Math.round(daysBetween(monday(r.start_date), monday(day)) / 7) % r.interval === 0;
  }
  const [sy, sm] = r.start_date.split('-').map(Number);
  const [y, m, d] = day.split('-').map(Number);
  if (((y - sy) * 12 + (m - sm)) % r.interval !== 0) return false;
  if (r.month_day) return d === Math.min(r.month_day, daysInMonth(y, m));
  if (weekdayKey(day) !== r.month_weekday) return false;
  const { n, last } = nthWeekday(day);
  return r.month_week === -1 ? last : n === r.month_week;
}

/**
 * Every occurrence that touches days [from, to], shaped like calendar blocks.
 * One that ran past midnight into the first day counts, under the date it began.
 */
export function occurrences(db, from, to, { rules } = {}) {
  const list = rules ?? listRecurring(db);
  if (!list.length) return [];
  const breaks = list.some((r) => r.pauses) ? breaksBetween(db, addDays(from, -1), to) : [];
  const out = [];
  for (const day of eachDay(addDays(from, -1), to)) {
    const off = inBreak(breaks, day);
    for (const r of list) {
      const overnight = r.end_time < r.start_time;
      if (day < from && !(overnight && r.end_time > '00:00')) continue;
      if (off && r.pauses) continue;
      if (!occursOn(r, day)) continue;
      out.push({
        id: `r${r.id}-${day}`,
        recurring_id: r.id,
        kind: 'recurring',
        title: r.title,
        start: `${day}T${r.start_time}`,
        end: `${overnight ? addDays(day, 1) : day}T${r.end_time}`,
        date: day,
        notes: r.notes,
        summary: r.summary,
        minutes: parseClock(r.end_time) - parseClock(r.start_time) + (overnight ? 1440 : 0),
      });
    }
  }
  return out.sort((a, b) => a.start.localeCompare(b.start));
}
