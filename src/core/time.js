// Date/time helpers.
//
// Everything is stored as *local wall-clock* strings, because this is a
// single-user planner that runs on one machine:
//   dates:      "YYYY-MM-DD"
//   date-times: "YYYY-MM-DDTHH:MM"
// Strings in these formats sort and compare correctly as plain text.

import { UserError } from './errors.js';

const pad = (n) => String(n).padStart(2, '0');

export const WEEKDAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];

export function formatDate(d) {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function formatDateTime(d) {
  return `${formatDate(d)}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function nowLocal(clock = new Date()) {
  return formatDateTime(clock);
}

export function todayLocal(clock = new Date()) {
  return formatDate(clock);
}

export function timeZoneName() {
  return Intl.DateTimeFormat().resolvedOptions().timeZone || 'local';
}

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const DATETIME_RE = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{1,2}):(\d{2})(?::\d{2}(?:\.\d+)?)?$/;
const HAS_OFFSET_RE = /(Z|[+-]\d{2}:?\d{2})$/i;

function validParts(y, m, d, hh = 0, mm = 0) {
  const dt = new Date(y, m - 1, d, hh, mm);
  return (
    dt.getFullYear() === y && dt.getMonth() === m - 1 && dt.getDate() === d &&
    hh >= 0 && hh <= 23 && mm >= 0 && mm <= 59
  );
}

/** Accepts "YYYY-MM-DD". Returns the same string or throws. */
export function parseDate(value, field = 'date') {
  if (typeof value !== 'string') throw new UserError(`${field} must be a string in YYYY-MM-DD format`);
  const v = value.trim();
  const m = DATE_RE.exec(v);
  if (!m || !validParts(+m[1], +m[2], +m[3])) {
    throw new UserError(`${field} must be a valid date in YYYY-MM-DD format (got "${value}")`);
  }
  return v;
}

/**
 * Accepts "YYYY-MM-DDTHH:MM", "YYYY-MM-DD HH:MM", optional seconds, or a full
 * ISO string with Z/offset (converted to local time). Returns "YYYY-MM-DDTHH:MM".
 */
export function parseDateTime(value, field = 'datetime') {
  if (typeof value !== 'string') throw new UserError(`${field} must be a string like 2026-01-31T14:30`);
  const v = value.trim();
  if (HAS_OFFSET_RE.test(v)) {
    const d = new Date(v);
    if (Number.isNaN(d.getTime())) throw new UserError(`${field} is not a valid date-time (got "${value}")`);
    return formatDateTime(d);
  }
  const m = DATETIME_RE.exec(v);
  if (!m || !validParts(+m[1], +m[2], +m[3], +m[4], +m[5])) {
    throw new UserError(`${field} must be a local date-time like 2026-01-31T14:30 (got "${value}")`);
  }
  return `${m[1]}-${m[2]}-${m[3]}T${pad(+m[4])}:${m[5]}`;
}

/** "HH:MM" -> minutes after midnight. Allows "24:00". */
export function parseClock(value, field = 'time') {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(value).trim());
  if (!m) throw new UserError(`${field} must look like HH:MM (got "${value}")`);
  const mins = +m[1] * 60 + +m[2];
  if (+m[2] > 59 || mins > 24 * 60) throw new UserError(`${field} is out of range (got "${value}")`);
  return mins;
}

export function clockString(minutes) {
  return `${pad(Math.floor(minutes / 60))}:${pad(minutes % 60)}`;
}

export function toDate(dateTime) {
  const [d, t = '00:00'] = dateTime.split('T');
  const [y, mo, da] = d.split('-').map(Number);
  const [hh, mm] = t.split(':').map(Number);
  return new Date(y, mo - 1, da, hh, mm);
}

export function minutesBetween(start, end) {
  return Math.round((toDate(end) - toDate(start)) / 60000);
}

export function addDays(date, n) {
  const [y, m, d] = date.split('-').map(Number);
  return formatDate(new Date(y, m - 1, d + n));
}

export function addMinutes(dateTime, n) {
  return formatDateTime(new Date(toDate(dateTime).getTime() + n * 60000));
}

export function weekdayKey(date) {
  const [y, m, d] = date.split('-').map(Number);
  return WEEKDAYS[new Date(y, m - 1, d).getDay()];
}

const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "Wed 16 Dec". Given to Claude so it copies weekdays instead of working them out (and getting them wrong). */
export function dayLabel(date) {
  const [y, m, d] = date.split('-').map(Number);
  return `${DAY_NAMES[new Date(y, m - 1, d).getDay()]} ${d} ${MONTH_NAMES[m - 1]}`;
}

/** "Wed 16 Dec 18:00-19:00", or with the end day spelled out when it is another day. */
export function spanLabel(start, end) {
  const endPart = end.slice(0, 10) === start.slice(0, 10) ? end.slice(11, 16) : `${dayLabel(end.slice(0, 10))} ${end.slice(11, 16)}`;
  return `${dayLabel(start.slice(0, 10))} ${start.slice(11, 16)}-${endPart}`;
}

export function dateOf(dateTime) {
  return dateTime.slice(0, 10);
}

/** Minutes after midnight of a "YYYY-MM-DDTHH:MM" string, relative to `day`. */
export function minuteOfDay(dateTime, day) {
  return minutesBetween(`${day}T00:00`, dateTime);
}

export function atMinute(day, minutes) {
  return addMinutes(`${day}T00:00`, minutes);
}

export function parseMonth(value, field = 'month') {
  const v = String(value ?? '').trim();
  const m = /^(\d{4})-(\d{2})$/.exec(v);
  if (!m || +m[2] < 1 || +m[2] > 12) throw new UserError(`${field} must look like YYYY-MM (got "${value}")`);
  return v;
}

export function currentMonth(clock = new Date()) {
  return todayLocal(clock).slice(0, 7);
}

/** First and last day of a "YYYY-MM" month. */
export function monthBounds(month) {
  const [y, m] = month.split('-').map(Number);
  const last = new Date(y, m, 0).getDate();
  return { first: `${month}-01`, last: `${month}-${pad(last)}`, days: last };
}

export function eachDay(from, to) {
  const out = [];
  for (let d = from; d <= to; d = addDays(d, 1)) out.push(d);
  return out;
}

/** Whole days from a to b (dates). DST-safe. */
export function daysBetween(a, b) {
  return Math.round(minutesBetween(`${a}T00:00`, `${b}T00:00`) / 1440);
}

export function daysInMonth(year, month) {
  return new Date(year, month, 0).getDate();
}
