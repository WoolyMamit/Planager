import { api } from '../api.js';
import { openTaskDialog } from '../dialogs.js';
import { confirmDialog, fmtDate, html, onActions, openDialog, progressBar, raw, relativeDistance, toast } from '../ui.js';

const fmtNum = (n) => (Number.isInteger(n) ? n.toLocaleString() : n.toLocaleString(undefined, { maximumFractionDigits: 2 }));

function goalForm(g = {}) {
  return html`
    <label>Goal<input name="title" required maxlength="200" value="${g.title ?? ''}" placeholder="e.g. Run a half marathon" /></label>
    <label>Why it matters / notes<textarea name="description" rows="2">${g.description ?? ''}</textarea></label>
    <div class="segmented" role="radiogroup">
      <label><input type="radio" name="kind" value="tasks" ${(g.kind ?? 'tasks') === 'tasks' ? raw('checked') : ''} />Track by linked tasks</label>
      <label><input type="radio" name="kind" value="numeric" ${g.kind === 'numeric' ? raw('checked') : ''} />Track a number</label>
    </div>
    <div class="grid-3" data-for="numeric">
      <label>Current<input type="number" step="any" name="current_value" value="${g.current_value ?? 0}" /></label>
      <label>Target<input type="number" step="any" name="target_value" value="${g.target_value ?? ''}" /></label>
      <label>Unit<input name="unit" maxlength="40" value="${g.unit ?? ''}" placeholder="miles, USD, books" /></label>
    </div>
    <label>Target date <small>(optional)</small><input type="date" name="target_date" value="${g.target_date ?? ''}" /></label>`;
}

function syncKind(dlg) {
  const sync = () => {
    const kind = dlg.querySelector('[name=kind]:checked').value;
    dlg.querySelectorAll('[data-for=numeric]').forEach((el) => (el.hidden = kind !== 'numeric'));
  };
  dlg.querySelectorAll('[name=kind]').forEach((r) => r.addEventListener('change', sync));
  sync();
}

function payload(v) {
  const p = { title: v.title, description: v.description, kind: v.kind, target_date: v.target_date || null };
  if (v.kind === 'numeric') {
    p.target_value = v.target_value === '' ? null : Number(v.target_value);
    p.current_value = v.current_value === '' ? 0 : Number(v.current_value);
    p.unit = v.unit;
  }
  return p;
}

function goalCard(g) {
  const tasks = g.tasks ?? [];
  const openTasks = tasks.filter((t) => t.status === 'open');
  return html`
    <article class="goal card ${g.status !== 'active' ? 'is-closed' : ''}">
      <header>
        <div>
          <h3>${g.title}</h3>
          ${g.target_date ? html`<div class="muted small">Target ${fmtDate(g.target_date, { month: 'short', day: 'numeric', year: 'numeric' })} · ${relativeDistance(g.target_date)}</div>` : ''}
        </div>
        <button class="icon-btn" data-action="edit" data-id="${g.id}" aria-label="Edit goal">✎</button>
      </header>
      ${g.description ? html`<p class="muted">${g.description}</p>` : ''}
      <div class="goal-progress">
        ${progressBar(g.progress, { tone: 'goal' })}
        <span class="pct">${Math.round(g.progress * 100)}%</span>
      </div>
      ${g.kind === 'numeric'
        ? html`<div class="goal-numbers"><strong>${fmtNum(g.current_value)}</strong> / ${fmtNum(g.target_value)} ${g.unit}</div>
            ${g.status === 'active'
              ? html`<form class="row gap-s" data-form="log" data-id="${g.id}">
                  <input type="number" step="any" name="add" placeholder="+ amount" aria-label="Add progress" class="w-small" required />
                  <button class="btn btn-small" type="submit">Log</button></form>`
              : ''}`
        : html`<div class="goal-numbers"><strong>${g.tasks_done}</strong> of ${g.tasks_total} linked tasks done</div>
            ${openTasks.length ? html`<ul class="mini-list">${openTasks.slice(0, 5).map((t) => html`<li><button class="link" data-action="edit-task" data-id="${t.id}">${t.title}</button></li>`)}${openTasks.length > 5 ? html`<li class="muted">+${openTasks.length - 5} more</li>` : ''}</ul>` : ''}
            ${g.status === 'active' ? html`<button class="link" data-action="add-task" data-id="${g.id}">+ Add a task toward this</button>` : ''}`}
      <footer class="row gap-s">
        ${g.status === 'active'
          ? html`<button class="btn btn-small" data-action="status" data-status="completed" data-id="${g.id}">Mark achieved</button>
                 <button class="btn btn-small btn-ghost" data-action="status" data-status="archived" data-id="${g.id}">Archive</button>`
          : html`<span class="badge ${g.status === 'completed' ? 'badge-ok' : ''}">${g.status}</span>
                 <button class="btn btn-small btn-ghost" data-action="status" data-status="active" data-id="${g.id}">Reopen</button>`}
      </footer>
    </article>`;
}

export async function render(root, { rerender }) {
  const list = await api.get('/api/goals', { status: 'all' });
  const detailed = await Promise.all(list.map((g) => (g.kind === 'tasks' ? api.get(`/api/goals/${g.id}`) : g)));
  const active = detailed.filter((g) => g.status === 'active');
  const closed = detailed.filter((g) => g.status !== 'active');

  root.innerHTML = String(html`
    <header class="page-head">
      <h1>Goals</h1>
      <button class="btn btn-primary" data-action="new">+ New goal</button>
    </header>
    ${active.length
      ? html`<div class="goal-grid">${active.map(goalCard)}</div>`
      : html`<div class="card empty-state"><p>No active goals yet.</p><p class="muted">Goals give Claude a reason to prioritize: tasks linked to a goal with a near target date get scheduled sooner.</p></div>`}
    ${closed.length ? html`<h2 class="section-title">Achieved & archived</h2><div class="goal-grid">${closed.map(goalCard)}</div>` : ''}`);

  root.querySelectorAll('[data-form=log]').forEach((form) =>
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        await api.post(`/api/goals/${form.dataset.id}/progress`, { add: Number(new FormData(form).get('add')) });
        toast('Progress logged');
        rerender();
      } catch (err) {
        toast(err.message, { tone: 'danger' });
      }
    }),
  );

  onActions(root, {
    new: () =>
      openDialog({
        title: 'New goal',
        body: goalForm(),
        submitLabel: 'Create goal',
        onOpen: syncKind,
        onSubmit: async (v) => {
          await api.post('/api/goals', payload(v));
          toast('Goal created');
          rerender();
        },
      }),
    edit: async (el) => {
      const g = await api.get(`/api/goals/${el.dataset.id}`);
      openDialog({
        title: 'Edit goal',
        body: goalForm(g),
        extraActions: html`<button type="button" class="btn btn-ghost-danger" data-delete>Delete</button>`,
        onOpen: (dlg, close) => {
          syncKind(dlg);
          dlg.querySelector('[data-delete]').addEventListener('click', async () => {
            if (!(await confirmDialog(`Delete "${g.title}"? Linked tasks are kept.`))) return;
            await api.del(`/api/goals/${g.id}`);
            close();
            rerender();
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
      if (el.dataset.status === 'completed') toast('Goal marked achieved');
      rerender();
    },
    'add-task': (el) => openTaskDialog({ defaults: { goal_id: Number(el.dataset.id) }, onSaved: rerender }),
    'edit-task': (el) => openTaskDialog({ id: el.dataset.id, onSaved: rerender }),
  });
}

