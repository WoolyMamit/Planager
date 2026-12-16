// Today: the home page. Today's schedule on the left. On the right, what needs
// you this week: tasks that are due, tasks with no plan yet, and bills.

import { agendaHandlers, agendaItem, itemsOn } from '../agenda.js';
import { api } from '../api.js';
import { busyTaskIds, openAssistant, planTask } from '../assistant.js';
import { openDoneDialog, openTaskDialog } from '../dialogs.js';
import { addDays, dueChip, fmtDate, fmtTime, html, money, nowISO, onActions, relativeDay, toast, todayISO } from '../ui.js';
import { isPlanned } from './tasks.js';

let cal = null;

function planButton(t, busy) {
  const state = busy.get(t.id);
  if (state) return html`<span class="chip chip-claude blink">${state === 'running' ? 'Claude is planning' : 'Waiting for Claude'}</span>`;
  return html`<button class="btn btn-small btn-claude" data-action="plan" data-id="${t.id}">Plan it</button>`;
}

function schedule(items, today) {
  if (!items.length) return html`<p class="empty">Nothing on the calendar today.</p>`;
  const now = nowISO();
  const rows = [];
  let marked = false;
  for (const b of items) {
    if (!marked && b.start > now) {
      rows.push(html`<li class="now-mark"><span>Now ${fmtTime(now)}</span></li>`);
      marked = true;
    }
    rows.push(agendaItem(b));
  }
  if (!marked && now.slice(0, 10) === today) rows.push(html`<li class="now-mark"><span>Now ${fmtTime(now)}</span></li>`);
  return html`<ul class="agenda">${rows}</ul>`;
}

export async function render(root, { rerender }) {
  const today = todayISO();
  const weekEnd = addDays(today, 6);
  const month = today.slice(0, 7);
  const [calendar, open, monthBills] = await Promise.all([
    api.get('/api/calendar', { start: today, end: weekEnd }),
    api.get('/api/tasks', { status: 'open' }),
    api.get('/api/bills', { month }),
  ]);
  cal = calendar;
  const busy = busyTaskIds();

  const due = open
    .filter((t) => t.due_date && t.due_date <= weekEnd)
    .sort((a, b) => a.due_date.localeCompare(b.due_date) || a.priority - b.priority);
  const dueIds = new Set(due.map((t) => t.id));
  const unplanned = open.filter((t) => !dueIds.has(t.id) && t.priority !== 4 && !isPlanned(t));

  // Unpaid bills due in the next 7 days, plus any from earlier this month.
  const bills = new Map();
  for (const b of [...monthBills.filter((b) => b.due_date < today), ...cal.bills]) {
    if (b.active && !b.paid) bills.set(`${b.id}-${b.due_date}`, b);
  }
  const billList = [...bills.values()].sort((a, b) => a.due_date.localeCompare(b.due_date));

  root.innerHTML = String(html`
    <header class="page-head">
      <h1>${fmtDate(today, { weekday: 'long', month: 'long', day: 'numeric' })}</h1>
      <button class="btn btn-claude" data-action="plan-week">Plan my week</button>
    </header>

    <div class="today-layout">
      <section class="card">
        <header class="card-head">
          <h2>Schedule</h2>
          <a class="btn btn-small" href="#/calendar/week/${today}">Open the week</a>
        </header>
        ${schedule(itemsOn(cal, today), today)}
      </section>

      <div class="today-side">
        <form class="quick-add" data-form="quick-add" autocomplete="off">
          <input name="title" class="grow" placeholder="Add a task" maxlength="200" aria-label="New task title" />
          <button class="btn btn-primary">Add</button>
        </form>

        <section class="card">
          <header class="card-head"><h2>Due this week</h2></header>
          ${due.length
            ? html`<ul class="check-list">${due.map((t) => html`
                <li>
                  <label><input type="checkbox" data-action="done" data-id="${t.id}" aria-label="Mark ${t.title} done" />
                    <a href="#/tasks/${t.id}">${t.title}</a></label>
                  <span class="row gap-s">${dueChip(t.due_date)}${isPlanned(t) ? '' : planButton(t, busy)}</span>
                </li>`)}</ul>`
            : html`<p class="empty">${open.length ? 'Nothing due in the next 7 days.' : 'No open tasks. Add one above.'}</p>`}
        </section>

        ${unplanned.length
          ? html`<section class="card">
              <header class="card-head"><h2>Not planned yet</h2></header>
              <ul class="check-list">${unplanned.map((t) => html`
                <li>
                  <a href="#/tasks/${t.id}">${t.title}</a>
                  <span class="row gap-s">${t.due_date ? dueChip(t.due_date) : ''}${planButton(t, busy)}</span>
                </li>`)}</ul>
            </section>`
          : ''}

        ${billList.length
          ? html`<section class="card">
              <header class="card-head"><h2>Bills due</h2></header>
              <ul class="check-list">${billList.map((b) => html`
                <li>
                  <span>${b.name} <span class="muted">${money(b.amount_cents)}</span></span>
                  <span class="row gap-s">
                    <span class="chip ${b.due_date < today ? 'chip-danger' : ''}">Due ${relativeDay(b.due_date)}</span>
                    <button class="btn btn-small" data-action="pay-bill" data-id="${b.id}" data-month="${b.due_date.slice(0, 7)}">Mark paid</button>
                  </span>
                </li>`)}</ul>
            </section>`
          : ''}
      </div>
    </div>`);

  root.querySelector('[data-form=quick-add]').addEventListener('submit', (e) => {
    e.preventDefault();
    const title = String(new FormData(e.target).get('title')).trim();
    openTaskDialog({ defaults: { title }, onSaved: () => rerender() });
  });

  onActions(root, {
    ...agendaHandlers(() => cal, rerender),
    'plan-week': () => openAssistant({ action: 'plan_week' }),
    plan: async (el) => {
      await planTask(Number(el.dataset.id));
      rerender();
    },
    done: async (el) => {
      const t = open.find((x) => String(x.id) === el.dataset.id);
      if (!(await openDoneDialog(t))) el.checked = false;
      rerender();
    },
    'pay-bill': async (el) => {
      await api.post(`/api/bills/${el.dataset.id}/pay`, { month: el.dataset.month });
      toast('Marked paid and added to the ledger');
      rerender();
    },
  });
}
