// Goals: looser than tasks. A direction you are working toward, which may
// never have a finish line. Progress shows as check-in notes, time invested
// through linked tasks and, only if you want one, a number.

import { api } from '../api.js';
import { openAssistant } from '../assistant.js';
import { openTaskDialog } from '../dialogs.js';
import { renderMarkdown } from '../markdown.js';
import {
  confirmDialog, duration, fmtDate, html, onActions, openDialog, plural, progressBar, raw, relativeDistance, relativeDay, toast, toastError, todayISO,
} from '../ui.js';

const fmtNum = (n) => (Number.isInteger(n) ? n.toLocaleString() : Number(n).toLocaleString(undefined, { maximumFractionDigits: 2 }));

function goalForm(g = {}) {
  const measured = !!g.measurable;
  return html`
    <label>Goal<input name="title" required maxlength="200" value="${g.title ?? ''}" placeholder="e.g. Get comfortable speaking Spanish" autofocus /></label>
    <label>What you are working toward, and why
      <textarea name="description" rows="4" maxlength="8000" placeholder="What would progress look like? What matters about it? Claude reads this when it suggests next steps.">${g.description ?? ''}</textarea></label>
    <label><span>Target date <small>(optional)</small></span><input type="date" name="target_date" value="${g.target_date ?? ''}" /></label>
    <label class="check"><input type="checkbox" name="measured" ${measured ? raw('checked') : ''} /> Track a number too <small class="muted">(only if the goal has one, like miles run or money saved)</small></label>
    <div class="grid-3" data-for="measured">
      <label>Current<input type="number" step="any" name="current_value" value="${g.current_value ?? 0}" /></label>
      <label>Target<input type="number" step="any" min="0" name="target_value" value="${g.target_value ?? ''}" /></label>
      <label>Unit<input name="unit" maxlength="40" value="${g.unit ?? ''}" placeholder="miles, USD, books" /></label>
    </div>`;
}

function syncMeasured(dlg) {
  const box = dlg.querySelector('[name=measured]');
  const sync = () => dlg.querySelectorAll('[data-for=measured]').forEach((el) => (el.hidden = !box.checked));
  box.addEventListener('change', sync);
  sync();
}

function payload(v) {
  const p = { title: v.title, description: v.description, target_date: v.target_date || null };
  if (v.measured) {
    if (v.target_value === '' || Number(v.target_value) <= 0) throw new Error('Give the number a target above zero, or untick "Track a number".');
    p.target_value = Number(v.target_value);
    p.current_value = v.current_value === '' ? 0 : Number(v.current_value);
    p.unit = v.unit;
  } else {
    p.target_value = null;
  }
  return p;
}

function goalRow(g, selectedId) {
  return html`
    <li class="goal-row ${g.id === selectedId ? 'selected' : ''} ${g.status !== 'active' ? 'is-closed' : ''}">
      <a href="#/goals/${g.id}">
        <span class="goal-title">${g.title}</span>
        <span class="task-meta">
          ${g.target_date ? html`<span class="chip">${relativeDistance(g.target_date)}</span>` : ''}
          ${g.invested_minutes ? html`<span class="chip">${duration(g.invested_minutes)} invested</span>` : ''}
          ${g.last_checkin ? html`<span class="chip chip-muted">checked in ${relativeDay(g.last_checkin)}</span>` : html`<span class="chip chip-muted">no check-ins</span>`}
          ${g.status !== 'active' ? html`<span class="chip">${g.status}</span>` : ''}
        </span>
        ${g.progress != null ? progressBar(g.progress, { tone: 'goal' }) : ''}
      </a>
    </li>`;
}

function readout(label, value, foot = '') {
  return html`<div class="readout"><div class="readout-label">${label}</div><div class="readout-value">${value || '--'}</div>${foot ? html`<div class="readout-foot">${foot}</div>` : ''}</div>`;
}

function detail(g) {
  if (!g) {
    return html`
      <aside class="goal-detail card empty-detail">
        <h2>Goals without a finish line</h2>
        <p>A goal is a direction, not a checklist. "Get fitter" or "Write more" may never be done, and that is fine.</p>
        <ol class="steps">
          <li><strong>Describe it.</strong> What you are working toward and why. A number is optional.</li>
          <li><strong>Check in.</strong> A line now and then on how it is going. That is the main record of progress.</li>
          <li><strong>Link tasks.</strong> Concrete work toward it counts as time invested once you mark sessions done.</li>
          <li><strong>Ask Claude for next steps.</strong> It reads your description and check-ins and suggests a few small tasks, then waits for your go-ahead.</li>
        </ol>
        <button class="btn btn-primary" data-action="new">+ New goal</button>
      </aside>`;
  }
  const open = g.tasks.filter((t) => t.status === 'open');
  const finished = g.tasks.filter((t) => t.status !== 'open');
  return html`
    <aside class="goal-detail card">
      <header class="detail-head">
        <div>
          <h2>${g.title}</h2>
          <div class="task-meta">
            ${g.target_date ? html`<span class="chip">Target ${fmtDate(g.target_date, { month: 'short', day: 'numeric', year: 'numeric' })}, ${relativeDistance(g.target_date)}</span>` : html`<span class="chip chip-muted">No target date</span>`}
            ${g.status !== 'active' ? html`<span class="chip">${g.status}</span>` : ''}
          </div>
        </div>
        <div class="row gap-s wrap">
          <button class="btn btn-small" data-action="edit" data-id="${g.id}">Edit</button>
          ${g.status === 'active'
            ? html`<button class="btn btn-small btn-claude" data-action="next-steps" data-id="${g.id}">Next steps with Claude</button>
                   <button class="btn btn-small" data-action="status" data-status="completed" data-id="${g.id}">Achieved</button>
                   <button class="btn btn-small btn-ghost" data-action="status" data-status="archived" data-id="${g.id}">Archive</button>`
            : html`<button class="btn btn-small" data-action="status" data-status="active" data-id="${g.id}">Reopen</button>`}
        </div>
      </header>

      <div class="readouts">
        ${readout('Time invested', duration(g.invested_minutes) || '0m', 'from linked tasks')}
        ${readout('This month', duration(g.invested_minutes_this_month) || '0m')}
        ${readout('Linked tasks', g.tasks_total ? `${g.tasks_done}/${g.tasks_total}` : '0', g.tasks_total ? 'done' : '')}
        ${readout('Check-ins', String(g.checkin_count), g.last_checkin ? `last ${relativeDay(g.last_checkin)}` : '')}
      </div>

      ${g.measurable
        ? html`<div class="measure">
            <div class="measure-head"><span class="readout-label">Measure</span><strong>${fmtNum(g.current_value)}</strong> of ${fmtNum(g.target_value)} ${g.unit}</div>
            ${progressBar(g.progress, { tone: 'goal' })}
            ${g.status === 'active'
              ? html`<form class="row gap-s" data-form="log">
                  <input type="number" step="any" name="amount" placeholder="amount" aria-label="Amount" class="w-small" required />
                  <button class="btn btn-small" name="mode" value="add">Add</button>
                  <button class="btn btn-small btn-ghost" name="mode" value="set">Set to</button>
                </form>`
              : ''}
          </div>`
        : ''}

      <h3>What and why</h3>
      ${g.description ? html`<div class="md">${raw(renderMarkdown(g.description))}</div>` : html`<p class="empty">No description yet. <button class="link" data-action="edit" data-id="${g.id}">Add one</button> so Claude knows what you are after.</p>`}

      <h3>Check-ins</h3>
      ${g.status === 'active'
        ? html`<form class="checkin-form" data-form="checkin">
            <textarea name="note" rows="2" maxlength="4000" placeholder="How is it going? What happened, what is next?" required aria-label="Check-in note"></textarea>
            <div class="row gap-s end">
              <input type="date" name="date" value="${todayISO()}" aria-label="Date" />
              <button class="btn btn-small btn-primary">Add check-in</button>
            </div>
          </form>`
        : ''}
      ${g.checkins.length
        ? html`<ol class="timeline">${g.checkins.map((c) => html`
            <li><span class="timeline-date">${fmtDate(c.date, { month: 'short', day: 'numeric', year: 'numeric' })}</span>
              <span class="timeline-note">${c.note}</span>
              <button class="icon-btn" data-action="del-checkin" data-id="${c.id}" aria-label="Delete check-in">✕</button></li>`)}</ol>`
        : html`<p class="empty">No check-ins yet.</p>`}

      <h3 class="row between">Linked tasks ${g.status === 'active' ? html`<button class="link small" data-action="add-task" data-id="${g.id}">+ Add a task toward this</button>` : ''}</h3>
      ${open.length ? html`<ul class="mini-list">${open.map((t) => html`<li><a href="#/tasks/${t.id}">${t.title}</a>${t.due_date ? html` <span class="muted small">due ${relativeDay(t.due_date)}</span>` : ''}</li>`)}</ul>` : html`<p class="empty">No open tasks for this goal.</p>`}
      ${finished.length ? html`<details><summary>${plural(finished.length, 'finished task')}</summary><ul class="mini-list">${finished.map((t) => html`<li class="is-done"><a href="#/tasks/${t.id}">${t.title}</a>${t.actual_minutes ? html` <span class="muted small">${duration(t.actual_minutes)}</span>` : ''}</li>`)}</ul></details>` : ''}
    </aside>`;
}

export async function render(root, { params, rerender }) {
  const selectedId = params[0] ? Number(params[0]) : null;
  const [list, selected] = await Promise.all([
    api.get('/api/goals', { status: 'all' }),
    selectedId ? api.get(`/api/goals/${selectedId}`).catch(() => null) : Promise.resolve(null),
  ]);
  const active = list.filter((g) => g.status === 'active');
  const closed = list.filter((g) => g.status !== 'active');

  root.innerHTML = String(html`
    <header class="page-head">
      <h1>Goals</h1>
      <button class="btn btn-primary" data-action="new">+ New goal</button>
    </header>
    <div class="tasks-layout">
      <div class="tasks-col">
        <section class="task-section">
          <h2>Active <span class="count">${active.length}</span></h2>
          ${active.length ? html`<ul class="goal-list">${active.map((g) => goalRow(g, selectedId))}</ul>` : html`<p class="empty">No active goals.</p>`}
        </section>
        ${closed.length
          ? html`<section class="task-section"><h2>Achieved and archived <span class="count">${closed.length}</span></h2>
              <ul class="goal-list">${closed.map((g) => goalRow(g, selectedId))}</ul></section>`
          : ''}
      </div>
      ${detail(selected)}
    </div>`);

  root.querySelector('[data-form=checkin]')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = new FormData(e.target);
    try {
      await api.post(`/api/goals/${selected.id}/checkins`, { note: f.get('note'), date: f.get('date') || undefined });
      toast('Checked in');
      rerender();
    } catch (err) {
      toastError(err);
    }
  });

  root.querySelector('[data-form=log]')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const amount = Number(new FormData(e.target).get('amount'));
    const mode = e.submitter?.value === 'set' ? 'set' : 'add';
    try {
      await api.post(`/api/goals/${selected.id}/progress`, { [mode]: amount });
      toast('Progress logged');
      rerender();
    } catch (err) {
      toastError(err);
    }
  });

  onActions(root, {
    new: () =>
      openDialog({
        title: 'New goal',
        body: goalForm(),
        submitLabel: 'Create goal',
        wide: true,
        onOpen: syncMeasured,
        onSubmit: async (v) => {
          const g = await api.post('/api/goals', payload(v));
          toast('Goal created');
          location.hash = `#/goals/${g.id}`;
        },
      }),
    edit: async (el) => {
      const g = await api.get(`/api/goals/${el.dataset.id}`);
      openDialog({
        title: 'Edit goal',
        body: goalForm(g),
        wide: true,
        extraActions: html`<button type="button" class="btn btn-ghost-danger" data-delete>Delete</button>`,
        onOpen: (dlg, close) => {
          syncMeasured(dlg);
          dlg.querySelector('[data-delete]').addEventListener('click', async () => {
            if (!(await confirmDialog(`Delete "${g.title}" and its check-ins? Linked tasks are kept.`))) return;
            await api.del(`/api/goals/${g.id}`);
            close();
            location.hash = '#/goals';
          });
        },
        onSubmit: async (v) => {
          await api.patch(`/api/goals/${g.id}`, payload(v));
          rerender();
        },
      });
    },
    status: async (el) => {
      await api.patch(`/api/goals/${el.dataset.id}`, { status: el.dataset.status });
      if (el.dataset.status === 'completed') toast('Marked achieved');
      rerender();
    },
    'next-steps': (el) => openAssistant({ action: 'goal_next_steps', params: { goal_id: Number(el.dataset.id) } }),
    'del-checkin': async (el) => {
      if (!(await confirmDialog('Delete this check-in?'))) return;
      await api.del(`/api/checkins/${el.dataset.id}`);
      rerender();
    },
    'add-task': (el) => openTaskDialog({ defaults: { goal_id: Number(el.dataset.id) }, onSaved: rerender }),
  });
}
