// Dialogs shared by several views: editing tasks and calendar blocks.

import { api } from './api.js';
import { confirmDialog, fmtDate, fmtRange, html, openDialog, option, PRIORITY, raw, toast } from './ui.js';

const blankToNull = (v) => (v === '' || v === undefined ? null : v);

export async function openTaskDialog({ id = null, defaults = {}, onSaved } = {}) {
  const [task, goals] = await Promise.all([
    id ? api.get(`/api/tasks/${id}`) : Promise.resolve({ priority: 2, ...defaults }),
    api.get('/api/goals', { status: 'active' }),
  ]);
  const sessions = task.sessions ?? [];
  const body = html`
    <label>Title<input name="title" required maxlength="200" value="${task.title ?? ''}" /></label>
    <div class="grid-3">
      <label>Due date <small>(optional)</small><input type="date" name="due_date" value="${task.due_date ?? ''}" /></label>
      <label>Estimate <small>(minutes)</small><input type="number" name="estimate_minutes" min="5" step="5" value="${task.estimate_minutes ?? ''}" placeholder="Unknown" /></label>
      <label>Priority<select name="priority">${[1, 2, 3, 4].map((p) => option(p, PRIORITY[p], task.priority))}</select></label>
    </div>
    <div class="grid-2">
      <label>Goal<select name="goal_id">${option('', 'None', task.goal_id)}${goals.map((g) => option(g.id, g.title, task.goal_id))}</select></label>
      ${id ? html`<label>Status<select name="status">${['open', 'done', 'dropped'].map((s) => option(s, s[0].toUpperCase() + s.slice(1), task.status))}</select></label>` : ''}
    </div>
    <label>Notes<textarea name="notes" rows="3">${task.notes ?? ''}</textarea></label>
    <label>Plan of attack <small>(Claude fills this in when it plans. Edit freely.)</small>
      <textarea name="plan" rows="${task.plan ? 7 : 3}" class="mono">${task.plan ?? ''}</textarea></label>
    ${sessions.length
      ? html`<div class="field-label">Sessions</div>
          <ul class="session-list">${sessions.map(
            (s) => html`<li class="status-${s.status}">
              <span>${fmtDate(s.start.slice(0, 10))} · ${fmtRange(s)}</span>
              <span class="muted">${s.notes}</span>
              <span class="badge ${s.source === 'claude' ? 'badge-claude' : ''}">${s.status}${s.source === 'claude' ? ' · Claude' : ''}</span>
            </li>`,
          )}</ul>`
      : ''}
  `;
  openDialog({
    title: id ? 'Edit task' : 'New task',
    body,
    wide: true,
    extraActions: id ? html`<button type="button" class="btn btn-ghost-danger" data-delete>Delete</button>` : '',
    onSubmit: async (v) => {
      const payload = {
        title: v.title,
        notes: v.notes,
        plan: v.plan,
        due_date: blankToNull(v.due_date),
        estimate_minutes: blankToNull(v.estimate_minutes) && Number(v.estimate_minutes),
        priority: Number(v.priority),
        goal_id: blankToNull(v.goal_id) && Number(v.goal_id),
      };
      if (id) payload.status = v.status;
      const saved = id ? await api.patch(`/api/tasks/${id}`, payload) : await api.post('/api/tasks', payload);
      toast(id ? 'Task saved' : 'Task added');
      onSaved?.(saved);
    },
    onOpen: (dlg, close) => {
      dlg.querySelector('[data-delete]')?.addEventListener('click', async () => {
        if (!(await confirmDialog(`Delete "${task.title}" and its sessions?`))) return;
        await api.del(`/api/tasks/${id}`);
        close();
        toast('Task deleted');
        onSaved?.(null);
      });
    },
  });
}

export async function openBlockDialog({ block = null, date, kind = 'event', taskId = null, onSaved } = {}) {
  const tasks = await api.get('/api/tasks', { status: 'open' });
  const b = block ?? { kind, task_id: taskId, start: `${date}T18:00`, end: `${date}T19:00`, title: '', notes: '' };
  const body = html`
    <div class="segmented" role="radiogroup">
      <label><input type="radio" name="kind" value="event" ${b.kind === 'event' ? raw('checked') : ''} ${block ? raw('disabled') : ''} />Event</label>
      <label><input type="radio" name="kind" value="task" ${b.kind === 'task' ? raw('checked') : ''} ${block ? raw('disabled') : ''} />Work session</label>
    </div>
    <label data-for="task">Task<select name="task_id">${option('', 'No task (standalone block)', b.task_id)}${tasks.map((t) => option(t.id, t.title, b.task_id))}</select></label>
    <label>Title <small data-for="task">(optional for a task session)</small><input name="title" maxlength="200" value="${b.title}" /></label>
    <div class="grid-3">
      <label>Date<input type="date" name="date" required value="${b.start.slice(0, 10)}" /></label>
      <label>Start<input type="time" name="start" required value="${b.start.slice(11, 16)}" /></label>
      <label>End<input type="time" name="end" required value="${b.end.slice(11, 16)}" /></label>
    </div>
    ${block ? html`<label>Status<select name="status">${['planned', 'done', 'skipped'].map((s) => option(s, s[0].toUpperCase() + s.slice(1), b.status))}</select></label>` : ''}
    <label>Notes<textarea name="notes" rows="3">${b.notes}</textarea></label>
    ${block?.source === 'claude' ? html`<p class="muted small">Scheduled by Claude.</p>` : ''}
  `;
  openDialog({
    title: block ? (b.kind === 'event' ? 'Edit event' : 'Edit session') : 'Add to calendar',
    body,
    extraActions: block ? html`<button type="button" class="btn btn-ghost-danger" data-delete>Delete</button>` : '',
    onSubmit: async (v) => {
      const k = block ? block.kind : v.kind;
      let end = `${v.date}T${v.end}`;
      if (v.end <= v.start) {
        // Ends after midnight.
        const d = new Date(`${v.date}T00:00`);
        d.setDate(d.getDate() + 1);
        end = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}T${v.end}`;
      }
      const payload = { title: v.title, start: `${v.date}T${v.start}`, end, notes: v.notes };
      if (block) {
        if (v.status) payload.status = v.status;
        if (!payload.title) delete payload.title;
        await api.patch(`/api/blocks/${block.id}`, payload);
      } else {
        await api.post('/api/blocks', { ...payload, kind: k, task_id: k === 'task' ? blankToNull(v.task_id) : null });
      }
      toast(block ? 'Saved' : 'Added to calendar');
      onSaved?.();
    },
    onOpen: (dlg, close) => {
      const sync = () => {
        const k = block ? block.kind : dlg.querySelector('[name=kind]:checked').value;
        dlg.querySelectorAll('[data-for=task]').forEach((el) => (el.hidden = k !== 'task'));
      };
      dlg.querySelectorAll('[name=kind]').forEach((r) => r.addEventListener('change', sync));
      sync();
      dlg.querySelector('[data-delete]')?.addEventListener('click', async () => {
        await api.del(`/api/blocks/${block.id}`);
        close();
        toast('Removed');
        onSaved?.();
      });
    },
  });
}
