// The week as a time grid, in two modes.
// Week: sessions and events can be dragged to move them (across days too) or
// resized from their bottom edge, in 15 minute steps. A session you move is
// pinned, so Claude leaves it where you put it.
// Routine: your usual week. Repeating events (the fixed schedule) and the task
// hours sessions may go in. Click a day to change its task hours. Below it,
// the semester and its breaks.

import { api } from '../api.js';
import { openBlockDialog, openHoursDialog, openOccurrenceDialog, openRecurringDialog } from '../dialogs.js';
import { dateSpan, openBreakDialog, openSemesterDialog } from '../semester.js';
import { addDays, duration, fmtDate, fmtTime, html, parseISODate, plural, raw, ruleText, toast, toastError, todayISO } from '../ui.js';
import { modeSwitch } from './calendar.js';

const HOUR_PX = 48;
const SNAP = 15;
const PX_PER_MIN = HOUR_PX / 60;
const WEEKDAY_KEYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
const DAY_NAMES = { sun: 'Sunday', mon: 'Monday', tue: 'Tuesday', wed: 'Wednesday', thu: 'Thursday', fri: 'Friday', sat: 'Saturday' };

const toMin = (t) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
const pad = (n) => String(n).padStart(2, '0');
const clock = (m) => `${pad(Math.floor(m / 60))}:${pad(m % 60)}`;
// Times on screen follow your computer's 12 or 24 hour clock. clock() is for the server.
const TWELVE = /[ap]\.?\s?m/i.test(fmtTime('2000-01-01T13:00'));
const shown = (m) => fmtTime(`2000-01-01T${clock(m % 1440)}`);
const hourLabel = (h) => (TWELVE ? `${((h + 11) % 12) + 1} ${h < 12 ? 'AM' : 'PM'}` : clock(h * 60));
let scrolled = null; // { start, min }: the week on screen and the time at its top
const minutesOf = (ranges = []) => ranges.reduce((sum, [s, e]) => sum + toMin(e) - toMin(s), 0);

function weekStartOf(date, weekStart) {
  const d = parseISODate(date);
  const offset = (d.getDay() - (weekStart === 'mon' ? 1 : 0) + 7) % 7;
  return addDays(date, -offset);
}

/** The part of an item that falls on `day`, in minutes from midnight. */
function segment(item, day) {
  const startDay = item.start.slice(0, 10);
  const endDay = item.end.slice(0, 10);
  if (startDay > day || endDay < day || (endDay === day && item.end.slice(11) === '00:00' && startDay !== day)) return null;
  const from = startDay === day ? toMin(item.start.slice(11)) : 0;
  const to = endDay === day ? toMin(item.end.slice(11)) : 1440;
  if (to <= from) return null;
  return { from, to, clipped: startDay !== endDay };
}

/** Side-by-side lanes for overlapping items in one day column. */
function layout(items) {
  const sorted = [...items].sort((a, b) => a.from - b.from || b.to - a.to);
  let cluster = [];
  let clusterEnd = -1;
  const lanesEnd = [];
  const flush = () => {
    const n = Math.max(...cluster.map((i) => i.lane)) + 1;
    for (const i of cluster) i.lanes = n;
    cluster = [];
    lanesEnd.length = 0;
  };
  for (const it of sorted) {
    if (cluster.length && it.from >= clusterEnd) flush();
    let lane = lanesEnd.findIndex((end) => end <= it.from);
    if (lane === -1) lane = lanesEnd.length;
    lanesEnd[lane] = it.to;
    it.lane = lane;
    cluster.push(it);
    clusterEnd = Math.max(clusterEnd, it.to);
  }
  if (cluster.length) flush();
  return sorted;
}

function itemClass(it) {
  if (it.kind === 'recurring') return 'wk-recurring';
  if (it.kind === 'event') return 'wk-event';
  return `wk-session ${it.source === 'claude' ? 'by-claude' : 'by-you'} status-${it.status}`;
}

function blockHtml(it, startHour) {
  const top = (it.from - startHour * 60) * PX_PER_MIN;
  const height = Math.max(14, (it.to - it.from) * PX_PER_MIN - 2);
  const width = 100 / it.lanes;
  const draggable = it.kind !== 'recurring' && !it.clipped;
  const title = it.kind === 'task' ? it.task_title || it.title : it.title;
  const tip = `${title}\n${fmtTime(it.start)} - ${fmtTime(it.end)}${it.kind === 'recurring' ? `\n${ruleText(it.summary)}` : ''}${it.source === 'claude' ? '\nBooked by Claude' : ''}${it.pinned ? '\nPinned' : ''}${it.notes ? `\n${it.notes}` : ''}`;
  return html`
    <button type="button" class="wk-block ${itemClass(it)} ${it.pinned ? 'is-pinned' : ''} ${height < 30 ? 'is-short' : ''}"
      style="top:${top}px;height:${height}px;left:calc(${it.lane * width}% + 2px);width:calc(${width}% - 4px)"
      data-key="${it.key}" ${draggable ? raw('data-drag="1"') : ''} title="${tip}">
      <span class="wk-time">${shown(it.from)}</span>
      <span class="wk-title">${it.pinned ? html`<span class="pin" aria-label="pinned">▪</span> ` : ''}${title}</span>
      ${it.kind === 'task' && it.notes && height >= 44 ? html`<span class="wk-notes">${it.notes}</span>` : ''}
      ${draggable ? html`<span class="wk-resize" aria-hidden="true"></span>` : ''}
    </button>`;
}

/** Hours to show: everything in the columns, and at least 07:00 to 22:00. */
function hourRange(cols) {
  let first = 7 * 60;
  let last = 22 * 60;
  for (const c of cols) {
    for (const [s, e] of c.bands) {
      first = Math.min(first, toMin(s));
      last = Math.max(last, toMin(e));
    }
    for (const it of c.items) {
      first = Math.min(first, it.from);
      last = Math.max(last, it.to);
    }
  }
  return { first, startHour: Math.floor(first / 60), endHour: Math.min(24, Math.ceil(last / 60)) };
}

function grid(cols, { startHour, endHour, nowMin, routine }) {
  const gridHeight = (endHour - startHour) * HOUR_PX;
  const y = (m) => (m - startHour * 60) * PX_PER_MIN;
  return html`
    <div class="week card ${routine ? 'is-routine' : ''}">
      <div class="wk-head">
        <div class="wk-gutter"></div>
        ${cols.map((c) => c.head)}
      </div>
      <div class="wk-scroll">
        <div class="wk-body" style="height:${gridHeight}px">
          <div class="wk-gutter">
            ${Array.from({ length: endHour - startHour }, (_, i) => html`<div class="wk-hour" style="top:${i * HOUR_PX}px">${hourLabel(startHour + i)}</div>`)}
          </div>
          <div class="wk-cols">
            ${cols.map((c) => html`
              <div class="wk-col ${c.today ? 'today' : ''}" data-day="${c.key}" ${routine ? raw(`title="Change task hours on ${DAY_NAMES[c.key]}"`) : ''}>
                ${Array.from({ length: endHour - startHour }, (_, i) => html`<div class="wk-line" style="top:${i * HOUR_PX}px"></div>`)}
                ${c.bands.map(([s, e]) => html`<div class="wk-avail" style="top:${y(toMin(s))}px;height:${(toMin(e) - toMin(s)) * PX_PER_MIN}px">${routine ? html`<span class="wk-avail-label">${shown(toMin(s))} - ${shown(toMin(e))}</span>` : ''}</div>`)}
                ${c.pastTo != null && c.pastTo > startHour * 60 ? html`<div class="wk-past" style="height:${Math.min(gridHeight, y(c.pastTo))}px"></div>` : ''}
                ${c.today && nowMin >= startHour * 60 && nowMin <= endHour * 60 ? html`<div class="wk-now" style="top:${y(nowMin)}px"></div>` : ''}
                ${c.items.map((it) => blockHtml(it, startHour))}
              </div>`)}
          </div>
        </div>
      </div>
    </div>`;
}

export async function render(root, ctx) {
  if (ctx.mode === 'routine') return renderRoutine(root, ctx);
  const { params, settings, rerender } = ctx;
  const anchor = params[0] && /^\d{4}-\d{2}-\d{2}$/.test(params[0]) ? params[0] : todayISO();
  const start = weekStartOf(anchor, settings.week_start);
  const end = addDays(start, 6);
  const cal = await api.get('/api/calendar', { start, end });
  const today = todayISO();
  const days = Array.from({ length: 7 }, (_, i) => addDays(start, i));
  const availability = settings.availability ?? {};
  const now = new Date();
  const nowMin = now.getHours() * 60 + now.getMinutes();

  const all = [
    ...cal.blocks.map((b) => ({ ...b, key: `b${b.id}` })),
    ...cal.recurring.map((o) => ({ ...o, key: o.id })),
  ];
  const byKey = new Map(all.map((it) => [it.key, it]));
  const cols = days.map((day) => {
    const items = layout(all.flatMap((it) => {
      const seg = segment(it, day);
      return seg ? [{ ...it, ...seg, day }] : [];
    }));
    const booked = items.filter((i) => i.kind === 'task' && i.status !== 'skipped').reduce((s, i) => s + (i.to - i.from), 0);
    const flags = [
      ...cal.breaks.filter((b) => b.start_date <= day && day <= b.end_date).map((b) => html`<span class="wk-flag flag-break" title="Classes stop during breaks">${b.title}</span>`),
      ...cal.tasks_due.filter((t) => t.due_date === day).map((t) => html`<a class="wk-flag flag-due ${t.status === 'done' ? 'is-done' : ''}" href="#/tasks/${t.id}" title="Task due">Due${t.due_time ? ` ${fmtTime(`${day}T${t.due_time}`)}` : ''}: ${t.title}</a>`),
      ...cal.bills.filter((b) => b.due_date === day).map((b) => html`<span class="wk-flag flag-bill ${b.paid ? 'is-done' : ''}" title="Bill due">Bill: ${b.name}</span>`),
      ...cal.projects.filter((g) => g.target_date === day).map((g) => html`<a class="wk-flag flag-project" href="#/projects/${g.id}" title="Project deadline">Deadline: ${g.title}</a>`),
    ];
    return {
      key: day,
      today: day === today,
      items,
      bands: availability[WEEKDAY_KEYS[parseISODate(day).getDay()]] ?? [],
      pastTo: day < today ? 1440 : day === today ? nowMin : null,
      head: html`
        <div class="wk-dayhead ${day === today ? 'today' : ''} ${day < today ? 'past' : ''}">
          <div class="wk-date">
            <span class="wk-dow">${fmtDate(day, { weekday: 'short' })}</span>
            <span class="wk-num">${Number(day.slice(8))}</span>
          </div>
          <span class="wk-load" title="Work sessions booked">${booked ? `${duration(booked)} booked` : ''}</span>
          <div class="wk-flags">${flags}</div>
        </div>`,
    };
  });
  const range = hourRange(cols);
  const label = `${fmtDate(start, { month: 'short', day: 'numeric' })} - ${fmtDate(end, { month: 'short', day: 'numeric', year: 'numeric' })}`;
  const inWeek = today >= start && today <= end;

  root.innerHTML = String(html`
    <header class="page-head">
      <div class="row gap-s">
        <a class="icon-btn" href="#/calendar/week/${addDays(start, -7)}" aria-label="Previous week">‹</a>
        <h1>${label}</h1>
        <a class="icon-btn" href="#/calendar/week/${addDays(start, 7)}" aria-label="Next week">›</a>
        ${inWeek ? '' : html`<a class="btn btn-small" href="#/calendar/week/${today}">This week</a>`}
      </div>
      <div class="row gap-s wrap">
        ${modeSwitch('week', inWeek ? today : start)}
        <button class="btn btn-primary" data-add>+ Add</button>
      </div>
    </header>
    ${grid(cols, { ...range, nowMin })}
    <div class="cal-foot">
      <div class="legend">
        <span class="key key-you"></span>Work sessions
        <span class="legend-mark"></span>Booked by Claude
        <span class="key key-event"></span>Events
        <span class="key key-recurring"></span>Fixed schedule
        <span class="key key-avail"></span>Task hours
      </div>
      <span class="muted small">Drag to move, drag the bottom edge to resize, click empty time to add.</span>
    </div>`);

  // Start scrolled near the first task hour, or near now on this week.
  const scroller = root.querySelector('.wk-scroll');
  const focusMin = inWeek ? Math.max(range.startHour * 60, nowMin - 90) : range.first;
  // A redraw of the week on screen (after a drag, say) stays where you were.
  const at = scrolled?.start === start ? scrolled.min : focusMin - 8 / PX_PER_MIN;
  const top = () => Math.max(0, (at - range.startHour * 60) * PX_PER_MIN);
  requestAnimationFrame(() => {
    scroller.scrollTop = top();
    scroller.addEventListener('scroll', () => (scrolled = { start, min: range.startHour * 60 + scroller.scrollTop / PX_PER_MIN }), { passive: true });
  });

  const open = async (it) => {
    if (it.kind === 'recurring') return openOccurrenceDialog(it, { onSaved: rerender });
    return openBlockDialog({ block: cal.blocks.find((b) => b.id === it.id), onSaved: rerender });
  };

  root.querySelector('[data-add]').addEventListener('click', () => openBlockDialog({ date: inWeek ? today : start, onSaved: rerender }));
  bindDrag(root, { byKey, startHour: range.startHour, endHour: range.endHour, days, open, rerender });

  root.querySelector('.wk-cols').addEventListener('click', (e) => {
    const col = e.target.closest('.wk-col');
    if (!col || e.target.closest('.wk-block')) return;
    const rect = col.getBoundingClientRect();
    // The half hour that was clicked, not the nearest line.
    const min = Math.floor(((e.clientY - rect.top) / PX_PER_MIN + range.startHour * 60) / 30) * 30;
    const s = Math.max(0, Math.min(1380, min));
    openBlockDialog({ date: col.dataset.day, start: clock(s), end: clock(Math.min(1439, s + 60)), onSaved: rerender });
  });
  root.querySelector('.wk-cols').addEventListener('keydown', (e) => {
    if ((e.key === 'Enter' || e.key === ' ') && e.target.matches('.wk-block')) {
      e.preventDefault();
      open(byKey.get(e.target.dataset.key));
    }
  });
}

/** Repeating events that fall on this weekday every week. The rest are only listed. */
function onWeekday(rule, key) {
  if (rule.freq === 'daily') return rule.interval === 1;
  return rule.freq === 'weekly' && rule.weekdays.includes(key);
}

async function renderRoutine(root, { settings, rerender, reloadSettings }) {
  const today = todayISO();
  const [allRules, semesters, allBreaks, canvas] = await Promise.all([api.get('/api/recurring'), api.get('/api/semesters'), api.get('/api/breaks'), api.get('/api/canvas')]);
  const rules = allRules.filter((r) => !r.end_date || r.end_date >= today);
  // A semester stays in reach until its last final exam is over.
  const running = semesters.filter((s) => (s.last_exam ?? s.end_date) >= today || s.end_date >= today).reverse();
  const breaks = allBreaks.filter((b) => b.end_date >= today);
  const availability = settings.availability ?? {};
  const order = settings.week_start === 'mon' ? [...WEEKDAY_KEYS.slice(1), 'sun'] : WEEKDAY_KEYS;
  const byKey = new Map();
  const cols = order.map((key) => {
    const before = WEEKDAY_KEYS[(WEEKDAY_KEYS.indexOf(key) + 6) % 7];
    const items = layout(
      rules.flatMap((r) => {
        const from = toMin(r.start_time);
        const to = toMin(r.end_time);
        const overnight = to < from;
        const part = (name, a, b) => ({
          ...r, kind: 'recurring', key: `r${r.id}-${key}-${name}`, rule: r, clipped: overnight,
          start: `2000-01-01T${r.start_time}`, end: `2000-01-0${overnight ? 2 : 1}T${r.end_time}`, from: a, to: b,
        });
        const parts = [];
        if (onWeekday(r, key)) parts.push(part('day', from, overnight ? 1440 : to));
        if (overnight && to > 0 && onWeekday(r, before)) parts.push(part('morning', 0, to));
        for (const it of parts) byKey.set(it.key, it);
        return parts;
      }),
    );
    const mins = minutesOf(availability[key]);
    return {
      key,
      items,
      bands: availability[key] ?? [],
      head: html`
        <div class="wk-dayhead">
          <div class="wk-date"><span class="wk-num wk-num-name">${DAY_NAMES[key].slice(0, 3)}</span></div>
          <span class="wk-load">${mins ? `${duration(mins)} task hours` : 'No task hours'}</span>
        </div>`,
    };
  });
  const weekly = order.reduce((sum, k) => sum + minutesOf(availability[k]), 0);

  root.innerHTML = String(html`
    <header class="page-head">
      <h1>Routine</h1>
      <div class="row gap-s wrap">
        ${modeSwitch('routine', today)}
        ${running.length ? '' : html`<button class="btn" data-new-semester>+ Semester</button>`}
        <button class="btn btn-primary" data-add>+ Repeating event</button>
      </div>
    </header>
    ${grid(cols, { ...hourRange(cols), routine: true })}
    <div class="cal-foot">
      <div class="legend">
        <span class="key key-recurring"></span>Fixed schedule
        <span class="key key-avail"></span>Task hours: time set aside for tasks
      </div>
      <span class="muted small">${duration(weekly) || '0h'} of task hours a week. Click a day to change its hours.</span>
    </div>

    <div class="routine-cards">
    <section class="card">
      <header class="card-head"><h2>Fixed schedule</h2></header>
      ${rules.length
        ? html`<ul class="repeat-list">${rules.map((r) => html`
            <li><button class="repeat-main" data-rule="${r.id}">
              <span class="repeat-title">${r.title}</span>
              <span class="muted small">${ruleText(r.summary)}${r.end_date ? `, until ${fmtDate(r.end_date, { month: 'short', day: 'numeric', year: 'numeric' })}` : ''}</span>
            </button></li>`)}</ul>`
        : html`<p class="empty">Nothing repeats yet. Add work, classes or anything else that happens every week.</p>`}
    </section>
    <div>
      <section class="card">
        <header class="card-head"><h2>Semester</h2>
          <button class="btn btn-small" data-new-semester>+ Semester</button></header>
        ${running.length
          ? html`<ul class="repeat-list">${running.map((s) => html`
              <li><button class="repeat-main" data-semester="${s.id}">
                <span class="repeat-title">${s.title}</span>
                <span class="muted small">${dateSpan(s.start_date, s.end_date)}, ${plural(s.course_count, 'course')}</span>
              </button></li>`)}</ul>`
          : html`<p class="empty">Your classes, breaks and final exams, all in one form.</p>`}
        ${canvas.connected ? '' : html`<a class="btn btn-small" href="#/settings/canvas">Get due dates from Canvas</a>`}
      </section>
      <section class="card">
        <header class="card-head"><h2>Breaks</h2>
          <button class="btn btn-small" data-new-break>+ Break</button></header>
        ${breaks.length
          ? html`<ul class="repeat-list">${breaks.map((b) => html`
              <li><button class="repeat-main" data-break="${b.id}">
                <span class="repeat-title">${b.title}</span>
                <span class="muted small">${dateSpan(b.start_date, b.end_date)}</span>
              </button></li>`)}</ul>`
          : html`<p class="empty">Days when classes stop, like spring break or a holiday.</p>`}
      </section>
    </div>
    </div>`);

  const editRule = (rule) => openRecurringDialog({ rule, onSaved: rerender });
  root.querySelector('[data-add]').addEventListener('click', () => openRecurringDialog({ date: today, onSaved: rerender }));
  root.querySelectorAll('[data-rule]').forEach((el) => el.addEventListener('click', () => editRule(rules.find((r) => String(r.id) === el.dataset.rule))));
  const semester = (id) => openSemesterDialog({ id, weekStart: settings.week_start, onSaved: rerender }).catch(toastError);
  root.querySelectorAll('[data-new-semester]').forEach((el) => el.addEventListener('click', () => semester(null)));
  root.querySelectorAll('[data-semester]').forEach((el) => el.addEventListener('click', () => semester(el.dataset.semester)));
  root.querySelector('[data-new-break]').addEventListener('click', () => openBreakDialog({ onSaved: rerender }).catch(toastError));
  root.querySelectorAll('[data-break]').forEach((el) => el.addEventListener('click', () => openBreakDialog({ brk: breaks.find((b) => String(b.id) === el.dataset.break), onSaved: rerender }).catch(toastError)));
  root.querySelector('.wk-cols').addEventListener('click', (e) => {
    const block = e.target.closest('.wk-block');
    if (block) return editRule(byKey.get(block.dataset.key).rule);
    const col = e.target.closest('.wk-col');
    if (!col) return;
    openHoursDialog({
      day: col.dataset.day,
      availability,
      order,
      onSaved: async () => {
        await reloadSettings();
        rerender();
      },
    });
  });
}

/** Pointer-driven move and resize. Plain clicks open the item. */
function bindDrag(root, { byKey, startHour, endHour, days, open, rerender }) {
  const cols = root.querySelector('.wk-cols');
  let drag = null;

  cols.addEventListener('pointerdown', (e) => {
    const el = e.target.closest('.wk-block');
    if (!el || e.button !== 0) return;
    const it = byKey.get(el.dataset.key);
    const seg = segment(it, el.closest('.wk-col').dataset.day);
    drag = {
      el,
      it,
      mode: e.target.closest('.wk-resize') ? 'resize' : 'move',
      x: e.clientX,
      y: e.clientY,
      from: seg.from,
      to: seg.to,
      dayIndex: days.indexOf(el.closest('.wk-col').dataset.day),
      moved: false,
      canDrag: el.dataset.drag === '1',
    };
    if (drag.canDrag) el.setPointerCapture(e.pointerId);
  });

  cols.addEventListener('pointermove', (e) => {
    if (!drag || !drag.canDrag) return;
    const dx = e.clientX - drag.x;
    const dy = e.clientY - drag.y;
    if (!drag.moved && Math.hypot(dx, dy) < 5) return;
    if (!drag.moved) {
      drag.moved = true;
      drag.el.classList.add('dragging');
      // Full width while dragging, so the target is clear.
      drag.el.style.left = '2px';
      drag.el.style.width = 'calc(100% - 4px)';
    }
    const delta = Math.round(dy / PX_PER_MIN / SNAP) * SNAP;
    const len = drag.to - drag.from;
    let from = drag.from;
    let to = drag.to;
    let dayIndex = drag.dayIndex;
    if (drag.mode === 'move') {
      from = Math.max(startHour * 60, Math.min(endHour * 60 - len, drag.from + delta));
      to = from + len;
      const rect = cols.getBoundingClientRect();
      dayIndex = Math.max(0, Math.min(days.length - 1, Math.floor(((e.clientX - rect.left) / rect.width) * days.length)));
      const col = cols.children[dayIndex];
      if (drag.el.parentElement !== col) col.append(drag.el);
    } else {
      to = Math.max(drag.from + SNAP, Math.min(endHour * 60, drag.to + delta));
    }
    drag.next = { from, to, dayIndex };
    drag.el.style.top = `${(from - startHour * 60) * PX_PER_MIN}px`;
    drag.el.style.height = `${(to - from) * PX_PER_MIN - 2}px`;
    drag.el.querySelector('.wk-time').textContent = `${shown(from)} - ${shown(to)}`;
  });

  const finish = async (e) => {
    if (!drag) return;
    const d = drag;
    drag = null;
    if (!d.moved) {
      if (e.type === 'pointerup') open(d.it);
      return;
    }
    const n = d.next;
    // The system took the pointer away mid-drag: put the block back.
    if (e.type === 'pointercancel') return rerender();
    if (!n || (n.from === d.from && n.to === d.to && n.dayIndex === d.dayIndex)) return rerender();
    const day = days[n.dayIndex];
    try {
      await api.patch(`/api/blocks/${d.it.id}`, { start: `${day}T${clock(n.from)}`, end: n.to === 1440 ? `${addDays(day, 1)}T00:00` : `${day}T${clock(n.to)}` });
      toast(d.it.kind === 'task' ? `${d.mode === 'move' ? 'Moved' : 'Resized'} and pinned` : 'Saved');
    } catch (err) {
      toastError(err);
    }
    rerender();
  };
  cols.addEventListener('pointerup', finish);
  cols.addEventListener('pointercancel', finish);
  // A drag ends with a click event too. The pointerup handler already acted on it.
  cols.addEventListener('click', (e) => {
    if (e.target.closest('.wk-block')) e.stopPropagation();
  }, true);
}

/** Next time the calendar opens on the current time again. */
export function leave() {
  scrolled = null;
}
