// Reminders: what to tell you now. The desktop app asks every few seconds and
// shows each answer as a notification. Each one is given once, even if Compass
// was closed or the computer asleep when its moment came, as long as it still
// helps: a class that began hours ago is not worth a reminder.

import { transaction } from '../db.js';
import { listBills } from './budget.js';
import { occurrences } from './recurring.js';
import { listBlocks } from './schedule.js';
import { getSettings } from './settings.js';
import { addDays, addMinutes, dateOf, minutesBetween, nowLocal } from './time.js';

export const LEAD_MINUTES = 10; // before a class, an event or a session
const STILL_USEFUL = 5; // minutes after something started
export const EVENING = '18:00'; // for what is due tomorrow
const MORNING = '09:00'; // for a bill due today
const NIGHT = '21:00';
const KEEP_DAYS = 60;
const CANVAS_FRESH = 180; // minutes after Compass saw a change in Canvas

const MAX_TITLE = 63; // what a Windows tray notification holds
const MAX_BODY = 250;
const cut = (s, max) => (s.length > max ? `${s.slice(0, max - 1).trimEnd()}…` : s);
const firstLine = (s) => String(s ?? '').split('\n').map((l) => l.trim()).find(Boolean) ?? '';
const names = (list) => (list.length > 4 ? [...list.slice(0, 3), `and ${list.length - 3} more`] : list).join('\n');

function starting(db, now, time) {
  const today = dateOf(now);
  const from = addMinutes(now, -STILL_USEFUL);
  const to = addMinutes(now, LEAD_MINUTES);
  const soon = [...listBlocks(db, today, addDays(today, 1), { includeSkipped: false }), ...occurrences(db, today, addDays(today, 1))]
    .filter((b) => b.start > from && b.start <= to && (b.kind !== 'task' || b.status === 'planned'))
    // A finished task keeps a session only when it has already begun.
    .filter((b) => !b.task_id || b.task_status === 'open');
  return soon.map((b) => {
    const left = minutesBetween(now, b.start);
    const title = b.kind === 'task' ? b.task_title || b.title : b.title;
    const when = left > 1 ? `in ${left} minutes` : left === 1 ? 'in 1 minute' : left === 0 ? 'starts now' : `started at ${time(b.start)}`;
    const notes = firstLine(b.notes);
    return {
      key: `start:${b.kind === 'recurring' ? `r${b.recurring_id}` : b.id}:${b.start}`,
      // The time stays readable when a long name has to be cut.
      title: `${cut(title, MAX_TITLE - when.length - 1)} ${when}`,
      body: cut(`${time(b.start)} - ${time(b.end)}${notes ? `\n${notes}` : ''}`, MAX_BODY),
      open: b.task_id ? `#/tasks/${b.task_id}` : `#/calendar/week/${dateOf(b.start)}`,
      until: b.end,
    };
  });
}

const canvasKey = (t) => `canvas:${t.id}:${t.due_date}T${t.due_time ?? ''}`;

/** What is due on a day: tasks, project deadlines and final exams. */
function dueOn(db, day, time) {
  const tasks = db.prepare(`SELECT id, title, due_time FROM tasks WHERE status = 'open' AND due_date = ? ORDER BY due_time IS NULL, due_time, priority, id`).all(day);
  const projects = db.prepare(`SELECT id, title FROM projects WHERE status = 'active' AND target_date = ? ORDER BY id`).all(day);
  const exams = db
    .prepare(`SELECT b.title, b.start_at FROM projects p JOIN blocks b ON b.id = p.exam_id WHERE p.status = 'active' AND b.status = 'planned' AND substr(b.start_at, 1, 10) = ? ORDER BY b.start_at`)
    .all(day);
  return [
    ...exams.map((e) => ({ name: `${e.title}, ${time(e.start_at)}`, open: `#/calendar/week/${day}`, exam: true })),
    ...tasks.map((t) => ({ name: t.due_time ? `${t.title}, ${time(`${day}T${t.due_time}`)}` : t.title, open: `#/tasks/${t.id}`, key: canvasKey({ ...t, due_date: day }) })),
    ...projects.map((p) => ({ name: p.title, open: `#/projects/${p.id}` })),
  ];
}

/** The day the due reminder is about: tomorrow from the evening on. Before that today, which helps if Compass was not running the evening before. */
const dueDay = (now) => (now.slice(11) >= EVENING ? addDays(dateOf(now), 1) : dateOf(now));

function due(db, now, time) {
  const day = dueDay(now);
  const tomorrow = day > dateOf(now);
  const list = dueOn(db, day, time);
  if (!list.length) return [];
  const word = tomorrow ? 'tomorrow' : 'today';
  const Word = tomorrow ? 'Tomorrow' : 'Today';
  const one = list.length === 1 ? list[0] : null;
  return [{
    key: `due:${day}`,
    covers: [`due:${day}`, ...list.flatMap((x) => x.key ?? [])], // no second one from fromCanvas()
    title: one ? cut(one.exam ? `${Word}: ${one.name}` : `Due ${word}: ${one.name}`, MAX_TITLE) : list.some((x) => x.exam) ? `${Word}: ${list.length} things` : `${list.length} things due ${word}`,
    body: cut(names(list.map((x) => x.name)), MAX_BODY),
    open: one ? one.open : '#/overview',
    until: `${addDays(day, 1)}T00:00`,
  }];
}

/**
 * Something Canvas brought or moved in the last hours that is due by tomorrow.
 * The evening reminder would come too late for it, or was given already.
 */
function fromCanvas(db, now, time) {
  const today = dateOf(now);
  const given = db.prepare('SELECT 1 FROM reminders_sent WHERE key = ?');
  const list = db
    .prepare(
      `SELECT t.id, t.title, t.due_date, t.due_time, n.kind FROM canvas_news n JOIN tasks t ON t.id = n.task_id
       WHERE t.status = 'open' AND n.kind IN ('new', 'moved') AND t.due_date BETWEEN ? AND ? AND n.at >= ?
         AND n.at > COALESCE((SELECT json_extract(value, '$.connected_at') FROM settings WHERE key = 'canvas'), '')
       ORDER BY t.due_date, t.due_time IS NULL, t.due_time, t.id`,
    )
    .all(today, addDays(today, 1), addMinutes(now, -CANVAS_FRESH))
    .filter((t) => `${t.due_date}T${t.due_time ?? '24:00'}` > now)
    .map((t) => ({ ...t, key: canvasKey(t) }))
    .filter((t) => !given.get(t.key))
    // In the reminder of what is due that day, which is about to be given.
    .filter((t) => t.due_date !== dueDay(now) || given.get(`due:${t.due_date}`));
  // The first morning of a semester can bring a dozen. That is one thing to say, not twelve.
  if (list.length > 2) {
    return [{
      key: list[0].key,
      covers: list.map((t) => t.key),
      title: `${list.length} due dates from Canvas, by tomorrow`,
      body: cut(names(list.map((t) => t.title)), MAX_BODY),
      open: '#/overview',
      until: `${addDays(today, 2)}T00:00`,
    }];
  }
  return list.map((t) => ({
    key: t.key,
    title: cut(`${t.kind === 'moved' ? 'Now due' : 'New, due'} ${t.due_date === today ? 'today' : 'tomorrow'}: ${t.title}`, MAX_TITLE),
    body: `From Canvas${t.due_time ? `\nBy ${time(`${t.due_date}T${t.due_time}`)}` : ''}`,
    open: `#/tasks/${t.id}`,
    until: `${addDays(t.due_date, 1)}T00:00`,
  }));
}

function bills(db, now) {
  const today = dateOf(now);
  const clock = now.slice(11);
  if (clock < MORNING || clock >= NIGHT) return [];
  // No amounts: a notification can be read by whoever sits next to you.
  const list = listBills(db, today.slice(0, 7)).filter((b) => b.active && !b.paid && b.due_date === today);
  if (!list.length) return [];
  return [{
    key: `bills:${today}`,
    title: list.length === 1 ? `${cut(list[0].name, MAX_TITLE - 13)} is due today` : `${list.length} bills due today`,
    body: cut(names(list.map((b) => b.name)), MAX_BODY),
    open: '#/money',
    until: `${addDays(today, 1)}T00:00`,
  }];
}

export const remindersOn = (settings) => Object.values(settings.reminders).some(Boolean);

/**
 * The reminders to show right now. Each is handed out once and written down as
 * given. `time` turns a date-time into the clock time to print.
 */
export function takeReminders(db, { clock, time = (at) => at.slice(11) } = {}) {
  const on = getSettings(db).reminders;
  const now = nowLocal(clock);
  const all = [...(on.start ? starting(db, now, time) : []), ...(on.due ? [...due(db, now, time), ...fromCanvas(db, now, time)] : []), ...(on.bills ? bills(db, now) : [])];
  const given = db.prepare('SELECT 1 FROM reminders_sent WHERE key = ?');
  // Most calls find nothing to say. Those only read.
  if (!all.some((r) => !given.get(r.key))) return [];
  return transaction(db, () => {
    const fresh = all.filter((r) => !given.get(r.key));
    const write = db.prepare('INSERT OR IGNORE INTO reminders_sent (key, at) VALUES (?, ?)');
    for (const r of fresh) for (const key of r.covers ?? [r.key]) write.run(key, now);
    db.prepare('DELETE FROM reminders_sent WHERE at < ?').run(`${addDays(dateOf(now), -KEEP_DAYS)}T00:00`);
    return fresh;
  });
}
