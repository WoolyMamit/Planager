// Overview: the home page. A banner with the date and a greeting, then two
// columns. Left: work sessions that need an answer, what is new from Canvas
// when it is connected, today's schedule, what is
// due in the next two weeks and your active projects. Right: the month at a
// glance, what is coming up, tasks with no time booked yet, and bills.

import { agendaHandlers, agendaItem, itemsOn } from '../agenda.js';
import { api } from '../api.js';
import { ownPicture, picture } from '../art.js';
import { busyTaskIds } from '../assistant.js';
import { leaveOutCourse } from '../canvas.js';
import { openDoneDialog, openTaskDialog } from '../dialogs.js';
import { openBannerPicker } from '../pictures.js';
import { markSession, openFindTime, openRunningLate } from '../reschedule.js';
import { seaScene, SKIES, skyFor, tendSea } from '../sea.js';
import {
  addDays, dueChip, fmtDate, fmtRange, fmtTime, html, money, monthLabel, nowISO, onActions, parseISODate, plural, progressBar, raw,
  relativeDay, relativeDistance, shiftMonth, toast, todayISO,
} from '../ui.js';
import { openNewProject } from './projects.js';
import { isScheduled } from './tasks.js';

const DUE_DAYS = 14;
const AHEAD_DAYS = 30;
const DUE_ROWS = 8;
const UNPLANNED_ROWS = 5;
const UPCOMING_ROWS = 7;
const PROJECT_TILES = 6;
const LATE_BILL_DAYS = 10;

let cal = null;
let drawn = null; // the Today card on screen: its items, its HTML and when it was made
let miniMonth = null;
let miniTicket = 0;

// Card icons: thin strokes in the accent color, so each card is easy to find.
const ICONS = {
  today: '<circle cx="12" cy="12" r="4"/><path d="M12 2.5v2.5M12 19v2.5M2.5 12H5M19 12h2.5M5.3 5.3l1.8 1.8M16.9 16.9l1.8 1.8M5.3 18.7l1.8-1.8M16.9 7.1l1.8-1.8"/>',
  due: '<path d="M5 21V4h11.5l-2 3.6 2 3.6H5"/>',
  projects: '<path d="M12 3l9 5-9 5-9-5 9-5z"/><path d="M3 12.5l9 5 9-5"/><path d="M3 17l9 5 9-5"/>',
  month: '<rect x="3.5" y="5" width="17" height="15.5" rx="2"/><path d="M3.5 10h17M8 3v4M16 3v4"/>',
  upcoming: '<path d="M12 3c.6 4.8 4.2 8.4 9 9-4.8.6-8.4 4.2-9 9-.6-4.8-4.2-8.4-9-9 4.8-.6 8.4-4.2 9-9z"/>',
  unplanned: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/>',
  bills: '<path d="M6 3h12v18l-3-2-3 2-3-2-3 2z"/><path d="M9 8h6M9 12h6M9 16h3"/>',
  canvas: '<path d="M2.5 9.5 12 5l9.5 4.5L12 14z"/><path d="M6.5 11.5v4.2c1.5 1.3 3.3 2 5.5 2s4-.7 5.5-2v-4.2"/><path d="M21.5 9.5V15"/>',
  question: '<circle cx="12" cy="12" r="8.5"/><path d="M9.6 9.4a2.5 2.5 0 1 1 3.4 2.3c-.7.3-1 .9-1 1.6v.4"/><path d="M12 17h.01"/>',
  picture: '<rect x="3.5" y="5" width="17" height="14" rx="2"/><circle cx="9" cy="10" r="1.6"/><path d="M4 17l5-4.5 3.5 3 3-2.5L20 17"/>',
};
const icon = (name) => raw(`<svg class="h-icon" viewBox="0 0 24 24" aria-hidden="true">${ICONS[name]}</svg>`);

function cardHead(name, title, extra = '') {
  return html`<header class="card-head"><h2>${icon(name)}${title}</h2>${extra}</header>`;
}

function greeting(hour) {
  if (hour < 5) return 'Up late';
  if (hour < 12) return 'Good morning';
  if (hour < 17) return 'Good afternoon';
  return 'Good evening';
}

/** Claude at work on a task, if it is. */
function claudeState(t, busy) {
  const state = busy.get(t.id);
  return state ? html`<span class="chip chip-claude blink">${state === 'running' ? 'Claude is planning' : 'Waiting for Claude'}</span>` : '';
}

function timeButton(t) {
  return html`<button class="btn btn-small" data-action="find-time" data-id="${t.id}" title="Proposes sessions for this task in your free hours">Find time</button>`;
}

function projectChip(t) {
  return t.project_id && t.project_title ? html`<a class="chip chip-project" href="#/projects/${t.project_id}">${t.project_title}</a>` : '';
}

// ---------- banner ----------

function hero({ settings, today, sessions, events, off, dueToday, overdue, billsSoon, billsLate }) {
  const now = new Date();
  const banner = settings.appearance?.banner ?? '';
  const era = settings.appearance?.theme;
  const own = banner.startsWith('file:');
  const fixed = banner.slice(4); // 'art:dusk' keeps it dusk
  const sky = SKIES.includes(fixed) ? fixed : skyFor(now.getHours());
  const art = raw(own ? ownPicture(banner, 'hero-art') : seaScene({ era, sky, className: 'hero-art' }));
  const name = settings.profile?.name;
  const done = sessions.filter((b) => b.status === 'done').length;
  const facts = [
    off,
    sessions.length && (done ? `${done} of ${plural(sessions.length, 'work session')} done` : `${plural(sessions.length, 'work session')} today`),
    events && plural(events, 'event'),
    dueToday && `${plural(dueToday, 'task')} due today`,
    overdue && `${plural(overdue, 'task')} overdue`,
    billsLate && `${plural(billsLate, 'bill')} overdue`,
    billsSoon && `${plural(billsSoon, 'bill')} due this week`,
  ].filter(Boolean);
  return html`
    <section class="hero ${own ? 'hero-photo' : `hero-${era} hero-${sky}`}">
      ${art}
      <div class="hero-body">
        <p class="hero-date">${fmtDate(today, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' })}</p>
        <h1>${greeting(now.getHours())}${name ? `, ${name}` : ''}</h1>
        <p class="hero-facts">${facts.length ? facts.map((f) => html`<span>${f}</span>`) : 'Nothing on the calendar today.'}</p>
        <div class="row gap-s wrap hero-actions">
          <button class="btn btn-primary" data-action="new-task">+ New task</button>
        </div>
      </div>
      <button class="btn btn-small hero-change" data-action="banner">${icon('picture')}Change picture</button>
    </section>`;
}

// ---------- left column ----------

function sessionDay(start, today) {
  const day = start.slice(0, 10);
  if (day === today) return 'Today';
  if (day === addDays(today, -1)) return 'Yesterday';
  return fmtDate(day);
}

// Work sessions that ended without being marked done or skipped. Answering
// keeps real times accurate and frees skipped work to be planned again.
function pastSessions(list, today) {
  if (!list.length) return '';
  return html`<section class="card past-sessions">
    ${cardHead('question', list.length === 1 ? 'Did this happen?' : 'Did these happen?')}
    <ul class="check-list">${list.map((s) => html`
      <li>
        <span class="past-session">
          <a href="#/tasks/${s.task_id}">${s.task_title}</a>
          <span class="muted small">${sessionDay(s.start, today)}, ${fmtRange(s)}${s.notes ? `. ${s.notes}` : ''}</span>
        </span>
        <span class="row gap-s">
          <button class="btn btn-small" data-action="session-status" data-status="done" data-id="${s.id}">Done</button>
          <button class="btn btn-small btn-ghost" data-action="session-status" data-status="skipped" data-id="${s.id}">Skipped</button>
        </span>
      </li>`)}</ul>
  </section>`;
}

function schedule(items, today) {
  const sessions = items.filter((b) => b.kind === 'task');
  const done = sessions.filter((b) => b.status === 'done').length;
  const now = nowISO();
  const left = sessions.some((b) => b.status === 'planned' && b.end > now);
  const head = cardHead('today', html`Today${sessions.length ? html` <span class="count">${done} of ${sessions.length} done</span>` : ''}`,
    html`<span class="row gap-s">${left ? html`<button class="btn btn-small" data-action="late" title="Moves the rest of today">Running late</button>` : ''}
      <a class="card-link" href="#/calendar/week/${today}">Open the week ›</a></span>`);
  if (!items.length) {
    return html`<section class="card" data-today>${head}<p class="empty">Nothing on the calendar today.</p></section>`;
  }
  const rows = [];
  let marked = false;
  for (const b of items) {
    if (!marked && b.start > now) {
      rows.push(html`<li class="now-mark"><span>Now ${fmtTime(now)}</span></li>`);
      marked = true;
    }
    rows.push(agendaItem(b));
  }
  if (!marked) rows.push(html`<li class="now-mark"><span>Now ${fmtTime(now)}</span></li>`);
  return html`<section class="card" data-today>${head}<ul class="agenda">${rows}</ul></section>`;
}

/** "Wed, Jan 20, 10:00 AM" */
const dueWords = (date, time) => `${fmtDate(date)}${time ? `, ${fmtTime(`${date}T${time}`)}` : ''}`;

// Due dates that Canvas brought or changed since you last pressed Got it. A
// date that moved comes first: that one can cost you.
const MOVED_ROWS = 5; // a teacher can move a whole semester by a week
function canvasNews(c) {
  const { new: fresh, moved, gone } = c.news;
  if (!fresh.length && !moved.length && !gone.length) return '';
  const noProject = c.courses.filter((x) => x.use && !x.project_id && !x.chosen && x.open_tasks);
  const line = (main, small, button = '') => html`<li><span class="news-line">${main} <span class="small muted">${small}</span></span>${button}</li>`;
  const task = (n) => html`<a href="#/tasks/${n.id}">${n.title}</a>`;
  return html`<section class="card canvas-news">
    ${cardHead('canvas', 'New from Canvas', html`<button class="btn btn-small" data-action="canvas-seen">Got it</button>`)}
    <ul class="check-list">
      ${moved.slice(0, MOVED_ROWS).map((n) => html`
        <li><span class="news-line">${task(n)}
          <span class="small">Now due <strong>${dueWords(n.due_date, n.due_time)}</strong>${n.was_date ? html` <s class="muted">${dueWords(n.was_date, n.was_time)}</s>` : ''}${
            n.late_sessions ? html` <span class="chip chip-warn">${n.late_sessions === 1 ? '1 session is' : `${n.late_sessions} sessions are`} too late</span>` : ''}</span></span>
          ${n.late_sessions ? html`<button class="btn btn-small" data-action="find-time" data-id="${n.id}">Find time</button>` : ''}</li>`)}
      ${moved.length > MOVED_ROWS ? line(html`<a href="#/tasks">${plural(moved.length - MOVED_ROWS, 'more date')} moved</a>`, '') : ''}
      ${gone.map((n) => (!n.listed
        // A class you dropped, or one the teacher took down for now.
        ? line(html`<span>${n.course}</span>`, `Not in Canvas any more. ${n.count === 1 ? 'Its open task is' : `Its ${n.count} open tasks are`} still here.`,
          html`<button class="btn btn-small" data-action="canvas-remove" data-id="${n.course_id}" data-name="${n.course}" data-count="${n.count}">Remove ${n.count === 1 ? 'it' : 'them'}</button>`)
        : n.count === 1
          ? line(task(n), `Not in Canvas any more. It was due ${dueWords(n.due_date, n.due_time)}.`)
          : line(html`<a href="#/tasks">${n.count} due dates</a>`, `in ${n.course} are not in Canvas any more`)))}
      ${fresh.map((n) => (n.count === 1
        ? line(task(n), `New, due ${dueWords(n.due_date, n.due_time)}`)
        : line(html`<a href="#/tasks">${n.count} new due dates</a>`, `in ${n.course}`)))}
    </ul>
    ${noProject.length ? html`<p class="small canvas-unplaced">${noProject.map((x) => x.code).join(', ')} ${noProject.length === 1 ? 'has' : 'have'} no project yet. <a href="#/settings/canvas">Choose one</a></p>` : ''}
  </section>`;
}

/** Canvas not answering for days means due dates may be missing, which is worth a line where you look for them. */
function canvasSilent(c) {
  if (!c.stale) return '';
  return html`<p class="small text-warn">Canvas has not answered${c.checked_at ? ` since ${fmtDate(c.checked_at.slice(0, 10))}` : ''}, so new due dates may be missing. <a href="#/settings/canvas">See why</a></p>`;
}

function dueSoon(rows, total, doneCount, busy, hasOpen, silent) {
  const head = cardHead('due', html`Due in the next 2 weeks${doneCount ? html` <span class="count">${doneCount} of ${total} done</span>` : ''}`,
    html`<a class="card-link" href="#/tasks">All tasks ›</a>`);
  if (!rows.length) {
    return html`<section class="card">${head}${silent}
      <p class="empty">${hasOpen ? 'Nothing due in the next two weeks.' : 'No open tasks yet.'}</p>
      ${hasOpen ? '' : html`<button class="btn btn-small" data-action="new-task">+ New task</button>`}
    </section>`;
  }
  const shown = rows.slice(0, DUE_ROWS);
  return html`<section class="card">${head}${silent}
    <ul class="task-lines">${shown.map((t) => {
      const done = t.status === 'done';
      return html`
        <li class="${done ? 'is-finished' : ''} ${t.priority === 1 && !done ? 'is-urgent' : ''}">
          <input type="checkbox" data-action="toggle-task" data-id="${t.id}" ${done ? raw('checked') : ''} aria-label="${done ? 'Reopen' : 'Mark'} ${t.title}${done ? '' : ' done'}" />
          <span class="task-line">
            <a class="task-line-title" href="#/tasks/${t.id}">${t.title}</a>
            <span class="task-meta">${projectChip(t)}${done ? html`<span class="chip">Done</span>` : dueChip(t.due_date, 'open', t.due_time)}${t.priority === 1 && !done ? html`<span class="chip prio-chip-1">High</span>` : ''}${
              !done && !isScheduled(t) && !busy.get(t.id) ? html`<span class="chip chip-muted">Not scheduled</span>` : ''}${claudeState(t, busy)}</span>
          </span>
          ${done || isScheduled(t) ? '' : timeButton(t)}
        </li>`;
    })}</ul>
    ${rows.length > shown.length ? html`<a class="card-more" href="#/tasks">${rows.length - shown.length} more on the Tasks page ›</a>` : ''}
  </section>`;
}

function projectTile(p) {
  const measure = p.measurable
    ? `${Number(p.current_value).toLocaleString()} of ${Number(p.target_value).toLocaleString()} ${p.unit}`.trim()
    : p.tasks_total
      ? `${p.tasks_done} of ${plural(p.tasks_total, 'task')} done`
      : 'No tasks yet';
  return html`
    <li>
      <a class="ptile" href="#/projects/${p.id}">
        ${raw(picture(p.image, p.id, 'ptile-art'))}
        <span class="ptile-body">
          <span class="ptile-title">${p.title}</span>
          ${p.target_date
            ? html`<span class="ptile-when ${p.target_date < todayISO() ? 'text-danger' : ''}">Deadline ${relativeDistance(p.target_date)}</span>`
            : p.final_exam && p.final_exam.end >= nowISO() ? html`<span class="ptile-when">Final exam ${relativeDistance(p.final_exam.start.slice(0, 10))}</span>` : ''}
          ${p.progress != null ? progressBar(p.progress, { tone: 'project' }) : ''}
          <span class="ptile-meta">${measure}${p.progress != null ? html`<span>${Math.round(p.progress * 100)}%</span>` : ''}</span>
        </span>
      </a>
    </li>`;
}

function projectsCard(list) {
  const head = cardHead('projects', html`Active projects${list.length ? html` <span class="count">${list.length}</span>` : ''}`,
    html`<span class="row gap-s">${list.length > PROJECT_TILES ? html`<a class="card-link" href="#/projects">View all ›</a>` : ''}
      <button class="btn btn-small" data-action="new-project">+ New project</button></span>`);
  if (!list.length) {
    return html`<section class="card">${head}<p class="empty">No active projects. A project groups tasks that belong together, like a course or a club.</p></section>`;
  }
  // Nearest deadline first, then the rest in the order the list gives.
  const sorted = [...list].sort((a, b) => (a.target_date ?? '9999').localeCompare(b.target_date ?? '9999'));
  return html`<section class="card">${head}<ul class="ptiles">${sorted.slice(0, PROJECT_TILES).map(projectTile)}</ul></section>`;
}

// ---------- right column ----------

function gridRange(month, weekStart) {
  const first = parseISODate(`${month}-01`);
  const offset = (first.getDay() - (weekStart === 'mon' ? 1 : 0) + 7) % 7;
  const start = addDays(`${month}-01`, -offset);
  // Always six rows, so the card keeps its height from month to month.
  return { start, end: addDays(start, 41) };
}

const MARKS = [
  ['work', 'Work planned'],
  ['event', 'Event'],
  ['due', 'Task due'],
  ['deadline', 'Project deadline'],
  ['bill', 'Bill due'],
];

function monthMarks(mcal) {
  const marks = new Map();
  const add = (date, kind) => {
    if (!marks.has(date)) marks.set(date, new Set());
    marks.get(date).add(kind);
  };
  for (const b of mcal.blocks) {
    if (b.kind === 'task' && b.status !== 'skipped') add(b.start.slice(0, 10), 'work');
    else if (b.kind === 'event') add(b.start.slice(0, 10), 'event');
  }
  for (const t of mcal.tasks_due) if (t.status === 'open') add(t.due_date, 'due');
  for (const p of mcal.projects) add(p.target_date, 'deadline');
  for (const b of mcal.bills) if (b.active && !b.paid) add(b.due_date, 'bill');
  return marks;
}

function monthCard(month, mcal, weekStart, today) {
  const { start } = gridRange(month, weekStart);
  const marks = monthMarks(mcal);
  const days = Array.from({ length: 42 }, (_, i) => addDays(start, i));
  const used = new Set([...marks.entries()].filter(([d]) => d.startsWith(month)).flatMap(([, s]) => [...s]));
  return html`
    <section class="card mini-month" data-mini>
      <header class="card-head">
        <h2>${icon('month')}${monthLabel(month)}</h2>
        <span class="row gap-s">
          ${month !== today.slice(0, 7) ? html`<button class="btn btn-small btn-ghost" data-action="mini-month" data-month="${today.slice(0, 7)}">This month</button>` : ''}
          <button class="icon-btn" data-action="mini-month" data-month="${shiftMonth(month, -1)}" aria-label="Previous month">‹</button>
          <button class="icon-btn" data-action="mini-month" data-month="${shiftMonth(month, 1)}" aria-label="Next month">›</button>
        </span>
      </header>
      <div class="mc-grid">
        ${days.slice(0, 7).map((d) => html`<span class="mc-wd" aria-hidden="true">${fmtDate(d, { weekday: 'narrow' })}</span>`)}
        ${days.map((d) => {
          const kinds = MARKS.filter(([k]) => marks.get(d)?.has(k));
          const label = `${fmtDate(d, { weekday: 'long', month: 'long', day: 'numeric' })}${kinds.length ? `: ${kinds.map(([, l]) => l).join(', ')}` : ''}`;
          return html`<a class="mc-day ${d.startsWith(month) ? '' : 'is-out'} ${d === today ? 'is-today' : ''} ${d < today ? 'is-past' : ''}"
              href="#/calendar/week/${d}" aria-label="${label}" title="${label}">
            <span class="mc-num">${Number(d.slice(8))}</span>
            <span class="mc-marks">${kinds.map(([k]) => html`<i class="mk mk-${k}"></i>`)}</span>
          </a>`;
        })}
      </div>
      ${used.size
        ? html`<p class="legend mc-legend">${MARKS.filter(([k]) => used.has(k)).map(([k, l]) => html`<span><i class="mk mk-${k}"></i>${l}</span>`)}</p>`
        : html`<p class="empty">Nothing booked this month.</p>`}
    </section>`;
}

function dateTile(date) {
  const d = parseISODate(date);
  return html`<span class="date-tile" aria-hidden="true"><span>${d.toLocaleDateString(undefined, { month: 'short' })}</span><strong>${d.getDate()}</strong></span>`;
}

// One-off events after today, project deadlines and breaks from today on.
// Repeating events are left out: they would fill the list. The Today card has today's.
function upcomingCard(items) {
  return html`<section class="card">
    ${cardHead('upcoming', 'Coming up', html`<a class="card-link" href="#/calendar/month">Calendar ›</a>`)}
    ${items.length
      ? html`<ul class="upcoming">${items.slice(0, UPCOMING_ROWS).map((it) => html`
          <li>
            ${dateTile(it.date)}
            <span class="up-main">
              <a class="up-title" href="${it.href}">${it.title}</a>
              <span class="up-meta"><span class="up-kind up-${it.kind}">${it.label}</span> ${it.when}</span>
            </span>
          </li>`)}</ul>`
      : html`<p class="empty">No events or deadlines in the next 30 days.</p>`}
  </section>`;
}

function unplannedCard(list, busy) {
  if (!list.length) return '';
  const shown = list.slice(0, UNPLANNED_ROWS);
  return html`<section class="card">
    ${cardHead('unplanned', html`Not scheduled yet <span class="count">${list.length}</span>`)}
    <ul class="check-list">${shown.map((t) => html`
      <li>
        <a href="#/tasks/${t.id}">${t.title}</a>
        <span class="row gap-s">${t.due_date ? dueChip(t.due_date, 'open', t.due_time) : ''}${claudeState(t, busy) || timeButton(t)}</span>
      </li>`)}</ul>
    ${list.length > shown.length ? html`<a class="card-more" href="#/tasks">${list.length - shown.length} more on the Tasks page ›</a>` : ''}
  </section>`;
}

function billsCard(list, today) {
  if (!list.length) return '';
  return html`<section class="card">
    ${cardHead('bills', 'Bills due', html`<a class="card-link" href="#/money">Money ›</a>`)}
    <ul class="check-list">${list.map((b) => html`
      <li>
        <span>${b.name} <span class="muted">${money(b.amount_cents)}</span></span>
        <span class="row gap-s">
          <span class="chip ${b.due_date < today ? 'chip-danger' : ''}">Due ${relativeDay(b.due_date)}</span>
          <button class="btn btn-small" data-action="pay-bill" data-id="${b.id}" data-month="${b.due_date.slice(0, 7)}">Mark paid</button>
        </span>
      </li>`)}</ul>
  </section>`;
}

// ---------- page ----------

export async function render(root, { settings, rerender, reloadSettings }) {
  const today = todayISO();
  const month = today.slice(0, 7);
  // miniMonth is set only while you look at another month, so the card moves on
  // with the calendar when the app stays open into a new one.
  const shownMonth = miniMonth ?? month;
  const grid = gridRange(shownMonth, settings.week_start);
  // Early in a month, a bill missed at the end of the last one still counts.
  const earlyDays = Number(today.slice(8)) <= LATE_BILL_DAYS;
  const [calendar, open, active, monthBills, unconfirmed, mini, lastBills, canvas] = await Promise.all([
    api.get('/api/calendar', { start: today, end: addDays(today, AHEAD_DAYS) }),
    api.get('/api/tasks', { status: 'open' }),
    api.get('/api/projects', { status: 'active' }),
    api.get('/api/bills', { month }),
    api.get('/api/sessions/unconfirmed'),
    api.get('/api/calendar', grid),
    earlyDays ? api.get('/api/bills', { month: shiftMonth(month, -1) }) : [],
    api.get('/api/canvas'),
  ]);
  cal = calendar;
  const busy = busyTaskIds();
  const todayItems = itemsOn(cal, today);
  const dueEnd = addDays(today, DUE_DAYS - 1);

  // Open tasks due by the end of the window (overdue ones too), and the ones
  // in the window you already finished, so progress shows.
  const openDue = open.filter((t) => t.due_date && t.due_date <= dueEnd);
  const openById = new Map(open.map((t) => [t.id, t]));
  const doneDue = cal.tasks_due.filter((t) => t.status === 'done' && t.due_date >= today && t.due_date <= dueEnd);
  const dueRows = [...openDue.sort((a, b) => a.due_date.localeCompare(b.due_date) || a.priority - b.priority), ...doneDue];
  const dueIds = new Set(openDue.map((t) => t.id));
  const unplanned = open.filter((t) => !dueIds.has(t.id) && t.priority !== 4 && !isScheduled(t));

  // Unpaid bills due in the next 7 days, plus any from earlier this month or
  // the last days of the one before (if the bill existed by then).
  const bills = new Map();
  const weekEnd = addDays(today, 6);
  const lateFrom = addDays(today, -LATE_BILL_DAYS);
  const missed = lastBills.filter((b) => b.due_date >= lateFrom && b.created_at.slice(0, 10) <= b.due_date);
  for (const b of [...missed, ...monthBills.filter((b) => b.due_date < today), ...cal.bills.filter((b) => b.due_date >= today && b.due_date <= weekEnd)]) {
    if (b.active && !b.paid) bills.set(`${b.id}-${b.due_date}`, b);
  }
  const billList = [...bills.values()].sort((a, b) => a.due_date.localeCompare(b.due_date));

  const upcoming = [
    ...cal.blocks
      .filter((b) => b.kind === 'event' && b.start.slice(0, 10) > today)
      .map((b) => ({ date: b.start.slice(0, 10), sort: b.start, title: b.title, kind: 'event', label: 'Event', when: `${relativeDistance(b.start.slice(0, 10))}, ${fmtTime(b.start)}`, href: `#/calendar/week/${b.start.slice(0, 10)}` })),
    ...cal.projects
      .filter((p) => p.target_date >= today && p.status === 'active')
      .map((p) => ({ date: p.target_date, sort: `${p.target_date}T99`, title: p.title, kind: 'deadline', label: 'Deadline', when: relativeDistance(p.target_date), href: `#/projects/${p.id}` })),
    ...cal.breaks
      .filter((b) => b.start_date > today)
      .map((b) => ({ date: b.start_date, sort: `${b.start_date}T00`, title: b.title, kind: 'break', label: b.end_date > b.start_date ? `Until ${fmtDate(b.end_date, { month: 'short', day: 'numeric' })}` : 'Break', when: relativeDistance(b.start_date), href: `#/calendar/week/${b.start_date}` })),
  ].sort((a, b) => a.sort.localeCompare(b.sort));

  drawn = { at: nowISO(), today, items: todayItems, card: String(schedule(todayItems, today)) };

  root.innerHTML = String(html`
    ${hero({
      settings,
      today,
      sessions: todayItems.filter((b) => b.kind === 'task'),
      events: todayItems.filter((b) => b.kind !== 'task').length,
      off: cal.breaks.find((b) => b.start_date <= today && today <= b.end_date)?.title,
      dueToday: openDue.filter((t) => t.due_date === today).length,
      overdue: openDue.filter((t) => t.due_date < today).length,
      billsSoon: billList.filter((b) => b.due_date >= today).length,
      billsLate: billList.filter((b) => b.due_date < today).length,
    })}
    <div class="ov-grid">
      <div class="ov-col">
        ${pastSessions(unconfirmed, today)}
        ${canvasNews(canvas)}
        ${raw(drawn.card)}
        ${dueSoon(dueRows, dueRows.length, doneDue.length, busy, open.length > 0, canvasSilent(canvas))}
        ${projectsCard(active)}
      </div>
      <div class="ov-col">
        ${monthCard(shownMonth, mini, settings.week_start, today)}
        ${upcomingCard(upcoming)}
        ${unplannedCard(unplanned, busy)}
        ${billsCard(billList, today)}
      </div>
    </div>`);

  tendSea(root.querySelector('.sea'));

  onActions(root, {
    ...agendaHandlers(() => cal, rerender),
    'new-task': () => openTaskDialog({ onSaved: () => rerender() }),
    'new-project': () => openNewProject(),
    banner: () =>
      openBannerPicker(settings.appearance?.banner ?? '', settings.appearance?.theme, async () => {
        await reloadSettings();
        rerender();
      }),
    'mini-month': async (el) => {
      const label = el.getAttribute('aria-label');
      const ticket = (miniTicket += 1);
      const wanted = el.dataset.month;
      const data = await api.get('/api/calendar', gridRange(wanted, settings.week_start));
      if (ticket !== miniTicket) return; // a later click won
      miniMonth = wanted === todayISO().slice(0, 7) ? null : wanted;
      root.querySelector('[data-mini]').outerHTML = String(monthCard(wanted, data, settings.week_start, todayISO()));
      if (label) root.querySelector(`[data-mini] [aria-label="${label}"]`)?.focus();
    },
    'session-status': (el) => {
      const s = unconfirmed.find((x) => String(x.id) === el.dataset.id);
      return markSession({ id: s.id, status: el.dataset.status, title: s.task_title }, rerender);
    },
    'find-time': (el) => openFindTime(el.dataset.id, { onSaved: rerender }),
    late: () => openRunningLate({ onSaved: rerender }),
    'canvas-seen': async () => {
      await api.post('/api/canvas/seen');
      rerender();
    },
    'canvas-remove': async (el) => {
      if (await leaveOutCourse({ id: el.dataset.id, name: el.dataset.name, count: Number(el.dataset.count) })) rerender();
    },
    'toggle-task': async (el) => {
      if (el.checked) {
        const t = openById.get(Number(el.dataset.id)) ?? (await api.get(`/api/tasks/${el.dataset.id}`));
        await openDoneDialog(t);
      } else {
        await api.patch(`/api/tasks/${el.dataset.id}`, { status: 'open' });
        toast('Task reopened');
      }
      rerender();
    },
    'pay-bill': async (el) => {
      await api.post(`/api/bills/${el.dataset.id}/pay`, { month: el.dataset.month });
      toast('Marked paid and added to the ledger');
      rerender();
    },
  });
}

/**
 * Once a minute: moves the "Now" line and gives a session that has begun its
 * Finish now button. One that has just ended belongs under "Did this happen?",
 * so then the whole page is drawn again.
 */
export function tick(rerender) {
  if (!drawn || drawn.today !== todayISO()) return;
  const now = nowISO();
  if (drawn.items.some((b) => b.kind === 'task' && b.status === 'planned' && b.end > drawn.at && b.end <= now)) return rerender();
  const card = String(schedule(drawn.items, drawn.today));
  if (card === drawn.card) return;
  const old = document.querySelector('[data-today]');
  if (!old || old.contains(document.activeElement)) return;
  Object.assign(drawn, { at: now, card });
  old.outerHTML = card;
}

/** Back to the current month next time Overview opens. */
export function leave() {
  miniMonth = null;
  drawn = null;
}
