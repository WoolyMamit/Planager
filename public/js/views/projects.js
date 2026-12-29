// Projects group the tasks that belong together: a course, a club, an
// application. Progress shows as finished tasks, time invested, check-in notes
// and, only if you want one, a number. The page is a set of picture cards.
// Opening one shows its full record.

import { api } from '../api.js';
import { openAssistant } from '../assistant.js';
import { picture } from '../art.js';
import { openTaskDialog } from '../dialogs.js';
import { renderMarkdown } from '../markdown.js';
import { openProjectPicker } from '../pictures.js';
import { cue } from '../sound.js';
import {
  confirmDialog, duration, fmtDate, fmtTime, html, onActions, openDialog, plural, progressBar, raw, relativeDistance, relativeDay, ruleText, toast, toastError, todayISO,
} from '../ui.js';

const fmtNum = (n) => (Number.isInteger(n) ? n.toLocaleString() : Number(n).toLocaleString(undefined, { maximumFractionDigits: 2 }));
let showClosed = false;

function projectForm(g = {}) {
  const measured = !!g.measurable;
  return html`
    <label>Project<input name="title" required maxlength="200" value="${g.title ?? ''}" placeholder="e.g. MATH 221, Robotics club, Study abroad" autofocus /></label>
    <label>What it is and what done looks like
      <textarea name="description" rows="4" maxlength="8000" placeholder="e.g. Final exam on Jan 14. I need a B or better.">${g.description ?? ''}</textarea></label>
    <label><span>Deadline <small>(optional)</small></span><input type="date" name="target_date" value="${g.target_date ?? ''}" /></label>
    <label class="check"><input type="checkbox" name="measured" ${measured ? raw('checked') : ''} /> Track a number too <small class="muted">(miles run, money saved)</small></label>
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

function checkinDialog(project, onSaved) {
  openDialog({
    title: `Check in: ${project.title}`,
    body: html`
      <label>How is it going?<textarea name="note" rows="4" maxlength="4000" required placeholder="What happened, what is next?" autofocus></textarea></label>
      <label>Date<input type="date" name="date" value="${todayISO()}" /></label>`,
    submitLabel: 'Save check-in',
    onSubmit: async (v) => {
      if (!v.note) throw new Error('Write a line about how it is going.');
      await api.post(`/api/projects/${project.id}/checkins`, { note: v.note, date: v.date || undefined });
      toast('Checked in');
      onSaved();
    },
  });
}

/** The New project dialog. Opens the project once it is created. */
export function openNewProject() {
  openDialog({
    title: 'New project',
    body: projectForm(),
    submitLabel: 'Create project',
    wide: true,
    onOpen: syncMeasured,
    onSubmit: async (v) => {
      const g = await api.post('/api/projects', payload(v));
      toast('Project created');
      location.hash = `#/projects/${g.id}`;
    },
  });
}

/** A course's final exam, until it is over. */
const examAhead = (g) => (g.final_exam && g.final_exam.end.slice(0, 10) >= todayISO() ? g.final_exam : null);

function projectCard(g) {
  const progress = g.measurable
    ? html`${progressBar(g.progress, { tone: 'project' })}<p class="small muted">${fmtNum(g.current_value)} of ${fmtNum(g.target_value)} ${g.unit}</p>`
    : '';
  return html`
    <li class="project-card card ${g.status !== 'active' ? 'is-closed' : ''}">
      <a class="project-card-art" href="#/projects/${g.id}" tabindex="-1" aria-hidden="true">${raw(picture(g.image, g.id))}</a>
      <a class="project-card-title" href="#/projects/${g.id}">${g.title}</a>
      <div class="task-meta">
        ${g.status !== 'active' ? html`<span class="chip">${g.status === 'completed' ? 'Finished' : 'Archived'}</span>` : ''}
        ${g.target_date && g.status === 'active' ? html`<span class="chip">Deadline ${relativeDistance(g.target_date)}</span>` : ''}
        ${examAhead(g) && g.status === 'active' ? html`<span class="chip">Final exam ${relativeDistance(g.final_exam.start.slice(0, 10))}</span>` : ''}
        ${g.invested_minutes ? html`<span class="chip">${duration(g.invested_minutes)} invested</span>` : ''}
        ${g.tasks_open ? html`<span class="chip">${plural(g.tasks_open, 'open task')}</span>` : ''}
      </div>
      ${progress}
      <p class="project-card-last">${g.last_checkin
        ? html`<span class="muted small">Last check-in ${relativeDay(g.last_checkin)}</span>${g.last_note ? html`<span class="project-card-note">${g.last_note}</span>` : ''}`
        : html`<span class="muted small">No check-ins yet</span>`}</p>
      ${g.status === 'active' ? html`<div class="row gap-s"><button class="btn btn-small" data-action="checkin" data-id="${g.id}">Check in</button><a class="btn btn-small btn-ghost" href="#/projects/${g.id}">Open</a></div>` : ''}
    </li>`;
}

function readout(label, value, foot = '') {
  return html`<div class="readout"><div class="readout-label">${label}</div><div class="readout-value">${value}</div>${foot ? html`<div class="readout-foot">${foot}</div>` : ''}</div>`;
}

function detail(g) {
  const open = g.tasks.filter((t) => t.status === 'open');
  const finished = g.tasks.filter((t) => t.status !== 'open');
  const readouts = [
    g.invested_minutes && readout('Time invested', duration(g.invested_minutes), 'through linked tasks'),
    g.invested_minutes_this_month && readout('This month', duration(g.invested_minutes_this_month)),
    g.tasks_total && readout('Linked tasks', `${g.tasks_done} of ${g.tasks_total}`, 'done'),
    g.checkin_count && readout('Check-ins', String(g.checkin_count), g.last_checkin ? `last ${relativeDay(g.last_checkin)}` : ''),
  ].filter(Boolean);
  return html`
    <a class="back-link" href="#/projects">‹ All projects</a>
    <article class="project-detail card">
      <div class="project-top">
      <div class="project-banner">
        ${raw(picture(g.image, g.id))}
        <button class="btn btn-small" data-action="picture" data-id="${g.id}">Change picture</button>
      </div>
      <header class="detail-head">
        <div>
          <h2>${g.title}</h2>
          <div class="task-meta">
            ${g.target_date ? html`<span class="chip">Deadline ${fmtDate(g.target_date, { month: 'short', day: 'numeric', year: 'numeric' })}, ${relativeDistance(g.target_date)}</span>` : ''}
            ${g.final_exam ? html`<a class="chip" href="#/calendar/week/${g.final_exam.start.slice(0, 10)}">Final exam ${fmtDate(g.final_exam.start.slice(0, 10))}, ${fmtTime(g.final_exam.start)}${g.final_exam.notes ? `, ${g.final_exam.notes}` : ''}</a>` : ''}
            ${g.status !== 'active' ? html`<span class="chip">${g.status === 'completed' ? 'Finished' : 'Archived'}</span>` : ''}
          </div>
        </div>
        <div class="row gap-s wrap">
          ${g.status === 'active'
            ? html`<button class="btn btn-small" data-action="status" data-status="completed" data-id="${g.id}">Mark finished</button>
                   <button class="btn btn-small btn-ghost" data-action="status" data-status="archived" data-id="${g.id}">Archive</button>`
            : html`<button class="btn btn-small" data-action="status" data-status="active" data-id="${g.id}">Reopen</button>`}
          <button class="btn btn-small" data-action="edit" data-id="${g.id}">Edit</button>
          ${g.status === 'active' ? html`<button class="btn btn-small btn-claude" data-action="next-steps" data-id="${g.id}">Next steps from Claude</button>` : ''}
        </div>
      </header>
      </div>

      ${readouts.length ? html`<div class="readouts">${readouts}</div>` : ''}

      ${g.measurable
        ? html`<div class="measure">
            <div class="measure-head"><strong>${fmtNum(g.current_value)}</strong> of ${fmtNum(g.target_value)} ${g.unit}</div>
            ${progressBar(g.progress, { tone: 'project' })}
            ${g.status === 'active'
              ? html`<form class="row gap-s" data-form="log">
                  <input type="number" step="any" name="amount" placeholder="amount" aria-label="Amount" class="w-small" required />
                  <button class="btn btn-small" name="mode" value="add">Add to it</button>
                  <button class="btn btn-small btn-ghost" name="mode" value="set">Set it to</button>
                </form>`
              : ''}
          </div>`
        : ''}

      ${g.classes ? html`<h3>Class times</h3><ul class="mini-list">${g.classes.map((c) => html`<li>${c.title === g.title ? '' : html`<span>${c.title}</span> `}<span class="muted">${ruleText(c.summary)}${c.notes ? `, ${c.notes}` : ''}</span></li>`)}</ul>` : ''}

      <h3>What and why</h3>
      ${g.description
        ? html`<div class="md">${raw(renderMarkdown(g.description))}</div>`
        : html`<p class="empty">No description yet.</p><button class="btn btn-small" data-action="edit" data-id="${g.id}">Add a description</button>`}

      <h3>Check-ins</h3>
      ${g.status === 'active'
        ? html`<form class="checkin-form" data-form="checkin">
            <textarea name="note" rows="2" maxlength="4000" placeholder="How is it going? What happened, what is next?" required aria-label="Check-in note"></textarea>
            <div class="row gap-s end">
              <input type="date" name="date" value="${todayISO()}" aria-label="Date" />
              <button class="btn btn-small btn-primary">Check in</button>
            </div>
          </form>`
        : ''}
      ${g.checkins.length
        ? html`<ol class="timeline">${g.checkins.map((c) => html`
            <li><span class="timeline-date">${fmtDate(c.date, { month: 'short', day: 'numeric', year: 'numeric' })}</span>
              <span class="timeline-note">${c.note}</span>
              <button class="btn btn-small btn-ghost" data-action="del-checkin" data-id="${c.id}">Delete</button></li>`)}</ol>`
        : ''}

      <h3 class="row between">Linked tasks ${g.status === 'active' ? html`<button class="btn btn-small btn-ghost" data-action="add-task" data-id="${g.id}">+ Add a task</button>` : ''}</h3>
      ${open.length ? html`<ul class="mini-list">${open.map((t) => html`<li><a href="#/tasks/${t.id}">${t.title}</a>${t.due_date ? html` <span class="muted small">due ${relativeDay(t.due_date)}</span>` : ''}</li>`)}</ul>` : html`<p class="empty">No open tasks for this project.</p>`}
      ${finished.length ? html`<details><summary>${plural(finished.length, 'finished task')}</summary><ul class="mini-list">${finished.map((t) => html`<li class="is-done"><a href="#/tasks/${t.id}">${t.title}</a>${t.actual_minutes ? html` <span class="muted small">${duration(t.actual_minutes)}</span>` : ''}</li>`)}</ul></details>` : ''}
    </article>`;
}

export async function render(root, { params, rerender }) {
  const selectedId = params[0] ? Number(params[0]) : null;
  const [list, selected] = await Promise.all([
    api.get('/api/projects', { status: 'all' }),
    selectedId ? api.get(`/api/projects/${selectedId}`).catch(() => null) : Promise.resolve(null),
  ]);
  const active = list.filter((g) => g.status === 'active');
  const closed = list.filter((g) => g.status !== 'active');
  if (!closed.length) showClosed = false;
  const shown = showClosed ? closed : active;

  root.innerHTML = String(html`
    <header class="page-head">
      <h1>Projects</h1>
      <button class="btn btn-primary" data-action="new">+ New project</button>
    </header>
    ${selected
      ? detail(selected)
      : html`
        ${closed.length
          ? html`<div class="seg-links" role="group" aria-label="Show">
              <button type="button" data-action="show" data-closed="0" aria-pressed="${String(!showClosed)}">Active <span class="count">${active.length}</span></button>
              <button type="button" data-action="show" data-closed="1" aria-pressed="${String(showClosed)}">Finished and archived <span class="count">${closed.length}</span></button>
            </div>`
          : ''}
        ${shown.length
          ? html`<ul class="project-cards">${shown.map(projectCard)}</ul>`
          : html`<div class="empty-state card">
              <p>No ${showClosed ? 'finished or archived' : 'active'} projects.</p>
              ${showClosed ? '' : html`<p class="muted">A project groups tasks that belong together, like a course, a club or an application. Link tasks to it and check in now and then.</p>`}
            </div>`}`}`);

  root.querySelector('[data-form=checkin]')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = new FormData(e.target);
    try {
      await api.post(`/api/projects/${selected.id}/checkins`, { note: f.get('note'), date: f.get('date') || undefined });
      e.target.reset();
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
      await api.post(`/api/projects/${selected.id}/progress`, { [mode]: amount });
      e.target.reset();
      toast('Progress logged');
      rerender();
    } catch (err) {
      toastError(err);
    }
  });

  onActions(root, {
    show: (el) => {
      showClosed = el.dataset.closed === '1';
      rerender();
    },
    checkin: (el) => checkinDialog(list.find((g) => String(g.id) === el.dataset.id), rerender),
    new: () => openNewProject(),
    edit: async (el) => {
      const g = await api.get(`/api/projects/${el.dataset.id}`);
      openDialog({
        title: 'Edit project',
        body: projectForm(g),
        wide: true,
        extraActions: html`<button type="button" class="btn btn-ghost-danger" data-delete>Delete</button>`,
        onOpen: (dlg, close) => {
          syncMeasured(dlg);
          dlg.querySelector('[data-delete]').addEventListener('click', async () => {
            const course = [g.classes && 'its class times', g.final_exam && 'its final exam'].filter(Boolean).map((x) => `, ${x}`).join('');
            if (!(await confirmDialog(`Delete "${g.title}"${course} and its check-ins? Linked tasks are kept.`))) return;
            await api.del(`/api/projects/${g.id}`);
            close();
            location.hash = '#/projects';
          });
        },
        onSubmit: async (v) => {
          await api.patch(`/api/projects/${g.id}`, payload(v));
          rerender();
        },
      });
    },
    status: async (el) => {
      await api.patch(`/api/projects/${el.dataset.id}`, { status: el.dataset.status });
      if (el.dataset.status === 'completed') cue('done');
      if (el.dataset.status === 'completed') toast('Marked finished');
      rerender();
    },
    picture: () => openProjectPicker(selected, rerender),
    'next-steps': (el) => openAssistant({ action: 'project_next_steps', params: { project_id: Number(el.dataset.id) } }),
    'del-checkin': async (el) => {
      if (!(await confirmDialog('Delete this check-in?'))) return;
      await api.del(`/api/checkins/${el.dataset.id}`);
      rerender();
    },
    'add-task': (el) => openTaskDialog({ defaults: { project_id: Number(el.dataset.id) }, onSaved: rerender }),
  });
}
