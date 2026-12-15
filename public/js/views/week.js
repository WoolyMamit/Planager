// The week as a time grid. Work sessions and events can be dragged to move
// them (across days too) or resized from their bottom edge, in 15 minute
// steps. A session you move is pinned, so Claude leaves it where you put it.
// Shaded bands show your availability: the only time Claude plans into.

import { api } from '../api.js';
import { openBlockDialog, openOccurrenceDialog } from '../dialogs.js';
import { addDays, duration, fmtDate, fmtTime, html, parseISODate, raw, toast, toastError, todayISO } from '../ui.js';

const HOUR_PX = 48;
const SNAP = 15;
const PX_PER_MIN = HOUR_PX / 60;
const WEEKDAY_KEYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];

const toMin = (t) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
const pad = (n) => String(n).padStart(2, '0');
const clock = (m) => `${pad(Math.floor(m / 60))}:${pad(m % 60)}`;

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
  const tip = `${title}\n${fmtTime(it.start)} - ${fmtTime(it.end)}${it.kind === 'recurring' ? `\n${it.summary}` : ''}${it.source === 'claude' ? '\nScheduled by Claude' : ''}${it.pinned ? '\nPinned' : ''}${it.notes ? `\n${it.notes}` : ''}`;
  return html`
    <button type="button" class="wk-block ${itemClass(it)} ${it.pinned ? 'is-pinned' : ''} ${height < 30 ? 'is-short' : ''}"
      style="top:${top}px;height:${height}px;left:calc(${it.lane * width}% + 2px);width:calc(${width}% - 4px)"
      data-key="${it.key}" ${draggable ? raw('data-drag="1"') : ''} title="${tip}">
      <span class="wk-time">${clock(it.from)}</span>
      <span class="wk-title">${it.pinned ? html`<span class="pin" aria-label="pinned">▪</span> ` : ''}${title}</span>
      ${it.kind === 'task' && it.notes && height >= 44 ? html`<span class="wk-notes">${it.notes}</span>` : ''}
      ${draggable ? html`<span class="wk-resize" aria-hidden="true"></span>` : ''}
    </button>`;
}

export async function render(root, { params, settings, rerender }) {
  const anchor = params[0] && /^\d{4}-\d{2}-\d{2}$/.test(params[0]) ? params[0] : todayISO();
  const start = weekStartOf(anchor, settings.week_start);
  const end = addDays(start, 6);
  const cal = await api.get('/api/calendar', { start, end });
  const today = todayISO();
  const days = Array.from({ length: 7 }, (_, i) => addDays(start, i));
  const availability = settings.availability ?? {};

  // Build per-day items.
  const items = new Map();
  const all = [
    ...cal.blocks.map((b) => ({ ...b, key: `b${b.id}` })),
    ...cal.recurring.map((o) => ({ ...o, key: o.id })),
  ];
  const byKey = new Map(all.map((it) => [it.key, it]));
  for (const day of days) {
    const list = [];
    for (const it of all) {
      const seg = segment(it, day);
      if (seg) list.push({ ...it, ...seg, day });
    }
    items.set(day, layout(list));
  }

  // Hours to show: availability and items, at least 07:00 to 22:00.
  let first = 7 * 60;
  let last = 22 * 60;
  for (const day of days) {
    for (const [s, e] of availability[WEEKDAY_KEYS[parseISODate(day).getDay()]] ?? []) {
      first = Math.min(first, toMin(s));
      last = Math.max(last, toMin(e));
    }
    for (const it of items.get(day)) {
      first = Math.min(first, it.from);
      last = Math.max(last, it.to);
    }
  }
  const startHour = Math.floor(first / 60);
  const endHour = Math.min(24, Math.ceil(last / 60));
  const gridHeight = (endHour - startHour) * HOUR_PX;

  const allDay = (day) => [
    ...cal.tasks_due.filter((t) => t.due_date === day).map((t) => html`<a class="wk-flag flag-due ${t.status === 'done' ? 'is-done' : ''}" href="#/tasks/${t.id}" title="Task due">Due: ${t.title}</a>`),
    ...cal.bills.filter((b) => b.due_date === day).map((b) => html`<span class="wk-flag flag-bill ${b.paid ? 'is-done' : ''}" title="Bill due">Bill: ${b.name}</span>`),
    ...cal.goals.filter((g) => g.target_date === day).map((g) => html`<a class="wk-flag flag-goal" href="#/goals/${g.id}" title="Goal target date">Goal: ${g.title}</a>`),
  ];
  const planned = (day) => items.get(day).filter((i) => i.kind === 'task' && i.status !== 'skipped').reduce((s, i) => s + (i.to - i.from), 0);

  const now = new Date();
  const nowMin = now.getHours() * 60 + now.getMinutes();
  const label = `${fmtDate(start, { month: 'short', day: 'numeric' })} - ${fmtDate(end, { month: 'short', day: 'numeric', year: 'numeric' })}`;

  root.innerHTML = String(html`
    <header class="page-head">
      <div class="row gap-s">
        <a class="icon-btn" href="#/week/${addDays(start, -7)}" aria-label="Previous week">‹</a>
        <h1>${label}</h1>
        <a class="icon-btn" href="#/week/${addDays(start, 7)}" aria-label="Next week">›</a>
        ${today < start || today > end ? html`<a class="btn btn-small" href="#/week/${today}">This week</a>` : ''}
      </div>
      <div class="legend">
        <span class="key key-you"></span>Your sessions
        <span class="key key-claude"></span>Claude's
        <span class="key key-event"></span>Events
        <span class="key key-recurring"></span>Repeating
        <span class="key key-avail"></span>Available
      </div>
    </header>
    <p class="muted small hint">Drag a session to move it, drag its bottom edge to resize. Click empty time to add something. Moved sessions are pinned so Claude leaves them alone.</p>

    <div class="week card">
      <div class="wk-head">
        <div class="wk-gutter"></div>
        ${days.map((d) => html`
          <div class="wk-dayhead ${d === today ? 'today' : ''} ${d < today ? 'past' : ''}">
            <a class="wk-date" href="#/month/${d.slice(0, 7)}">
              <span class="wk-dow">${fmtDate(d, { weekday: 'short' })}</span>
              <span class="wk-num">${Number(d.slice(8))}</span>
            </a>
            <span class="wk-load" title="Work sessions planned">${planned(d) ? duration(planned(d)) : ''}</span>
            <div class="wk-flags">${allDay(d)}</div>
          </div>`)}
      </div>
      <div class="wk-scroll">
        <div class="wk-body" style="height:${gridHeight}px">
          <div class="wk-gutter">
            ${Array.from({ length: endHour - startHour }, (_, i) => html`<div class="wk-hour" style="top:${i * HOUR_PX}px">${clock((startHour + i) * 60)}</div>`)}
          </div>
          <div class="wk-cols">
            ${days.map((d) => {
              const wd = WEEKDAY_KEYS[parseISODate(d).getDay()];
              const bands = (availability[wd] ?? []).map(([s, e]) => html`<div class="wk-avail" style="top:${(toMin(s) - startHour * 60) * PX_PER_MIN}px;height:${(toMin(e) - toMin(s)) * PX_PER_MIN}px"></div>`);
              const pastTo = d < today ? endHour * 60 : d === today ? nowMin : null;
              return html`
                <div class="wk-col ${d === today ? 'today' : ''}" data-day="${d}">
                  ${Array.from({ length: endHour - startHour }, (_, i) => html`<div class="wk-line" style="top:${i * HOUR_PX}px"></div>`)}
                  ${bands}
                  ${pastTo != null && pastTo > startHour * 60 ? html`<div class="wk-past" style="height:${Math.min(gridHeight, (pastTo - startHour * 60) * PX_PER_MIN)}px"></div>` : ''}
                  ${d === today && nowMin >= startHour * 60 && nowMin <= endHour * 60 ? html`<div class="wk-now" style="top:${(nowMin - startHour * 60) * PX_PER_MIN}px"></div>` : ''}
                  ${items.get(d).map((it) => blockHtml(it, startHour))}
                </div>`;
            })}
          </div>
        </div>
      </div>
    </div>`);

  // Start scrolled near the first available hour, or now on today.
  const scroller = root.querySelector('.wk-scroll');
  const focusMin = today >= start && today <= end ? Math.max(startHour * 60, nowMin - 90) : first;
  requestAnimationFrame(() => (scroller.scrollTop = Math.max(0, (focusMin - startHour * 60) * PX_PER_MIN - 8)));

  const open = async (it) => {
    if (it.kind === 'recurring') return openOccurrenceDialog(it, { onSaved: rerender });
    return openBlockDialog({ block: cal.blocks.find((b) => b.id === it.id), onSaved: rerender });
  };

  bindDrag(root, { byKey, startHour, endHour, days, open, rerender });

  root.querySelector('.wk-cols').addEventListener('click', (e) => {
    const col = e.target.closest('.wk-col');
    if (!col || e.target.closest('.wk-block')) return;
    const rect = col.getBoundingClientRect();
    const min = Math.round(((e.clientY - rect.top) / PX_PER_MIN + startHour * 60) / 30) * 30;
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
    drag.el.querySelector('.wk-time').textContent = `${clock(from)}-${clock(to)}`;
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
    if (!n || (n.from === d.from && n.to === d.to && n.dayIndex === d.dayIndex)) return rerender();
    const day = days[n.dayIndex];
    try {
      await api.patch(`/api/blocks/${d.it.id}`, { start: `${day}T${clock(n.from)}`, end: n.to === 1440 ? `${addDays(day, 1)}T00:00` : `${day}T${clock(n.to)}` });
      toast(d.it.kind === 'task' ? `${d.mode === 'move' ? 'Moved' : 'Resized'} and pinned. Claude will leave it there.` : 'Saved');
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
