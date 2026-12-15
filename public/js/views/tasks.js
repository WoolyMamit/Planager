// Tasks: a list on the left, the selected task's plan on the right.
// The flow: define a task (description, files, due date, your estimate), let
// Claude plan it, then adjust the sessions it booked on the week view.

import { api } from '../api.js';
import { busyTaskIds, openAssistant, planTask } from '../assistant.js';
import { openBlockDialog, openDoneDialog, openTaskDialog } from '../dialogs.js';
import { renderMarkdown } from '../markdown.js';
import {
  addDays, bindDropZone, confirmDialog, copyText, dueChip, duration, fileSize, fmtDate, fmtRange, html, onActions,
  plural, PRIORITY, progressBar, raw, toast, toastError, todayISO,
} from '../ui.js';

const DESKTOP_PROMPT = 'Use Planager to plan my unscheduled tasks for the next 7 days. Build a work plan for each one and schedule the sessions.';
let showDone = false;
let editingPlan = false;

function estimateChip(t) {
  if (t.claude_estimate_minutes) return html`<span class="chip chip-claude" title="Claude's estimate">${duration(t.claude_estimate_minutes)}</span>`;
  if (t.estimate_minutes) return html`<span class="chip">${duration(t.estimate_minutes)}</span>`;
  return t.status === 'open' ? html`<span class="chip chip-muted">no estimate</span>` : '';
}

function taskRow(t, selectedId, busy) {
  const est = t.effective_estimate_minutes;
  const state = busy.get(t.id);
  return html`
    <li class="task-row prio-${t.priority} ${t.status !== 'open' ? 'is-closed' : ''} ${t.id === selectedId ? 'selected' : ''}">
      <input type="checkbox" class="task-check" aria-label="Mark ${t.title} done" data-action="toggle" data-id="${t.id}" ${t.status === 'done' ? raw('checked') : ''} />
      <a class="task-main" href="#/tasks/${t.id}">
        <span class="task-title">${t.title}</span>
        <span class="task-meta">
          ${state ? html`<span class="chip chip-claude blink">${state === 'running' ? 'Claude is planning' : 'Waiting for Claude'}</span>` : ''}
          ${dueChip(t.due_date, t.status)}
          ${t.priority !== 2 ? html`<span class="chip prio-chip-${t.priority}">${PRIORITY[t.priority]}</span>` : ''}
          ${estimateChip(t)}
          ${t.status === 'open' && (t.plan || t.scheduled_minutes) && t.remaining_minutes > 0 ? html`<span class="chip chip-warn" title="Estimated work not yet on the calendar">${duration(t.remaining_minutes)} unscheduled</span>` : ''}
          ${t.file_count ? html`<span class="chip" title="Attached files">${plural(t.file_count, 'file')}</span>` : ''}
          ${t.unconfirmed_sessions ? html`<span class="chip chip-warn">${plural(t.unconfirmed_sessions, 'past session')} to confirm</span>` : ''}
        </span>
      </a>
      <div class="task-progress" title="${est ? `${duration(t.scheduled_minutes) || '0m'} of ${duration(est)} on the calendar` : ''}">
        ${t.status === 'open' && est ? progressBar(t.scheduled_minutes / est, { tone: 'session' }) : ''}
      </div>
    </li>`;
}

function section(title, list, selectedId, busy, { empty = '' } = {}) {
  return html`
    <section class="task-section">
      <h2>${title} <span class="count">${list.length}</span></h2>
      ${list.length ? html`<ul class="task-list">${list.map((t) => taskRow(t, selectedId, busy))}</ul>` : html`<p class="empty">${empty}</p>`}
    </section>`;
}

function readout(label, value, foot = '', tone = '') {
  return html`<div class="readout ${tone}"><div class="readout-label">${label}</div><div class="readout-value">${value || '--'}</div>${foot ? html`<div class="readout-foot">${foot}</div>` : ''}</div>`;
}

function sessionItem(s) {
  const past = s.end < `${todayISO()}T00:00`;
  return html`
    <li class="session status-${s.status} ${s.source === 'claude' ? 'by-claude' : ''}">
      <a class="session-when" href="#/week/${s.start.slice(0, 10)}" title="Open on the week view">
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
          ? html`<button class="icon-btn" title="Mark done" data-action="session-status" data-status="done" data-id="${s.id}">✓</button>
                 <button class="icon-btn" title="Skipped (frees the time to replan)" data-action="session-status" data-status="skipped" data-id="${s.id}">↷</button>`
          : html`<span class="tag">${s.status}</span>
                 <button class="icon-btn" title="Back to planned" data-action="session-status" data-status="planned" data-id="${s.id}">↺</button>`}
        <button class="icon-btn" title="Edit" data-action="edit-session" data-id="${s.id}">✎</button>
      </span>
      ${past && s.status === 'planned' ? html`<span class="session-warn">Did this happen? Mark it done or skipped.</span>` : ''}
    </li>`;
}

function detail(t, busy) {
  if (!t) {
    return html`
      <aside class="task-detail card empty-detail">
        <h2>How this works</h2>
        <ol class="steps">
          <li><strong>Define the task.</strong> Describe what done looks like, attach anything useful, and give a due date. Your own time estimate is optional.</li>
          <li><strong>Claude plans it.</strong> It reads the description and files, checks your other tasks and your fixed schedule, estimates the effort from your track record, and writes a step-by-step plan.</li>
          <li><strong>Sessions land on the calendar.</strong> Drag them on the week view to move or resize them. Anything you move is pinned, so Claude will not shuffle it later.</li>
          <li><strong>Mark it done with the real time.</strong> Claude uses it to estimate the next one better.</li>
        </ol>
        <button class="btn btn-primary" data-action="new">+ New task</button>
      </aside>`;
  }
  const state = busy.get(t.id);
  const est = t.effective_estimate_minutes;
  const upcoming = t.sessions.filter((s) => s.status !== 'skipped');
  const skipped = t.sessions.filter((s) => s.status === 'skipped');
  return html`
    <aside class="task-detail card">
      <header class="detail-head">
        <div>
          <h2>${t.title}</h2>
          <div class="task-meta">
            ${dueChip(t.due_date, t.status)}
            ${t.status !== 'open' ? html`<span class="chip">${t.status}</span>` : ''}
            <span class="chip prio-chip-${t.priority}">${PRIORITY[t.priority]} priority</span>
            ${t.goal_title ? html`<a class="chip chip-goal" href="#/goals/${t.goal_id}">${t.goal_title}</a>` : ''}
          </div>
        </div>
        <div class="row gap-s wrap">
          <button class="btn btn-small" data-action="edit" data-id="${t.id}">Edit</button>
          ${t.status === 'open'
            ? html`<button class="btn btn-small btn-claude" data-action="plan" data-id="${t.id}" ${state ? raw('disabled') : ''}>${t.plan ? 'Re-plan with Claude' : 'Plan with Claude'}</button>
                   <button class="btn btn-small" data-action="done" data-id="${t.id}">Mark done</button>`
            : html`<button class="btn btn-small" data-action="reopen" data-id="${t.id}">Reopen</button>`}
        </div>
      </header>

      ${state
        ? html`<p class="banner banner-claude">${state === 'running' ? 'Claude is reading this task and planning it now.' : 'Claude will plan this task when it finishes what it is doing.'}
            <button class="link" data-action="open-claude">Watch</button></p>`
        : ''}

      <div class="readouts">
        ${readout('Your estimate', duration(t.estimate_minutes))}
        ${readout("Claude's estimate", duration(t.claude_estimate_minutes), '', 'tone-claude')}
        ${readout('On calendar', duration(t.scheduled_minutes) || '0m', est ? `of ${duration(est)}` : '')}
        ${readout('Actual', duration(t.actual_minutes ?? (t.status === 'done' ? t.done_minutes || null : null)), t.status === 'done' ? '' : 'enter when done')}
      </div>
      ${t.estimate_note ? html`<p class="estimate-note"><span class="tag tag-claude">Why</span> ${t.estimate_note}</p>` : ''}

      <h3>Description</h3>
      ${t.description ? html`<div class="md">${raw(renderMarkdown(t.description))}</div>` : html`<p class="empty">No description. Claude plans better with one: <button class="link" data-action="edit" data-id="${t.id}">add it</button>.</p>`}

      <h3>Files <span class="count">${t.files.length}</span></h3>
      ${t.files.length
        ? html`<ul class="file-list">${t.files.map((f) => html`
            <li class="file ${f.readable_as === 'unsupported' ? 'file-unreadable' : ''}">
              <span class="file-name"><a href="${api.fileUrl(f.id)}" target="_blank" rel="noopener">${f.name}</a></span>
              <span class="file-meta">${fileSize(f.size)}${f.readable_as === 'unsupported' ? ' · Claude cannot read this type' : ''}</span>
              <button class="icon-btn" data-action="remove-file" data-id="${f.id}" data-name="${f.name}" aria-label="Remove ${f.name}">✕</button>
            </li>`)}</ul>`
        : ''}
      <div class="drop-zone drop-small" tabindex="0" role="button" aria-label="Attach files"><span>Drop files or click to attach</span></div>

      <h3 class="row between">Work plan
        ${t.plan && !editingPlan ? html`<button class="link small" data-action="edit-plan">Edit</button>` : ''}
        ${!t.plan && !editingPlan ? html`<button class="link small" data-action="edit-plan">Write one</button>` : ''}</h3>
      ${editingPlan
        ? html`<form class="plan-edit" data-form="plan">
            <textarea name="plan" rows="12" class="mono">${t.plan}</textarea>
            <div class="row gap-s end"><button type="button" class="btn btn-small" data-action="cancel-plan">Cancel</button><button class="btn btn-small btn-primary">Save plan</button></div>
          </form>`
        : t.plan
          ? html`<div class="md plan">${raw(renderMarkdown(t.plan))}</div>`
          : html`<p class="empty">${t.status === 'open' ? 'No plan yet. Press Plan with Claude, or write your own.' : 'No plan was written.'}</p>`}

      <h3 class="row between">Sessions <span class="count">${upcoming.length}</span>
        <button class="link small" data-action="add-session" data-id="${t.id}">+ Add one</button></h3>
      ${upcoming.length ? html`<ul class="session-list">${upcoming.map(sessionItem)}</ul>` : html`<p class="empty">Nothing on the calendar for this task.</p>`}
      ${skipped.length ? html`<details><summary>${plural(skipped.length, 'skipped session')}</summary><ul class="session-list">${skipped.map(sessionItem)}</ul></details>` : ''}
    </aside>`;
}

export async function render(root, { params, rerender }) {
  const selectedId = params[0] ? Number(params[0]) : null;
  const [open, done, selected] = await Promise.all([
    api.get('/api/tasks', { status: 'open' }),
    showDone ? api.get('/api/tasks', { status: 'done' }) : Promise.resolve(null),
    selectedId ? api.get(`/api/tasks/${selectedId}`).catch(() => null) : Promise.resolve(null),
  ]);
  const busy = busyTaskIds();
  // Planned means Claude (or you) wrote a plan or booked time. A planned task
  // can still be short of time: its row says how much.
  const isPlanned = (t) => !!t.plan || t.scheduled_minutes > 0 || !t.needs_scheduling;
  const unplanned = open.filter((t) => !isPlanned(t));
  const planned = open.filter(isPlanned);
  if (!selected) editingPlan = false;

  root.innerHTML = String(html`
    <header class="page-head">
      <h1>Tasks</h1>
      <div class="row gap-s wrap">
        <button class="btn btn-primary" data-action="new">+ New task</button>
        <button class="btn btn-claude" data-action="plan-week" title="Plan every open task together. Better than one at a time when several compete for the same days.">Plan my week</button>
      </div>
    </header>

    <div class="tasks-layout">
      <div class="tasks-col">
        <form class="quick-add" data-form="quick-add" autocomplete="off">
          <input name="title" class="grow" placeholder="New task title, then Enter to describe it" maxlength="200" aria-label="New task title" />
        </form>
        ${section('Not planned yet', unplanned, selectedId, busy, { empty: 'Every open task has a plan.' })}
        ${section('Planned', planned, selectedId, busy, { empty: 'No planned tasks yet.' })}
        <section class="task-section">
          <button class="link" data-action="toggle-done">${showDone ? 'Hide' : 'Show'} finished tasks</button>
          ${done ? (done.length ? html`<ul class="task-list">${done.slice(0, 100).map((t) => taskRow(t, selectedId, busy))}</ul>` : html`<p class="empty">No finished tasks yet.</p>`) : ''}
        </section>
        <div class="row gap-s wrap small-actions">
          <button class="link small" data-action="copy-prompt" title="For pasting into a Claude Desktop chat">Copy a planning request for Claude Desktop</button>
          <button class="link small" data-action="clear-claude" title="Remove every upcoming session Claude planned that you have not pinned or finished">Remove Claude's upcoming sessions</button>
        </div>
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

  const find = (id) => [...open, ...(done ?? []), selected].find((t) => t && String(t.id) === String(id));
  const goTo = (t) => {
    if (!t) location.hash = '#/tasks';
    else if (location.hash === `#/tasks/${t.id}`) rerender();
    else location.hash = `#/tasks/${t.id}`;
  };

  onActions(root, {
    new: () => openTaskDialog({ onSaved: goTo }),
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
      if (!(await confirmDialog(`Remove ${el.dataset.name}? The copy Planager keeps is deleted.`, { confirmLabel: 'Remove' }))) return;
      await api.del(`/api/files/${el.dataset.id}`);
      rerender();
    },
    'session-status': async (el) => {
      await api.patch(`/api/blocks/${el.dataset.id}`, { status: el.dataset.status });
      rerender();
    },
    'edit-session': async (el) => {
      const s = selected.sessions.find((x) => String(x.id) === el.dataset.id);
      const day = s.start.slice(0, 10);
      const block = (await api.get('/api/blocks', { start: day, end: day })).find((b) => b.id === s.id);
      if (block) openBlockDialog({ block, onSaved: rerender });
    },
    'add-session': (el) => openBlockDialog({ kind: 'task', taskId: Number(el.dataset.id), date: todayISO(), onSaved: rerender }),
    'copy-prompt': () => copyText(DESKTOP_PROMPT),
    'clear-claude': async () => {
      if (!(await confirmDialog('Remove every upcoming session Claude planned? Pinned and finished sessions, your own sessions and events stay.', { confirmLabel: 'Remove' }))) return;
      const today = todayISO();
      const res = await api.post('/api/blocks/clear', { start_date: today, end_date: addDays(today, 120), only_claude: true });
      toast(`Removed ${plural(res.removed.length, 'session')}`);
      rerender();
    },
    'toggle-done': () => {
      showDone = !showDone;
      rerender();
    },
  });
}

export function leave() {
  editingPlan = false;
}
