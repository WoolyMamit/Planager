// Tasks: a list grouped by when each is due, and the selected task's plan.
// The flow: add a task (description, files, due date, your estimate), book
// time for it, then mark sessions done. Claude can plan it for you, if you ask.

import { api } from '../api.js';
import { busyTaskIds, openAssistant, planTask } from '../assistant.js';
import { openBlockDialog, openDoneDialog, openTaskDialog } from '../dialogs.js';
import { renderMarkdown } from '../markdown.js';
import { finishSession, isRunning, markSession, openFindTime } from '../reschedule.js';
import {
  addDays, bindDropZone, confirmDialog, dueChip, duration, fileSize, fmtDate, fmtRange, html, nowISO, onActions,
  plural, PRIORITY, raw, toast, toastError, todayISO,
} from '../ui.js';

const FILTERS = [['open', 'Open'], ['unplanned', 'Not scheduled'], ['done', 'Finished']];
const DONE_SHOWN = 100;
const LATER_SHOWN = 15;
let filter = 'open';
let allLater = false;
let editingPlan = false;

/** Scheduled means time is booked for it, or it needs none so far. A scheduled task can still be short of time. */
export const isScheduled = (t) => t.scheduled_minutes > 0 || !t.needs_scheduling;

/** "Repeats every 2 weeks" */
const repeats = (t) => `Repeats ${t.repeat_text[0].toLowerCase()}${t.repeat_text.slice(1)}`;

function groupsOf(list) {
  const today = todayISO();
  const weekEnd = addDays(today, 6);
  const groups = [['Overdue', []], ['This week', []], ['Later', []], ['No date', []], ['Someday', []]];
  const at = (name) => groups.find(([n]) => n === name)[1];
  for (const t of list) {
    if (!t.due_date) at(t.priority === 4 ? 'Someday' : 'No date').push(t);
    else if (t.due_date < today) at('Overdue').push(t);
    else if (t.due_date <= weekEnd) at('This week').push(t);
    else at('Later').push(t);
  }
  for (const [, ts] of groups) ts.sort((a, b) => (a.due_date ?? '').localeCompare(b.due_date ?? '') || a.priority - b.priority);
  return groups.filter(([, ts]) => ts.length);
}

/** The one thing worth knowing about a task's plan, if anything. */
function stateChip(t, busy) {
  const state = busy.get(t.id);
  if (state) return html`<span class="chip chip-claude blink">${state === 'running' ? 'Claude is planning' : 'Waiting for Claude'}</span>`;
  if (t.status !== 'open') return '';
  if (t.unconfirmed_sessions) return html`<span class="chip chip-warn">${plural(t.unconfirmed_sessions, 'past session')} to confirm</span>`;
  if (!isScheduled(t)) return html`<span class="chip chip-muted">Not scheduled</span>`;
  if (t.remaining_minutes > 0) return html`<span class="chip chip-warn" title="Estimated work not yet on the calendar">${duration(t.remaining_minutes)} not booked</span>`;
  return '';
}

function taskRow(t, selectedId, busy) {
  return html`
    <li class="task-row ${t.status !== 'open' ? 'is-closed' : ''} ${t.id === selectedId ? 'selected' : ''}">
      <input type="checkbox" class="task-check" aria-label="Mark ${t.title} done" data-action="toggle" data-id="${t.id}" ${t.status === 'done' ? raw('checked') : ''} />
      <a class="task-main" href="#/tasks/${t.id}">
        <span class="task-title">${t.title}</span>
        <span class="task-meta">
          ${t.status === 'open' ? dueChip(t.due_date, t.status, t.due_time) : t.completed_at ? html`<span class="chip">Finished ${fmtDate(t.completed_at.slice(0, 10))}</span>` : html`<span class="chip">${t.status}</span>`}
          ${t.priority === 1 && t.status === 'open' ? html`<span class="chip prio-chip-1">High priority</span>` : ''}
          ${stateChip(t, busy)}
          ${t.file_count ? html`<span class="chip" title="Attached files">${plural(t.file_count, 'file')}</span>` : ''}
          ${t.repeat_text && t.status === 'open' ? html`<span class="chip" title="${repeats(t)}">Repeats</span>` : ''}
          ${t.canvas?.gone && t.status === 'open' ? html`<span class="chip chip-warn">Not in Canvas any more</span>` : ''}
        </span>
      </a>
    </li>`;
}

function readout(label, value, foot = '', tone = '') {
  return html`<div class="readout ${tone}"><div class="readout-label">${label}</div><div class="readout-value">${value}</div>${foot ? html`<div class="readout-foot">${foot}</div>` : ''}</div>`;
}

function sessionItem(s, t) {
  const past = s.end <= nowISO();
  // The due date can move to before a session, above all one that Canvas sets.
  const tooLate = s.status === 'planned' && !past && t.due_date >= todayISO() && (t.due_time ? s.end > `${t.due_date}T${t.due_time}` : s.start.slice(0, 10) > t.due_date);
  return html`
    <li class="session status-${s.status} ${s.source === 'claude' ? 'by-claude' : ''}">
      <a class="session-when" href="#/calendar/week/${s.start.slice(0, 10)}" title="Open the week">
        <span class="session-day">${fmtDate(s.start.slice(0, 10))}</span>
        <span class="session-time">${fmtRange(s)}</span>
      </a>
      <span class="session-notes">${s.notes}</span>
      <span class="session-tags">
        ${s.pinned ? html`<span class="tag" title="You placed or moved this. Claude will leave it alone.">pinned</span>` : ''}
        ${s.source === 'claude' ? html`<span class="tag tag-claude">Claude</span>` : ''}
      </span>
      <span class="session-actions">
        ${s.status === 'planned'
          ? html`${isRunning(s)
              ? html`<button class="btn btn-small" data-action="finish-now" data-id="${s.id}" title="Ends it now and frees the rest of its time">Finish now</button>`
              : html`<button class="btn btn-small" data-action="session-status" data-status="done" data-id="${s.id}">Done</button>`}
                 <button class="btn btn-small btn-ghost" data-action="session-status" data-status="skipped" data-id="${s.id}" title="Frees the time so it can be planned again">Skipped</button>`
          : html`<span class="tag ${s.status === 'done' ? 'tag-ok' : ''}">${s.status}</span>
                 <button class="btn btn-small btn-ghost" data-action="session-status" data-status="planned" data-id="${s.id}">Undo</button>`}
        <button class="btn btn-small btn-ghost" data-action="edit-session" data-id="${s.id}">Edit</button>
      </span>
      ${past && s.status === 'planned' ? html`<span class="session-warn">Did this happen? Mark it done or skipped.</span>` : ''}
      ${tooLate ? html`<span class="session-warn">This is after the task is due.</span>` : ''}
    </li>`;
}

function detail(t, busy) {
  if (!t) return html`<aside class="task-detail card empty-detail"><p class="empty">Pick a task to see its plan, files and sessions.</p></aside>`;
  const state = busy.get(t.id);
  const est = t.effective_estimate_minutes;
  const upcoming = t.sessions.filter((s) => s.status !== 'skipped');
  const skipped = t.sessions.filter((s) => s.status === 'skipped');
  const actual = t.actual_minutes ?? (t.status === 'done' ? t.done_minutes || null : null);
  const readouts = [
    t.estimate_minutes && readout('Your estimate', duration(t.estimate_minutes)),
    t.claude_estimate_minutes && readout("Claude's estimate", duration(t.claude_estimate_minutes), '', 'tone-claude'),
    t.scheduled_minutes && readout('Booked', duration(t.scheduled_minutes), est ? `of ${duration(est)}` : ''),
    actual && readout('Actual', duration(actual)),
  ].filter(Boolean);
  return html`
    <aside class="task-detail card">
      <header class="detail-head">
        <div>
          <h2>${t.title}</h2>
          <div class="task-meta">
            ${dueChip(t.due_date, t.status, t.due_time)}
            ${t.status !== 'open' ? html`<span class="chip">${t.status}</span>` : ''}
            ${t.priority !== 2 ? html`<span class="chip prio-chip-${t.priority}">${PRIORITY[t.priority]}${t.priority === 4 ? '' : ' priority'}</span>` : ''}
            ${t.project_title ? html`<a class="chip chip-project" href="#/projects/${t.project_id}" title="Project">${t.project_title}</a>` : ''}
            ${t.repeat_text && t.status === 'open' ? html`<span class="chip">${repeats(t)}</span>` : ''}
            ${t.canvas?.gone ? html`<span class="chip chip-warn">Not in Canvas any more</span>` : ''}
          </div>
        </div>
        <div class="row gap-s wrap">
          ${t.status === 'open'
            ? html`<button class="btn btn-small" data-action="done" data-id="${t.id}">Mark done</button>`
            : html`<button class="btn btn-small" data-action="reopen" data-id="${t.id}">Reopen</button>`}
          <button class="btn btn-small" data-action="edit" data-id="${t.id}">Edit</button>
          ${t.canvas?.url ? html`<a class="btn btn-small" href="${t.canvas.url}" target="_blank" rel="noopener">Open in Canvas</a>` : ''}
          ${t.status === 'open'
            ? html`<button class="btn btn-small btn-claude" data-action="plan" data-id="${t.id}" ${state ? raw('disabled') : ''}>${t.plan ? 'Re-plan with Claude' : 'Plan with Claude'}</button>`
            : ''}
        </div>
      </header>

      ${state
        ? html`<p class="banner banner-claude">${state === 'running' ? 'Claude is reading this task and planning it now.' : 'Claude will plan this task when it finishes what it is doing.'}
            <button class="link" data-action="open-claude">Watch</button></p>`
        : ''}

      ${readouts.length ? html`<div class="readouts">${readouts}</div>` : ''}
      ${t.estimate_note ? html`<p class="estimate-note"><span class="tag tag-claude">Why</span> ${t.estimate_note}</p>` : ''}

      <h3>Description</h3>
      ${t.description
        ? html`<div class="md">${raw(renderMarkdown(t.description))}</div>`
        : html`<p class="empty">No description yet.</p><button class="btn btn-small" data-action="edit" data-id="${t.id}">Add a description</button>`}

      <h3>Files ${t.files.length ? html`<span class="count">${t.files.length}</span>` : ''}</h3>
      ${t.files.length
        ? html`<ul class="file-list">${t.files.map((f) => html`
            <li class="file ${f.readable_as === 'unsupported' ? 'file-unreadable' : ''}">
              <span class="file-name"><a href="${api.fileUrl(f.id)}" target="_blank" rel="noopener">${f.name}</a></span>
              <span class="file-meta">${fileSize(f.size)}${f.readable_as === 'unsupported' ? ' · Claude cannot read this type' : ''}</span>
              <button class="btn btn-small btn-ghost" data-action="remove-file" data-id="${f.id}" data-name="${f.name}">Remove</button>
            </li>`)}</ul>`
        : ''}
      <div class="drop-zone drop-small" tabindex="0" role="button" aria-label="Attach files"><span>Attach files: drop them here or click</span></div>

      <h3 class="row between">Work plan
        ${t.plan && !editingPlan ? html`<button class="btn btn-small btn-ghost" data-action="edit-plan">Edit plan</button>` : ''}</h3>
      ${editingPlan
        ? html`<form class="plan-edit" data-form="plan">
            <textarea name="plan" rows="12" class="mono">${t.plan}</textarea>
            <div class="row gap-s end"><button type="button" class="btn btn-small" data-action="cancel-plan">Cancel</button><button class="btn btn-small btn-primary">Save plan</button></div>
          </form>`
        : t.plan
          ? html`<div class="md plan">${raw(renderMarkdown(t.plan))}</div>`
          : html`<p class="empty">No plan yet.</p>${t.status === 'open' ? html`<button class="btn btn-small" data-action="edit-plan">Write one yourself</button>` : ''}`}

      <h3 class="row between">Sessions ${upcoming.length ? html`<span class="count">${upcoming.length}</span>` : ''}
        ${t.status === 'open' ? html`<span class="row gap-s">
          <button class="btn btn-small" data-action="find-time" data-id="${t.id}" title="Proposes sessions in your free hours">Find time</button>
          <button class="btn btn-small" data-action="add-session" data-id="${t.id}">+ Add a session</button></span>` : ''}</h3>
      ${upcoming.length ? html`<ul class="session-list">${upcoming.map((s) => sessionItem(s, t))}</ul>` : html`<p class="empty">Nothing on the calendar for this task.</p>`}
      ${skipped.length ? html`<details><summary>${plural(skipped.length, 'skipped session')}</summary><ul class="session-list">${skipped.map((s) => sessionItem(s, t))}</ul></details>` : ''}
    </aside>`;
}

export async function render(root, { params, rerender }) {
  const selectedId = params[0] ? Number(params[0]) : null;
  const [open, done, selected] = await Promise.all([
    api.get('/api/tasks', { status: 'open' }),
    filter === 'done' ? api.get('/api/tasks', { status: 'done', limit: DONE_SHOWN + 1 }) : Promise.resolve([]),
    selectedId ? api.get(`/api/tasks/${selectedId}`).catch(() => null) : Promise.resolve(null),
  ]);
  const busy = busyTaskIds();
  const unplanned = open.filter((t) => !isScheduled(t));
  if (!selected) editingPlan = false;
  const counts = { open: open.length, unplanned: unplanned.length };
  const shown = filter === 'done' ? done : filter === 'unplanned' ? unplanned : open;
  const hasClaudeSessions = open.some((t) => t.claude_sessions > 0);

  let body;
  if (filter === 'done') {
    body = done.length
      ? html`<ul class="task-list">${done.slice(0, DONE_SHOWN).map((t) => taskRow(t, selectedId, busy))}</ul>
          ${done.length > DONE_SHOWN ? html`<p class="muted small">Showing the latest ${DONE_SHOWN}. Search finds the older ones.</p>` : ''}`
      : html`<p class="empty">No finished tasks yet.</p>`;
  } else if (!shown.length) {
    body = filter === 'unplanned'
      ? html`<p class="empty">Every open task has time booked.</p>`
      : html`<div class="empty-state"><p>No open tasks.</p>
          <p class="muted">Type a title above. Add a due date and how long you think it takes, then book time for it on the calendar.</p></div>`;
  } else {
    body = groupsOf(shown).map(([name, ts]) => {
      // A semester of due dates would push everything under it off the page.
      const long = name === 'Later' && ts.length > LATER_SHOWN + 3;
      const part = long && !allLater ? ts.filter((t, i) => i < LATER_SHOWN || t.id === selectedId) : ts;
      return html`
      <section class="task-section">
        <h2 class="${name === 'Overdue' ? 'text-danger' : ''}">${name} <span class="count">${ts.length}</span></h2>
        <ul class="task-list">${part.map((t) => taskRow(t, selectedId, busy))}</ul>
        ${long ? html`<button class="btn btn-small btn-ghost" data-action="all-later">${allLater ? 'Show fewer' : `Show ${ts.length - part.length} more`}</button>` : ''}
      </section>`;
    });
  }

  root.innerHTML = String(html`
    <header class="page-head">
      <h1>Tasks</h1>
      <button class="btn btn-claude" data-action="plan-week" title="Claude plans every open task together, so tasks that compete for the same days are weighed against each other">Plan my week with Claude</button>
    </header>

    <div class="tasks-layout">
      <div class="tasks-col">
        <form class="quick-add" data-form="quick-add" autocomplete="off">
          <input name="title" class="grow" placeholder="Add a task" maxlength="200" aria-label="New task title" />
          <button class="btn btn-primary">Add</button>
        </form>
        <div class="seg-links" role="group" aria-label="Show">
          ${FILTERS.map(([id, label]) => html`<button type="button" data-action="filter" data-filter="${id}" aria-pressed="${String(filter === id)}">${label}${counts[id] ? html` <span class="count">${counts[id]}</span>` : ''}</button>`)}
        </div>
        ${body}
        ${hasClaudeSessions
          ? html`<details class="claude-tools"><summary>More Claude tools</summary><div class="row gap-s wrap small-actions">
              <button class="btn btn-small btn-ghost-danger" data-action="clear-claude">Remove Claude's upcoming sessions</button>
            </div></details>`
          : ''}
      </div>
      ${detail(selected, busy)}
    </div>`);

  root.querySelector('[data-form=quick-add]').addEventListener('submit', (e) => {
    e.preventDefault();
    const title = String(new FormData(e.target).get('title')).trim();
    openTaskDialog({ defaults: { title }, onSaved: (t) => (t ? (location.hash = `#/tasks/${t.id}`) : rerender()) });
  });

  const zone = root.querySelector('.task-detail .drop-zone');
  if (zone && selected) {
    bindDropZone(zone, async (files) => {
      for (const f of files) {
        try {
          await api.upload(`/api/tasks/${selected.id}/files`, f);
        } catch (err) {
          toastError(new Error(`${f.name}: ${err.message}`));
        }
      }
      rerender();
    });
  }

  root.querySelector('[data-form=plan]')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      await api.patch(`/api/tasks/${selected.id}`, { plan: new FormData(e.target).get('plan') });
      editingPlan = false;
      toast('Plan saved');
      rerender();
    } catch (err) {
      toastError(err);
    }
  });

  const find = (id) => [...open, ...done, selected].find((t) => t && String(t.id) === String(id));
  const goTo = (t) => {
    if (!t) location.hash = '#/tasks';
    else if (location.hash === `#/tasks/${t.id}`) rerender();
    else location.hash = `#/tasks/${t.id}`;
  };

  onActions(root, {
    filter: (el) => {
      filter = el.dataset.filter;
      rerender();
    },
    'all-later': () => {
      allLater = !allLater;
      rerender();
    },
    edit: (el) => openTaskDialog({ id: el.dataset.id, onSaved: goTo }),
    toggle: async (el) => {
      const t = find(el.dataset.id);
      if (el.checked) await openDoneDialog(t, { onSaved: () => rerender() });
      else {
        await api.patch(`/api/tasks/${t.id}`, { status: 'open' });
        rerender();
      }
    },
    done: (el) => openDoneDialog(find(el.dataset.id), { onSaved: () => rerender() }),
    reopen: async (el) => {
      await api.patch(`/api/tasks/${el.dataset.id}`, { status: 'open' });
      rerender();
    },
    plan: async (el) => {
      await planTask(Number(el.dataset.id));
      rerender();
    },
    'open-claude': () => openAssistant(),
    'plan-week': () => openAssistant({ action: 'plan_week' }),
    'edit-plan': () => {
      editingPlan = true;
      rerender();
    },
    'cancel-plan': () => {
      editingPlan = false;
      rerender();
    },
    'remove-file': async (el) => {
      if (!(await confirmDialog(`Remove ${el.dataset.name}? The copy Compass keeps is deleted.`, { confirmLabel: 'Remove' }))) return;
      await api.del(`/api/files/${el.dataset.id}`);
      rerender();
    },
    'session-status': (el) => markSession({ id: el.dataset.id, status: el.dataset.status, title: selected.title }, rerender),
    'finish-now': (el) => finishSession(el.dataset.id, rerender),
    'find-time': (el) => openFindTime(el.dataset.id, { onSaved: rerender }),
    'edit-session': async (el) => {
      const s = selected.sessions.find((x) => String(x.id) === el.dataset.id);
      const day = s.start.slice(0, 10);
      const block = (await api.get('/api/blocks', { start: day, end: day })).find((b) => b.id === s.id);
      if (block) openBlockDialog({ block, onSaved: rerender });
    },
    'add-session': (el) => openBlockDialog({ kind: 'task', taskId: Number(el.dataset.id), date: todayISO(), onSaved: rerender }),
    'clear-claude': async () => {
      if (!(await confirmDialog('Remove every upcoming session Claude planned? Pinned and finished sessions, your own sessions and events stay.', { confirmLabel: 'Remove' }))) return;
      const today = todayISO();
      const res = await api.post('/api/blocks/clear', { start_date: today, end_date: addDays(today, 120), only_claude: true });
      toast(`Removed ${plural(res.removed.length, 'session')}`);
      rerender();
    },
  });
}

export function leave() {
  editingPlan = false;
}
