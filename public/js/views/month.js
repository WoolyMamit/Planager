import { api } from '../api.js';
import { openBlockDialog, openDoneDialog, openOccurrenceDialog, openTaskDialog } from '../dialogs.js';
import {
  addDays, duration, fmtDate, fmtRange, fmtTime, html, isoDate, money, monthLabel, onActions, parseISODate,
  progressBar, raw, shiftMonth, toast, todayISO,
} from '../ui.js';

let selectedDay = null;

function gridRange(month, weekStart) {
  const first = parseISODate(`${month}-01`);
  const offset = (first.getDay() - (weekStart === 'mon' ? 1 : 0) + 7) % 7;
  const start = addDays(`${month}-01`, -offset);
  const last = new Date(first.getFullYear(), first.getMonth() + 1, 0);
  const tailOffset = (6 - ((last.getDay() - (weekStart === 'mon' ? 1 : 0) + 7) % 7)) % 7;
  return { start, end: addDays(isoDate(last), tailOffset) };
}

function groupByDay(cal) {
  const days = {};
  const get = (d) => (days[d] ??= { blocks: [], due: [], bills: [], goals: [], repeats: [] });
  for (const b of cal.blocks) {
    // Multi-day events appear on every day they touch.
    for (let d = b.start.slice(0, 10); d <= b.end.slice(0, 10); d = addDays(d, 1)) {
      if (d === b.end.slice(0, 10) && b.end.slice(11) === '00:00' && d !== b.start.slice(0, 10)) break;
      get(d).blocks.push(b);
    }
  }
  for (const o of cal.recurring) get(o.date).repeats.push(o);
  for (const t of cal.tasks_due) get(t.due_date).due.push(t);
  for (const b of cal.bills) get(b.due_date).bills.push(b);
  for (const g of cal.goals) get(g.target_date).goals.push(g);
  return days;
}

function blockClass(b) {
  if (b.kind === 'recurring') return 'item-recurring';
  if (b.kind === 'event') return 'item-event';
  return `item-session ${b.source === 'claude' ? 'item-claude' : ''} status-${b.status}`;
}

function cellItems(day) {
  if (!day) return [];
  const items = [
    ...day.due.map((t) => html`<li class="item item-due ${t.status === 'done' ? 'is-done' : ''}" title="Task due">Due: ${t.title}</li>`),
    ...day.bills.map((b) => html`<li class="item item-bill ${b.paid ? 'is-done' : ''}" title="Bill due">Bill: ${b.name}</li>`),
    ...day.goals.map((g) => html`<li class="item item-goal" title="Goal target date">Goal: ${g.title}</li>`),
    ...day.blocks.map(
      (b) => html`<li class="item ${blockClass(b)}" title="${b.title} ${fmtRange(b)}${b.source === 'claude' ? ' (scheduled by Claude)' : ''}">
        <span class="item-time">${fmtTime(b.start)}</span> ${b.title}</li>`,
    ),
  ];
  // Repeating events are left out of the grid (they would fill every cell). The day panel and week view show them.
  return items;
}

function summaryStrip(s) {
  const t = s.tasks;
  const b = s.budget;
  const planned = b.planned_spending_cents;
  return html`
    <section class="stats">
      <div class="stat">
        <div class="stat-label">Tasks due this month</div>
        <div class="stat-value">${t.due_done}<span class="muted"> / ${t.due}</span></div>
        ${progressBar(t.due ? t.due_done / t.due : 0)}
        <div class="stat-foot">${t.completed} finished this month${t.overdue ? html` · <span class="text-danger">${t.overdue} overdue</span>` : ''}</div>
      </div>
      <div class="stat">
        <div class="stat-label">Work sessions</div>
        <div class="stat-value">${duration(s.time.done_minutes) || '0h'}<span class="muted"> / ${duration(s.time.planned_minutes) || '0h'}</span></div>
        ${progressBar(s.time.planned_minutes ? s.time.done_minutes / s.time.planned_minutes : 0)}
        <div class="stat-foot">done of planned</div>
      </div>
      <div class="stat">
        <div class="stat-label">Spent</div>
        <div class="stat-value">${money(b.actual_spending_cents)}${planned ? html`<span class="muted"> / ${money(planned)}</span>` : ''}</div>
        ${planned ? progressBar(b.actual_spending_cents / planned, { tone: b.actual_spending_cents > planned ? 'danger' : '' }) : html`<div class="progress"></div>`}
        <div class="stat-foot">${planned ? 'of planned spending' : html`<a href="#/budget">Set up a budget plan</a>`}${b.bills_unpaid_cents ? ` · ${money(b.bills_unpaid_cents)} in bills unpaid` : ''}</div>
      </div>
      <div class="stat">
        <div class="stat-label">Goals</div>
        <div class="stat-value">${s.goals.active}<span class="muted"> active</span></div>
        <div class="progress"></div>
        <div class="stat-foot">${s.goals.invested_minutes_this_month ? `${duration(s.goals.invested_minutes_this_month)} invested this month` : 'No goal time logged this month'}</div>
      </div>
    </section>`;
}

function dayPanel(date, day, spending) {
  const d = day ?? { blocks: [], due: [], bills: [], goals: [], repeats: [] };
  const spent = spending[date];
  const blocks = [...d.blocks, ...d.repeats].sort((a, b) => a.start.localeCompare(b.start));
  return html`
    <aside class="day-panel card">
      <header class="day-panel-head">
        <div>
          <h2>${fmtDate(date, { weekday: 'long' })}</h2>
          <div class="muted">${fmtDate(date, { month: 'long', day: 'numeric', year: 'numeric' })}</div>
        </div>
        <div class="row gap-s">
          <a class="btn btn-small" href="#/week/${date}">Week</a>
          <button class="btn btn-small" data-action="add-block" data-date="${date}">+ Add</button>
          <button class="btn btn-small" data-action="add-task" data-date="${date}">+ Task due</button>
        </div>
      </header>

      <h3>Schedule</h3>
      ${blocks.length
        ? html`<ul class="agenda">${blocks.map((b) => html`
            <li class="agenda-item ${blockClass(b)}">
              <button class="agenda-main" data-action="${b.kind === 'recurring' ? 'edit-repeat' : 'edit-block'}" data-id="${b.id}">
                <span class="agenda-time">${fmtRange(b)}</span>
                <span class="agenda-title">${b.title}${b.source === 'claude' ? html` <span class="tag tag-claude">Claude</span>` : ''}${b.pinned ? html` <span class="tag">pinned</span>` : ''}${b.kind === 'recurring' ? html` <span class="tag">repeats</span>` : ''}</span>
                ${b.notes ? html`<span class="agenda-notes">${b.notes}</span>` : ''}
              </button>
              ${b.kind === 'task'
                ? html`<div class="agenda-actions">
                    ${b.status === 'planned'
                      ? html`<button class="icon-btn" title="Mark done" data-action="block-status" data-status="done" data-id="${b.id}">✓</button>
                             <button class="icon-btn" title="Skipped (frees the time to reschedule)" data-action="block-status" data-status="skipped" data-id="${b.id}">↷</button>`
                      : html`<span class="tag">${b.status}</span>
                             <button class="icon-btn" title="Back to planned" data-action="block-status" data-status="planned" data-id="${b.id}">↺</button>`}
                  </div>`
                : ''}
            </li>`)}</ul>`
        : html`<p class="empty">Nothing scheduled.</p>`}

      ${d.due.length
        ? html`<h3>Due</h3><ul class="check-list">${d.due.map((t) => html`
            <li><label><input type="checkbox" data-action="toggle-task" data-id="${t.id}" ${t.status === 'done' ? raw('checked') : ''} />
              <span class="${t.status === 'done' ? 'is-done' : ''}">${t.title}</span></label>
              <button class="link" data-action="edit-task" data-id="${t.id}">Open</button></li>`)}</ul>`
        : ''}

      ${d.bills.length
        ? html`<h3>Bills</h3><ul class="check-list">${d.bills.map((b) => html`
            <li><span class="${b.paid ? 'is-done' : ''}">${b.name} · ${money(b.amount_cents)}</span>
              ${b.paid ? html`<span class="tag tag-ok">Paid</span>` : html`<button class="btn btn-small" data-action="pay-bill" data-id="${b.id}" data-month="${date.slice(0, 7)}">Mark paid</button>`}</li>`)}</ul>`
        : ''}

      ${d.goals.length ? html`<h3>Goal target dates</h3><ul class="check-list">${d.goals.map((g) => html`<li><a href="#/goals/${g.id}">${g.title}</a></li>`)}</ul>` : ''}

      ${spent ? html`<h3>Money</h3><p>${spent.expense_cents ? html`Spent <strong>${money(spent.expense_cents)}</strong>` : ''}${spent.income_cents ? html` · Received <strong>${money(spent.income_cents)}</strong>` : ''}</p>` : ''}
    </aside>`;
}

let calCache = null;

export async function render(root, { params, settings, rerender }) {
  const month = params[0] && /^\d{4}-\d{2}$/.test(params[0]) ? params[0] : todayISO().slice(0, 7);
  const { start, end } = gridRange(month, settings.week_start);
  const [cal, summary] = await Promise.all([api.get('/api/calendar', { start, end }), api.get('/api/summary', { month })]);
  calCache = cal;
  const byDay = groupByDay(cal);
  const today = todayISO();
  if (!selectedDay || selectedDay.slice(0, 7) !== month) selectedDay = today.slice(0, 7) === month ? today : `${month}-01`;

  const weekdays = [];
  for (let i = 0; i < 7; i++) weekdays.push(fmtDate(addDays(start, i), { weekday: 'short' }));

  const cells = [];
  for (let d = start; d <= end; d = addDays(d, 1)) {
    const items = cellItems(byDay[d]);
    const spent = cal.spending[d]?.expense_cents;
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
        <a class="icon-btn" href="#/month/${shiftMonth(month, -1)}" aria-label="Previous month">‹</a>
        <h1>${monthLabel(month)}</h1>
        <a class="icon-btn" href="#/month/${shiftMonth(month, 1)}" aria-label="Next month">›</a>
        ${month !== today.slice(0, 7) ? html`<a class="btn btn-small" href="#/month/${today.slice(0, 7)}">Today</a>` : ''}
      </div>
      <div class="legend">
        <span class="key key-you"></span>Your sessions
        <span class="key key-claude"></span>Claude's
        <span class="key key-event"></span>Events
        <span class="key key-due"></span>Due
        <span class="key key-bill"></span>Bills
      </div>
    </header>
    ${summaryStrip(summary)}
    <div class="month-layout">
      <div class="calendar card">
        <div class="weekdays">${weekdays.map((w) => html`<div>${w}</div>`)}</div>
        <div class="grid">${cells}</div>
      </div>
      ${dayPanel(selectedDay, byDay[selectedDay], cal.spending)}
    </div>`);

  root.addEventListener('keydown', (e) => {
    if ((e.key === 'Enter' || e.key === ' ') && e.target.matches?.('.cell')) {
      e.preventDefault();
      e.target.click();
    }
  });
  bindActions(root, rerender);
}

function bindActions(root, rerender) {
  onActions(root, {
    'select-day': (el) => {
      selectedDay = el.dataset.date;
      rerender();
    },
    'add-block': (el) => openBlockDialog({ date: el.dataset.date, onSaved: rerender }),
    'add-task': (el) => openTaskDialog({ defaults: { due_date: el.dataset.date }, onSaved: rerender }),
    'edit-task': (el) => {
      location.hash = `#/tasks/${el.dataset.id}`;
    },
    'edit-block': async (el) => {
      const cal = await api.get('/api/blocks', { start: selectedDay, end: selectedDay });
      const block = cal.find((b) => String(b.id) === el.dataset.id);
      if (block) openBlockDialog({ block, onSaved: rerender });
    },
    'block-status': async (el) => {
      await api.patch(`/api/blocks/${el.dataset.id}`, { status: el.dataset.status });
      toast(el.dataset.status === 'done' ? 'Session marked done' : el.dataset.status === 'skipped' ? 'Marked skipped. That time is free to replan.' : 'Back to planned');
      rerender();
    },
    'edit-repeat': (el) => {
      const occ = calCache.recurring.find((o) => o.id === el.dataset.id);
      if (occ) openOccurrenceDialog(occ, { onSaved: rerender });
    },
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
      toast('Bill marked paid');
      rerender();
    },
  });
}
