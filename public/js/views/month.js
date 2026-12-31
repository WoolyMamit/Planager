// The month grid, with the selected day's details beside it.

import { agendaHandlers, agendaItem, blockClass, blockTitle, itemsOn } from '../agenda.js';
import { api } from '../api.js';
import { openBlockDialog, openDoneDialog } from '../dialogs.js';
import { addDays, fmtDate, fmtRange, fmtTime, html, isoDate, money, monthLabel, onActions, parseISODate, raw, shiftMonth, toast, todayISO } from '../ui.js';
import { modeSwitch } from './calendar.js';

let selectedDay = null;
let selectedToday = null; // the date it was when "today" was the selected day
let cal = null;

function gridRange(month, weekStart) {
  const first = parseISODate(`${month}-01`);
  const offset = (first.getDay() - (weekStart === 'mon' ? 1 : 0) + 7) % 7;
  const start = addDays(`${month}-01`, -offset);
  const last = new Date(first.getFullYear(), first.getMonth() + 1, 0);
  const tailOffset = (6 - ((last.getDay() - (weekStart === 'mon' ? 1 : 0) + 7) % 7)) % 7;
  return { start, end: addDays(isoDate(last), tailOffset) };
}

function flagsOn(date) {
  return {
    breaks: cal.breaks.filter((b) => b.start_date <= date && date <= b.end_date),
    due: cal.tasks_due.filter((t) => t.due_date === date),
    bills: cal.bills.filter((b) => b.due_date === date),
    projects: cal.projects.filter((g) => g.target_date === date),
  };
}

function cellItems(date) {
  const f = flagsOn(date);
  // Repeating events are left out of the grid: they would fill every cell. The day panel and week view show them.
  const blocks = itemsOn(cal, date).filter((b) => b.kind !== 'recurring');
  return [
    ...f.breaks.map((b) => html`<li class="item item-break" title="Classes stop during breaks">${b.title}</li>`),
    ...f.due.map((t) => html`<li class="item item-due ${t.status === 'done' ? 'is-done' : ''}" title="Task due">Due${t.due_time ? ` ${fmtTime(`${date}T${t.due_time}`)}` : ''}: ${t.title}</li>`),
    ...f.bills.map((b) => html`<li class="item item-bill ${b.paid ? 'is-done' : ''}" title="Bill due">Bill: ${b.name}</li>`),
    ...f.projects.map((g) => html`<li class="item item-project" title="Project deadline">Deadline: ${g.title}</li>`),
    ...blocks.map((b) => html`<li class="item ${blockClass(b)}" title="${blockTitle(b)} ${fmtRange(b)}${b.source === 'claude' ? ' (booked by Claude)' : ''}">
      <span class="item-time">${fmtTime(b.start)}</span> ${blockTitle(b)}</li>`),
  ];
}

function dayPanel(date, showSpending) {
  const f = flagsOn(date);
  const items = itemsOn(cal, date);
  const spent = showSpending ? cal.spending[date] : null;
  return html`
    <aside class="day-panel card">
      <header class="day-panel-head">
        <h2>${fmtDate(date, { weekday: 'long', month: 'long', day: 'numeric' })}</h2>
      </header>
      ${f.breaks.map((b) => html`<p class="day-off"><span class="chip chip-break">${b.title}</span></p>`)}

      ${items.length ? html`<ul class="agenda">${items.map(agendaItem)}</ul>` : html`<p class="empty">Nothing booked.</p>`}

      ${f.due.length
        ? html`<h3>Due</h3><ul class="check-list">${f.due.map((t) => html`
            <li><label><input type="checkbox" data-action="toggle-task" data-id="${t.id}" ${t.status === 'done' ? raw('checked') : ''} aria-label="Mark ${t.title} done" />
              <a class="${t.status === 'done' ? 'is-done' : ''}" href="#/tasks/${t.id}">${t.title}</a>${t.due_time ? html` <span class="muted small">${fmtTime(`${date}T${t.due_time}`)}</span>` : ''}</label></li>`)}</ul>`
        : ''}

      ${f.bills.length
        ? html`<h3>Bills</h3><ul class="check-list">${f.bills.map((b) => html`
            <li><span class="${b.paid ? 'is-done' : ''}">${b.name} <span class="muted">${money(b.amount_cents)}</span></span>
              ${b.paid ? html`<span class="tag tag-ok">Paid</span>` : html`<button class="btn btn-small" data-action="pay-bill" data-id="${b.id}" data-month="${date.slice(0, 7)}">Mark paid</button>`}</li>`)}</ul>`
        : ''}

      ${f.projects.length ? html`<h3>Project deadlines</h3><ul class="check-list">${f.projects.map((g) => html`<li><a href="#/projects/${g.id}">${g.title}</a></li>`)}</ul>` : ''}

      ${spent && (spent.expense_cents || spent.income_cents)
        ? html`<h3>Money</h3><p>${spent.expense_cents ? html`Spent <strong>${money(spent.expense_cents)}</strong>` : ''}${spent.expense_cents && spent.income_cents ? ' · ' : ''}${spent.income_cents ? html`Received <strong>${money(spent.income_cents)}</strong>` : ''}</p>`
        : ''}
    </aside>`;
}

export async function render(root, { params, settings, rerender, reloadSettings }) {
  const today = todayISO();
  // Left open overnight, the calendar moves on to the new day with you.
  if (selectedToday && selectedToday !== today && selectedDay === selectedToday) selectedDay = null;
  const month = params[0] && /^\d{4}-\d{2}$/.test(params[0]) ? params[0] : (selectedDay ?? today).slice(0, 7);
  const { start, end } = gridRange(month, settings.week_start);
  cal = await api.get('/api/calendar', { start, end });
  if (!selectedDay || selectedDay.slice(0, 7) !== month) selectedDay = today.slice(0, 7) === month ? today : `${month}-01`;
  selectedToday = selectedDay === today ? today : null;
  const showSpending = !!settings.calendar?.show_spending;

  const weekdays = [];
  for (let i = 0; i < 7; i++) weekdays.push(fmtDate(addDays(start, i), { weekday: 'short' }));

  const cells = [];
  for (let d = start; d <= end; d = addDays(d, 1)) {
    const items = cellItems(d);
    const spent = showSpending ? cal.spending[d]?.expense_cents : 0;
    cells.push(html`
      <div class="cell ${d.slice(0, 7) !== month ? 'outside' : ''} ${d === today ? 'today' : ''} ${d === selectedDay ? 'selected' : ''} ${d < today ? 'past' : ''}"
           data-action="select-day" data-date="${d}" tabindex="0" role="button" aria-label="${fmtDate(d, { weekday: 'long', month: 'long', day: 'numeric' })}">
        <div class="cell-head"><span class="cell-num">${Number(d.slice(8))}</span>${spent ? html`<span class="cell-spend">-${money(spent)}</span>` : ''}</div>
        <ul class="cell-items">${items.slice(0, 4)}${items.length > 4 ? html`<li class="more">+${items.length - 4} more</li>` : ''}</ul>
      </div>`);
  }

  root.innerHTML = String(html`
    <header class="page-head">
      <div class="row gap-s">
        <a class="icon-btn" href="#/calendar/month/${shiftMonth(month, -1)}" aria-label="Previous month">‹</a>
        <h1>${monthLabel(month)}</h1>
        <a class="icon-btn" href="#/calendar/month/${shiftMonth(month, 1)}" aria-label="Next month">›</a>
        ${month !== today.slice(0, 7) ? html`<a class="btn btn-small" href="#/calendar/month/${today.slice(0, 7)}">Today</a>` : ''}
      </div>
      <div class="row gap-s wrap">
        ${modeSwitch('month', selectedDay)}
        <button class="btn btn-primary" data-action="add-block" title="Add an event or work session on ${fmtDate(selectedDay)}">+ Add</button>
      </div>
    </header>
    <div class="month-layout">
      <div>
        <div class="calendar card">
          <div class="weekdays">${weekdays.map((w) => html`<div>${w}</div>`)}</div>
          <div class="grid">${cells}</div>
        </div>
        <div class="cal-foot">
          <div class="legend">
            <span class="key key-you"></span>Work sessions
            <span class="legend-mark"></span>Booked by Claude
            <span class="key key-event"></span>Events
            <span class="key key-due"></span>Due
            <span class="key key-bill"></span>Bills
          </div>
          <label class="check small"><input type="checkbox" name="show-spending" ${showSpending ? raw('checked') : ''} /> Show spending</label>
        </div>
      </div>
      ${dayPanel(selectedDay, showSpending)}
    </div>`);

  root.addEventListener('keydown', (e) => {
    if ((e.key === 'Enter' || e.key === ' ') && e.target.matches?.('.cell')) {
      e.preventDefault();
      e.target.click();
    }
  });
  root.querySelector('[name=show-spending]').addEventListener('change', async (e) => {
    try {
      await api.patch('/api/settings', { calendar: { show_spending: e.target.checked } });
      await reloadSettings();
      rerender();
    } catch (err) {
      toast(err.message, { tone: 'danger' });
    }
  });

  onActions(root, {
    ...agendaHandlers(() => cal, rerender),
    'select-day': (el) => {
      selectedDay = el.dataset.date;
      // A day from the month before or after: go to that month, with it selected.
      if (selectedDay.slice(0, 7) !== month) location.hash = `#/calendar/month/${selectedDay.slice(0, 7)}`;
      else rerender();
    },
    'add-block': () => openBlockDialog({ date: selectedDay, onSaved: rerender }),
    'toggle-task': async (el) => {
      if (el.checked) {
        const task = await api.get(`/api/tasks/${el.dataset.id}`);
        await openDoneDialog(task, { onSaved: () => rerender() });
        return;
      }
      await api.patch(`/api/tasks/${el.dataset.id}`, { status: 'open' });
      rerender();
    },
    'pay-bill': async (el) => {
      await api.post(`/api/bills/${el.dataset.id}/pay`, { month: el.dataset.month });
      toast('Marked paid and added to the ledger');
      rerender();
    },
  });
}

export function leave() {
  selectedDay = null;
}
