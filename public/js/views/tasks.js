import { api } from '../api.js';
import { openAssistant } from '../assistant.js';
import { openTaskDialog } from '../dialogs.js';
import {
  addDays, confirmDialog, copyText, dueChip, duration, fmtDate, fmtTime, html, onActions, option, PRIORITY, progressBar, toast, todayISO,
} from '../ui.js';

const PLAN_PROMPT = 'Use Planager to plan my unscheduled tasks for the next 7 days. Build a plan of attack for each one and schedule the work sessions.';
let showDone = false;

function taskRow(t) {
  const scheduledFrac = t.estimate_minutes ? t.scheduled_minutes / t.estimate_minutes : 0;
  return html`
    <li class="task-row prio-${t.priority} ${t.status !== 'open' ? 'is-closed' : ''}">
      <input type="checkbox" class="task-check" aria-label="Mark done" data-action="toggle" data-id="${t.id}" ${t.status === 'done' ? 'checked' : ''} />
      <button class="task-main" data-action="edit" data-id="${t.id}">
        <span class="task-title">${t.title}${t.plan ? html` <span class="badge badge-claude" title="Has a plan of attack">plan</span>` : ''}</span>
        <span class="task-meta">
          ${dueChip(t.due_date, t.status)}
          ${t.priority !== 2 ? html`<span class="chip prio-chip-${t.priority}">${PRIORITY[t.priority]}</span>` : ''}
          ${t.goal_title ? html`<span class="chip chip-goal">◎ ${t.goal_title}</span>` : ''}
          ${t.estimate_minutes ? html`<span class="chip">${duration(t.estimate_minutes)}</span>` : t.status === 'open' ? html`<span class="chip chip-muted">no estimate</span>` : ''}
          ${t.next_session ? html`<span class="chip chip-session">Next: ${fmtDate(t.next_session.slice(0, 10))} ${fmtTime(t.next_session)}</span>` : ''}
          ${t.unconfirmed_sessions ? html`<span class="chip chip-warn">${t.unconfirmed_sessions} past session${t.unconfirmed_sessions > 1 ? 's' : ''} to confirm</span>` : ''}
        </span>
      </button>
      ${t.status === 'open' && t.estimate_minutes
        ? html`<div class="task-progress" title="${duration(t.scheduled_minutes) || '0m'} of ${duration(t.estimate_minutes)} scheduled">
            ${progressBar(scheduledFrac, { tone: 'session' })}<small>${duration(t.scheduled_minutes) || '0m'} / ${duration(t.estimate_minutes)}</small></div>`
        : html`<div class="task-progress"></div>`}
    </li>`;
}

function section(title, list, { hint = '', empty = '' } = {}) {
  return html`
    <section class="task-section">
      <h2>${title} <span class="count">${list.length}</span></h2>
      ${hint ? html`<p class="muted small">${hint}</p>` : ''}
      ${list.length ? html`<ul class="task-list">${list.map(taskRow)}</ul>` : html`<p class="empty">${empty}</p>`}
    </section>`;
}

export async function render(root, { rerender }) {
  const [open, done, goals] = await Promise.all([
    api.get('/api/tasks', { status: 'open' }),
    showDone ? api.get('/api/tasks', { status: 'done' }) : Promise.resolve(null),
    api.get('/api/goals', { status: 'active' }),
  ]);
  const needs = open.filter((t) => t.needs_scheduling);
  const scheduled = open.filter((t) => !t.needs_scheduling);
  const noEstimate = needs.filter((t) => !t.estimate_minutes).length;

  root.innerHTML = String(html`
    <header class="page-head"><h1>Tasks</h1></header>

    <form class="quick-add card" data-form="quick-add" autocomplete="off">
      <input name="title" class="grow" placeholder="Add a task… (due date and estimate are optional)" maxlength="200" required aria-label="Task title" />
      <input type="date" name="due_date" aria-label="Due date" title="Due date (optional)" />
      <select name="estimate_minutes" aria-label="Estimate" title="How long will it take?">
        ${option('', 'Estimate?', '')}
        ${[15, 30, 45, 60, 90, 120, 180, 240, 360, 480, 720].map((m) => option(m, duration(m), ''))}
      </select>
      <select name="priority" aria-label="Priority">${[1, 2, 3, 4].map((p) => option(p, PRIORITY[p], 2))}</select>
      ${goals.length ? html`<select name="goal_id" aria-label="Goal">${option('', 'No goal', '')}${goals.map((g) => option(g.id, g.title, ''))}</select>` : ''}
      <button class="btn btn-primary" type="submit">Add</button>
    </form>

    <section class="claude-card card">
      <div>
        <h2>Plan with Claude</h2>
        <p>${needs.length
          ? html`<strong>${needs.length}</strong> task${needs.length === 1 ? '' : 's'} need${needs.length === 1 ? 's' : ''} time on the calendar${noEstimate ? html` (${noEstimate} without an estimate, which Claude will propose)` : ''}.`
          : 'Everything open has time on the calendar.'}
          Claude builds a plan of attack for each task and books work sessions into your free time. Sessions appear on the calendar as it writes them.</p>
      </div>
      <div class="claude-actions">
        <button class="btn btn-claude" data-action="plan-week">✦ Plan my week with Claude</button>
        <button class="btn btn-small btn-ghost" data-action="copy-prompt" title="For pasting into a Claude Desktop chat">Copy request for Claude Desktop</button>
        <button class="btn btn-small btn-ghost" data-action="clear-claude" title="Remove every future session Claude planned that you haven't completed">Undo Claude's upcoming sessions</button>
      </div>
    </section>

    ${section('Needs scheduling', needs, { empty: 'Nothing waiting. Add a task above.' })}
    ${section('On the calendar', scheduled, { hint: 'Fully scheduled, or in progress with sessions coming up.', empty: 'No scheduled tasks yet.' })}
    <section class="task-section">
      <button class="link" data-action="toggle-done">${showDone ? 'Hide' : 'Show'} completed tasks</button>
      ${done ? (done.length ? html`<ul class="task-list">${done.slice(0, 100).map(taskRow)}</ul>` : html`<p class="empty">No completed tasks yet.</p>`) : ''}
    </section>`);

  root.querySelector('[data-form=quick-add]').addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = new FormData(e.target);
    try {
      await api.post('/api/tasks', {
        title: f.get('title'),
        due_date: f.get('due_date') || null,
        estimate_minutes: f.get('estimate_minutes') ? Number(f.get('estimate_minutes')) : null,
        priority: Number(f.get('priority')),
        goal_id: f.get('goal_id') ? Number(f.get('goal_id')) : null,
      });
      toast('Task added');
      await rerender();
      document.querySelector('[data-form=quick-add] [name=title]')?.focus();
    } catch (err) {
      toast(err.message, { tone: 'danger' });
    }
  });

  onActions(root, {
    toggle: async (el) => {
      await api.patch(`/api/tasks/${el.dataset.id}`, { status: el.checked ? 'done' : 'open' });
      if (el.checked) toast('Done. Future sessions for it were cleared.');
      rerender();
    },
    edit: (el) => openTaskDialog({ id: el.dataset.id, onSaved: rerender }),
    'plan-week': () => openAssistant({ action: 'plan_week' }),
    'copy-prompt': () => copyText(PLAN_PROMPT),
    'clear-claude': async () => {
      if (!(await confirmDialog("Remove all upcoming sessions Claude planned? Completed sessions, your own sessions, and events stay.", { confirmLabel: 'Remove' }))) return;
      const today = todayISO();
      const { removed } = await api.post('/api/blocks/clear', { start_date: today, end_date: addDays(today, 120), only_claude: true });
      toast(`Removed ${removed.length} session${removed.length === 1 ? '' : 's'}`);
      rerender();
    },
    'toggle-done': () => {
      showDone = !showDone;
      rerender();
    },
  });
}
