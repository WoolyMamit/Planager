// Date/time helpers.
//
// Everything is stored as *local wall-clock* strings, because this is a
// single-user planner that runs on one machine:
//   dates:      "YYYY-MM-DD"
//   date-times: "YYYY-MM-DDTHH:MM"
// Strings in these formats sort and compare correctly as plain text.
//
// Arithmetic on these strings is wall-clock arithmetic, done in UTC so the
// machine's time zone never leaks in. On a daylight-saving day 18:00 is still
// minute 1080 and 01:30 plus an hour is 02:30, which matches what the calendar
// draws and what SQLite's julianday() computes. Only "now" reads the local clock.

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

/** A wall-clock moment as a UTC Date, so no time zone or DST shift applies. */
function wall(y, m, d, hh = 0, mm = 0) {
  return new Date(Date.UTC(y, m - 1, d, hh, mm));
}

const wallDate = (dt) => `${dt.getUTCFullYear()}-${pad(dt.getUTCMonth() + 1)}-${pad(dt.getUTCDate())}`;
const wallDateTime = (dt) => `${wallDate(dt)}T${pad(dt.getUTCHours())}:${pad(dt.getUTCMinutes())}`;

function validParts(y, m, d, hh = 0, mm = 0) {
  if (y < 1000 || y > 9999) return false;
  const dt = wall(y, m, d, hh, mm);
  return (
    dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d &&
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

function toWall(dateTime) {
  const [d, t = '00:00'] = dateTime.split('T');
  const [y, mo, da] = d.split('-').map(Number);
  const [hh, mm] = t.split(':').map(Number);
  return wall(y, mo, da, hh, mm);
}

/** Wall-clock minutes from start to end. */
export function minutesBetween(start, end) {
  return Math.round((toWall(end) - toWall(start)) / 60000);
}

export function addDays(date, n) {
  const [y, m, d] = date.split('-').map(Number);
  return wallDate(wall(y, m, d + n));
}

/**
 * The same day n months later, or the last day of a shorter month. `day` is the
 * day of the month that is meant, for a date an earlier short month cut down.
 */
export function addMonths(date, n, day = Number(date.slice(8))) {
  const [y, m] = date.split('-').map(Number);
  const at = y * 12 + m - 1 + n;
  const [year, month] = [Math.floor(at / 12), (at % 12) + 1];
  return `${year}-${pad(month)}-${pad(Math.min(day, daysInMonth(year, month)))}`;
}

export function addMinutes(dateTime, n) {
  return wallDateTime(new Date(toWall(dateTime).getTime() + n * 60000));
}

export function weekdayKey(date) {
  const [y, m, d] = date.split('-').map(Number);
  return WEEKDAYS[wall(y, m, d).getUTCDay()];
}

const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "Wed 16 Dec". Given to Claude so it copies weekdays instead of working them out (and getting them wrong). */
export function dayLabel(date) {
  const [y, m, d] = date.split('-').map(Number);
  return `${DAY_NAMES[wall(y, m, d).getUTCDay()]} ${d} ${MONTH_NAMES[m - 1]}`;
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
  const last = daysInMonth(y, m);
  return { first: `${month}-01`, last: `${month}-${pad(last)}`, days: last };
}

export function eachDay(from, to) {
  const out = [];
  for (let d = from; d <= to; d = addDays(d, 1)) out.push(d);
  return out;
}

/** Whole days from a to b (dates). */
export function daysBetween(a, b) {
  return Math.round(minutesBetween(`${a}T00:00`, `${b}T00:00`) / 1440);
}

/** Checks a [from, to] date range for read queries: in order and no longer than maxDays. */
export function checkRange(from, to, maxDays, { fromField = 'start_date', toField = 'end_date' } = {}) {
  const f = parseDate(from, fromField);
  const t = parseDate(to, toField);
  if (t < f) throw new UserError(`${toField} must be on or after ${fromField}`);
  if (daysBetween(f, t) >= maxDays) throw new UserError(`range is limited to ${maxDays} days`);
  return [f, t];
}

export function daysInMonth(year, month) {
  return wall(year, month + 1, 0).getUTCDate();
}
