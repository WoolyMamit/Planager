import { api } from '../api.js';
import {
  confirmDialog, fmtDate, html, money, monthLabel, onActions, openDialog, option, progressBar, raw, shiftMonth, toast, todayISO,
} from '../ui.js';

const dollars = (cents) => (cents ? (cents / 100).toFixed(2) : '');

function tile(label, value, foot = '', tone = '') {
  return html`<div class="stat ${tone}"><div class="stat-label">${label}</div><div class="stat-value">${value}</div><div class="stat-foot">${foot}</div></div>`;
}

function categoryRow(c) {
  const hasLimit = c.kind === 'expense' && c.limit_cents > 0;
  return html`
    <li class="cat-row ${c.over_limit ? 'over' : ''}">
      <button class="cat-main" data-action="edit-category" data-id="${c.id}">
        <span class="cat-name">${c.name}</span>
        <span class="cat-amount">${money(c.amount_cents)}${hasLimit ? html`<span class="muted"> / ${money(c.limit_cents)}</span>` : ''}</span>
      </button>
      ${hasLimit
        ? html`${progressBar(c.amount_cents / c.limit_cents, { tone: c.over_limit ? 'danger' : c.amount_cents / c.limit_cents > 0.85 ? 'warn' : '' })}
            <div class="cat-foot ${c.over_limit ? 'text-danger' : 'muted'}">${c.over_limit ? `${money(-c.remaining_cents)} over` : `${money(c.remaining_cents)} left`}</div>`
        : c.kind === 'expense'
          ? html`<div class="cat-foot muted">No limit set</div>`
          : ''}
    </li>`;
}

function categoryForm(c = {}) {
  return html`
    <label>Name<input name="name" required maxlength="60" value="${c.name ?? ''}" /></label>
    <div class="grid-2">
      <label>Type<select name="kind">${option('expense', 'Expense', c.kind ?? 'expense')}${option('income', 'Income', c.kind)}</select></label>
      <label>Monthly limit <small>(expenses; 0 = none)</small><input type="number" min="0" step="0.01" name="monthly_limit" value="${dollars(c.monthly_limit_cents)}" /></label>
    </div>`;
}

function billForm(b = {}, categories) {
  return html`
    <label>Name<input name="name" required maxlength="100" value="${b.name ?? ''}" placeholder="Rent, phone, streaming…" /></label>
    <div class="grid-3">
      <label>Amount<input type="number" min="0.01" step="0.01" name="amount" required value="${dollars(b.amount_cents)}" /></label>
      <label>Due day of month<input type="number" min="1" max="31" name="due_day" required value="${b.due_day ?? ''}" /></label>
      <label>Category<select name="category_id">${option('', 'None', b.category_id)}${categories.filter((c) => c.kind === 'expense').map((c) => option(c.id, c.name, b.category_id))}</select></label>
    </div>
    ${b.id ? html`<label class="inline"><input type="checkbox" name="active" ${b.active ? raw('checked') : ''} /> Active (shows on the calendar every month)</label>` : ''}`;
}

export async function render(root, { params, rerender }) {
  const month = params[0] || todayISO().slice(0, 7);
  const [summary, txs, categories] = await Promise.all([
    api.get('/api/budget', { month }),
    api.get('/api/transactions', { month }),
    api.get('/api/categories'),
  ]);
  // Categories with a limit or spending first (biggest spend on top), idle ones last.
  const active = (c) => c.amount_cents > 0 || c.limit_cents > 0;
  const expenseCats = summary.categories
    .filter((c) => c.kind === 'expense')
    .sort((a, b) => active(b) - active(a) || b.amount_cents - a.amount_cents || a.name.localeCompare(b.name));
  const incomeCats = summary.categories.filter((c) => c.kind === 'income');
  const defaultDate = todayISO().slice(0, 7) === month ? todayISO() : `${month}-01`;
  const left = summary.budget_remaining_cents;

  root.innerHTML = String(html`
    <header class="page-head">
      <div class="row gap-s">
        <a class="icon-btn" href="#/budget/${shiftMonth(month, -1)}" aria-label="Previous month">‹</a>
        <h1>Budget · ${monthLabel(month)}</h1>
        <a class="icon-btn" href="#/budget/${shiftMonth(month, 1)}" aria-label="Next month">›</a>
      </div>
    </header>

    <section class="stats">
      ${tile('Income', money(summary.income_cents))}
      ${tile('Spent', money(summary.expense_cents), summary.uncategorized_expense_cents ? `${money(summary.uncategorized_expense_cents)} uncategorized` : '')}
      ${tile('Net', money(summary.net_cents, { sign: true }), 'income minus spending', summary.net_cents < 0 ? 'tone-danger' : 'tone-ok')}
      ${tile('Left in budget', left == null ? '–' : money(left), left == null ? 'set category limits to track this' : `of ${money(summary.budgeted_cents)} budgeted`, left != null && left < 0 ? 'tone-danger' : '')}
    </section>

    <div class="budget-layout">
      <div class="stack">
        <section class="card">
          <header class="card-head"><h2>Spending by category</h2><button class="btn btn-small" data-action="new-category">+ Category</button></header>
          <ul class="cat-list">${expenseCats.map(categoryRow)}</ul>
          ${incomeCats.length ? html`<h3>Income</h3><ul class="cat-list">${incomeCats.map(categoryRow)}</ul>` : ''}
        </section>

        <section class="card">
          <header class="card-head"><h2>Bills</h2><button class="btn btn-small" data-action="new-bill">+ Bill</button></header>
          ${summary.bills.length
            ? html`<ul class="bill-list">${summary.bills.map((b) => html`
                <li class="${b.paid ? 'is-paid' : b.due_date < todayISO() ? 'is-late' : ''}">
                  <button class="link" data-action="edit-bill" data-id="${b.id}">${b.name}</button>
                  <span class="muted">${fmtDate(b.due_date, { month: 'short', day: 'numeric' })}</span>
                  <span class="amount">${money(b.amount_cents)}</span>
                  ${b.paid ? html`<span class="badge badge-ok">Paid</span>` : html`<button class="btn btn-small" data-action="pay-bill" data-id="${b.id}">Mark paid</button>`}
                </li>`)}</ul>
              <p class="muted small">${summary.bills_unpaid_cents ? `${money(summary.bills_unpaid_cents)} still to pay this month.` : 'All bills paid this month.'}</p>`
            : html`<p class="empty">Add recurring bills to see them on the calendar and track what's paid.</p>`}
        </section>
      </div>

      <section class="card">
        <header class="card-head"><h2>Transactions</h2></header>
        <form class="tx-form" data-form="tx" autocomplete="off">
          <div class="segmented small">
            <label><input type="radio" name="kind" value="expense" checked />Expense</label>
            <label><input type="radio" name="kind" value="income" />Income</label>
          </div>
          <input type="date" name="date" value="${defaultDate}" required aria-label="Date" />
          <input name="description" placeholder="Description" maxlength="300" class="grow" aria-label="Description" />
          <select name="category_id" aria-label="Category">${option('', 'Category…', '')}${categories.map((c) => option(c.id, c.name, ''))}</select>
          <input type="number" name="amount" min="0.01" step="0.01" placeholder="0.00" required class="w-small" aria-label="Amount" />
          <button class="btn btn-primary" type="submit">Add</button>
        </form>
        ${txs.length
          ? html`<table class="tx-table">
              <thead><tr><th>Date</th><th>Description</th><th>Category</th><th class="num">Amount</th><th></th></tr></thead>
              <tbody>${txs.map((t) => html`
                <tr>
                  <td>${fmtDate(t.date, { month: 'short', day: 'numeric' })}</td>
                  <td>${t.description || html`<span class="muted">–</span>`}${t.bill_name ? html` <span class="badge">bill</span>` : ''}</td>
                  <td>${t.category_name ?? html`<span class="muted">Uncategorized</span>`}</td>
                  <td class="num ${t.kind === 'income' ? 'text-ok' : ''}">${t.kind === 'income' ? '+' : '−'}${money(t.amount_cents)}</td>
                  <td><button class="icon-btn" data-action="delete-tx" data-id="${t.id}" aria-label="Delete transaction">✕</button></td>
                </tr>`)}</tbody>
            </table>`
          : html`<p class="empty">No transactions this month.</p>`}
      </section>
    </div>`);

  const txForm = root.querySelector('[data-form=tx]');
  txForm.querySelector('[name=category_id]').addEventListener('change', (e) => {
    const cat = categories.find((c) => String(c.id) === e.target.value);
    if (cat) txForm.querySelector(`[name=kind][value=${cat.kind}]`).checked = true;
  });
  txForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = new FormData(txForm);
    try {
      await api.post('/api/transactions', {
        kind: f.get('kind'),
        date: f.get('date'),
        description: f.get('description'),
        category_id: f.get('category_id') ? Number(f.get('category_id')) : null,
        amount: f.get('amount'),
      });
      toast('Transaction added');
      await rerender();
      document.querySelector('[data-form=tx] [name=description]')?.focus();
    } catch (err) {
      toast(err.message, { tone: 'danger' });
    }
  });

  onActions(root, {
    'new-category': () =>
      openDialog({
        title: 'New category',
        body: categoryForm(),
        onSubmit: async (v) => {
          await api.post('/api/categories', { name: v.name, kind: v.kind, monthly_limit: v.monthly_limit || 0 });
          rerender();
        },
      }),
    'edit-category': (el) => {
      const c = categories.find((x) => String(x.id) === el.dataset.id);
      if (!c) return;
      openDialog({
        title: `Edit ${c.name}`,
        body: categoryForm(c),
        extraActions: html`<button type="button" class="btn btn-ghost-danger" data-delete>Delete</button>`,
        onOpen: (dlg, close) =>
          dlg.querySelector('[data-delete]').addEventListener('click', async () => {
            if (!(await confirmDialog(`Delete "${c.name}"? If it has transactions it will be archived instead.`))) return;
            const r = await api.del(`/api/categories/${c.id}`);
            toast(r.archived ? 'Category archived (it has history)' : 'Category deleted');
            close();
            rerender();
          }),
        onSubmit: async (v) => {
          await api.patch(`/api/categories/${c.id}`, { name: v.name, kind: v.kind, monthly_limit: v.monthly_limit || 0 });
          rerender();
        },
      });
    },
    'new-bill': () =>
      openDialog({
        title: 'New recurring bill',
        body: billForm({}, categories),
        onSubmit: async (v) => {
          await api.post('/api/bills', { name: v.name, amount: v.amount, due_day: Number(v.due_day), category_id: v.category_id ? Number(v.category_id) : null });
          rerender();
        },
      }),
    'edit-bill': async (el) => {
      const bills = await api.get('/api/bills', { month });
      const b = bills.find((x) => String(x.id) === el.dataset.id);
      if (!b) return;
      openDialog({
        title: `Edit ${b.name}`,
        body: billForm(b, categories),
        extraActions: html`<button type="button" class="btn btn-ghost-danger" data-delete>Delete</button>`,
        onOpen: (dlg, close) =>
          dlg.querySelector('[data-delete]').addEventListener('click', async () => {
            if (!(await confirmDialog(`Delete the bill "${b.name}"? Past payments stay in your transactions.`))) return;
            await api.del(`/api/bills/${b.id}`);
            close();
            rerender();
          }),
        onSubmit: async (v) => {
          await api.patch(`/api/bills/${b.id}`, {
            name: v.name, amount: v.amount, due_day: Number(v.due_day), category_id: v.category_id ? Number(v.category_id) : null, active: v.active,
          });
          rerender();
        },
      });
    },
    'pay-bill': async (el) => {
      await api.post(`/api/bills/${el.dataset.id}/pay`, { month });
      toast('Bill marked paid');
      rerender();
    },
    'delete-tx': async (el) => {
      await api.del(`/api/transactions/${el.dataset.id}`);
      toast('Transaction deleted');
      rerender();
    },
  });
}
