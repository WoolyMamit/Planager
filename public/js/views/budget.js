// Budget, one month at a time. The plan: your income and situation, fixed
// bills, and estimates for everything else (Claude's or yours). The reality:
// a ledger of what you actually spent, which Claude can sort and compare.

import { api } from '../api.js';
import { openAssistant } from '../assistant.js';
import {
  confirmDialog, fmtDate, html, money, monthLabel, onActions, openDialog, option, plural, progressBar, raw, shiftMonth,
  toast, toastError, todayISO,
} from '../ui.js';

const dollars = (cents) => (cents ? (cents / 100).toFixed(2) : '');
let ledgerFilter = 'all';
let ledgerSearch = '';

function readout(label, value, foot = '', tone = '') {
  return html`<div class="readout ${tone}"><div class="readout-label">${label}</div><div class="readout-value">${value}</div>${foot ? html`<div class="readout-foot">${foot}</div>` : ''}</div>`;
}

function billForm(b = {}, categories) {
  return html`
    <label>Name<input name="name" required maxlength="100" value="${b.name ?? ''}" placeholder="Rent, phone, streaming" autofocus /></label>
    <div class="grid-3">
      <label>Amount<input type="number" min="0.01" step="0.01" name="amount" required value="${dollars(b.amount_cents)}" /></label>
      <label>Due day of month<input type="number" min="1" max="31" name="due_day" required value="${b.due_day ?? ''}" /></label>
      <label>Category<select name="category_id">${option('', 'None', b.category_id)}${categories.filter((c) => c.kind === 'expense').map((c) => option(c.id, c.name, b.category_id))}</select></label>
    </div>
    ${b.id ? html`<label class="check"><input type="checkbox" name="active" ${b.active ? raw('checked') : ''} /> Active (counts every month)</label>` : ''}`;
}

function categoryForm(c = {}) {
  return html`
    <label>Name<input name="name" required maxlength="60" value="${c.name ?? ''}" autofocus /></label>
    <div class="grid-2">
      <label>Type<select name="kind">${option('expense', 'Expense', c.kind ?? 'expense')}${option('income', 'Income', c.kind)}</select></label>
      <label><span>Monthly estimate <small>(expenses)</small></span><input type="number" min="0" step="0.01" name="monthly_estimate" value="${dollars(c.monthly_estimate_cents)}" /></label>
    </div>
    <label>Note<input name="estimate_note" maxlength="2000" value="${c.estimate_note ?? ''}" placeholder="What the estimate assumes" /></label>`;
}

function planRow(c) {
  const planned = c.planned_cents ?? 0;
  const tone = c.over ? 'danger' : planned && c.actual_cents / planned > 0.85 ? 'warn' : '';
  return html`
    <li class="plan-row ${c.over ? 'over' : ''} ${!planned && !c.actual_cents ? 'idle' : ''}">
      <div class="plan-name">
        ${c.id ? html`<button class="link" data-action="edit-category" data-id="${c.id}">${c.name}</button>` : html`<span>${c.name}</span>`}
        ${c.estimate_source === 'claude' && c.estimate_cents ? html`<span class="tag tag-claude" title="Estimated by Claude${c.estimated_at ? ` on ${fmtDate(c.estimated_at.slice(0, 10))}` : ''}">Claude</span>` : ''}
      </div>
      <div class="plan-fixed" title="Fixed bills in this category">${c.fixed_cents ? money(c.fixed_cents) : ''}</div>
      <div class="plan-estimate">
        ${c.id
          ? html`<input type="number" min="0" step="1" class="est-input" data-cat="${c.id}" value="${c.estimate_cents ? (c.estimate_cents / 100).toFixed(0) : ''}" placeholder="0" aria-label="${c.name} estimate" />`
          : ''}
      </div>
      <div class="plan-actual">${c.actual_cents ? money(c.actual_cents) : html`<span class="muted">0</span>`}${planned ? html`<span class="muted"> / ${money(planned)}</span>` : ''}</div>
      <div class="plan-bar">${planned ? progressBar(c.actual_cents / planned, { tone }) : ''}</div>
      ${c.estimate_note ? html`<div class="plan-note">${c.estimate_note}</div>` : ''}
    </li>`;
}

export async function render(root, { params, settings, rerender, reloadSettings }) {
  const month = params[0] && /^\d{4}-\d{2}$/.test(params[0]) ? params[0] : todayISO().slice(0, 7);
  const [summary, txs, categories, bills] = await Promise.all([
    api.get('/api/budget', { month }),
    api.get('/api/transactions', { month, uncategorized: ledgerFilter === 'uncategorized' ? 1 : undefined, q: ledgerSearch || undefined }),
    api.get('/api/categories'),
    api.get('/api/bills', { month }),
  ]);
  const profile = summary.profile;
  const { plan, actual } = summary;
  const thisMonth = todayISO().slice(0, 7);
  const expenseRows = summary.categories
    .filter((c) => c.kind === 'expense')
    .sort((a, b) => (b.planned_cents || b.actual_cents ? 1 : 0) - (a.planned_cents || a.actual_cents ? 1 : 0) || (b.planned_cents ?? 0) - (a.planned_cents ?? 0) || a.name.localeCompare(b.name));
  const plannedSpend = plan.fixed_cents + plan.estimated_cents;
  const missingProfile = !profile.location || !profile.monthly_income_cents;

  root.innerHTML = String(html`
    <header class="page-head">
      <div class="row gap-s">
        <a class="icon-btn" href="#/budget/${shiftMonth(month, -1)}" aria-label="Previous month">‹</a>
        <h1>${monthLabel(month)}</h1>
        <a class="icon-btn" href="#/budget/${shiftMonth(month, 1)}" aria-label="Next month">›</a>
        ${month !== thisMonth ? html`<a class="btn btn-small" href="#/budget/${thisMonth}">This month</a>` : ''}
      </div>
      <div class="row gap-s wrap">
        <button class="btn btn-claude" data-action="estimate" title="${missingProfile ? 'Fill in your location and income first'
          : settings.assistant.web_search === 'off' ? 'Claude estimates from what it knows. Web search is off in Settings.'
          : 'Claude searches the web for local prices and averages at least three sources per category'}">Estimate with Claude</button>
        <button class="btn" data-action="sort-ledger">Sort my ledger with Claude</button>
      </div>
    </header>

    <section class="projection card">
      <div class="readouts readouts-6">
        ${readout('Income', plan.income_cents ? money(plan.income_cents) : '--', 'take-home, from your profile')}
        ${readout('Fixed bills', money(plan.fixed_cents), plural(bills.filter((b) => b.active).length, 'bill'))}
        ${readout('Estimated', money(plan.estimated_cents), plan.has_estimates ? 'everything else' : 'no estimates yet')}
        ${readout('Planned leftover', plan.leftover_cents == null ? '--' : money(plan.leftover_cents), plan.leftover_cents == null ? 'add your income' : 'income minus plan', plan.leftover_cents < 0 ? 'tone-danger' : 'tone-big')}
        ${readout('Spent so far', money(actual.expense_cents), plannedSpend ? `of ${money(plannedSpend)} planned` : '', plannedSpend && actual.expense_cents > plannedSpend ? 'tone-danger' : '')}
        ${readout('Received', money(actual.income_cents), actual.uncategorized_count ? `${plural(actual.uncategorized_count, 'entry', 'entries')} uncategorized` : 'from the ledger', actual.uncategorized_count ? 'tone-warn' : '')}
      </div>
      ${plannedSpend ? progressBar(actual.expense_cents / plannedSpend, { tone: actual.expense_cents > plannedSpend ? 'danger' : '' }) : ''}
    </section>

    <div class="budget-layout">
      <div class="budget-col">
        <form class="card" data-form="profile">
          <header class="card-head">
            <div>
              <h2>Your situation</h2>
              <p class="muted small">Claude estimates your spending from this. It applies to every month.</p>
            </div>
          </header>
          <div class="grid-2">
            <label>Where you live<input name="location" maxlength="200" value="${profile.location}" placeholder="City and country" /></label>
            <label>Monthly take-home income<input type="number" min="0" step="0.01" name="monthly_income" value="${dollars(profile.monthly_income_cents)}" placeholder="After tax" /></label>
          </div>
          <label>Household<input name="household" maxlength="1000" value="${profile.household}" placeholder="e.g. 2 adults, 1 cat, one car" /></label>
          <label>Anything else Claude should know
            <textarea name="notes" rows="3" maxlength="4000" placeholder="e.g. I cook most nights, take the train to work, and want to save 10% a month.">${profile.notes}</textarea></label>
          <div class="row gap-s end"><button class="btn btn-primary">Save</button></div>
        </form>

        <section class="card">
          <header class="card-head">
            <div><h2>Fixed bills</h2><p class="muted small">Same amount every month: rent, insurance, subscriptions.</p></div>
            <button class="btn btn-small" data-action="new-bill">+ Bill</button>
          </header>
          ${bills.length
            ? html`<ul class="bill-list">${bills.map((b) => html`
                <li class="${b.active ? '' : 'is-closed'}">
                  <button class="link" data-action="edit-bill" data-id="${b.id}">${b.name}</button>
                  <span class="muted small">day ${b.due_day}${b.category_name ? ` · ${b.category_name}` : ''}${b.active ? '' : ' · inactive'}</span>
                  <span class="bill-amount">${money(b.amount_cents)}</span>
                  ${!b.active ? html`<span></span>` : b.paid ? html`<span class="tag tag-ok">Paid</span>` : html`<button class="btn btn-small" data-action="pay-bill" data-id="${b.id}">Mark paid</button>`}
                </li>`)}</ul>
                <p class="row between total"><span>Total</span><strong>${money(plan.fixed_cents)}</strong></p>`
            : html`<p class="empty">No fixed bills yet.</p>`}
        </section>

        <section class="card">
          <header class="card-head">
            <div>
              <h2>Plan and actual by category</h2>
              <p class="muted small">Estimates are monthly. Type over any of them: your number replaces Claude's.</p>
            </div>
            <button class="btn btn-small" data-action="new-category">+ Category</button>
          </header>
          <div class="plan-headings"><span>Category</span><span>Bills</span><span>Estimate</span><span>Spent / planned</span></div>
          <ul class="plan-list">${expenseRows.map(planRow)}</ul>
        </section>
      </div>

      <section class="card ledger">
        <header class="card-head">
          <div><h2>Ledger</h2><p class="muted small">What you actually spent and received. Claude can sort it and compare it with the plan.</p></div>
        </header>
        <form class="tx-form" data-form="tx" autocomplete="off">
          <input type="date" name="date" value="${month === thisMonth ? todayISO() : `${month}-01`}" aria-label="Date" required />
          <input name="description" placeholder="What" maxlength="300" aria-label="Description" class="grow" />
          <input type="number" name="amount" min="0.01" step="0.01" placeholder="Amount" aria-label="Amount" required class="w-small" />
          <select name="category_id" aria-label="Category">${option('', 'Uncategorized', '')}${categories.map((c) => option(c.id, c.name, ''))}</select>
          <select name="kind" aria-label="Type">${option('expense', 'Spent', 'expense')}${option('income', 'Received', '')}</select>
          <button class="btn btn-primary">Add</button>
        </form>
        <div class="row gap-s ledger-filters">
          <div class="segmented small" role="radiogroup">
            <label><input type="radio" name="filter" value="all" ${ledgerFilter === 'all' ? raw('checked') : ''} />All</label>
            <label><input type="radio" name="filter" value="uncategorized" ${ledgerFilter === 'uncategorized' ? raw('checked') : ''} />Uncategorized${actual.uncategorized_count ? ` (${actual.uncategorized_count})` : ''}</label>
          </div>
          <input type="search" name="q" value="${ledgerSearch}" placeholder="Search descriptions" aria-label="Search the ledger" class="grow" />
        </div>
        ${txs.length
          ? html`<table class="tx-table">
              <thead><tr><th>Date</th><th>What</th><th>Category</th><th class="num">Amount</th><th></th></tr></thead>
              <tbody>${txs.map((t) => html`
                <tr class="${t.kind === 'income' ? 'is-income' : ''}">
                  <td class="nowrap">${fmtDate(t.date, { month: 'short', day: 'numeric' })}</td>
                  <td>${t.description || html`<span class="muted">-</span>`}${t.bill_name ? html` <span class="tag">bill</span>` : ''}</td>
                  <td><select class="tx-cat ${t.category_id ? '' : 'is-empty'}" data-tx="${t.id}" aria-label="Category">${option('', 'Uncategorized', t.category_id ?? '')}${categories.map((c) => option(c.id, c.name, t.category_id ?? ''))}</select></td>
                  <td class="num">${t.kind === 'income' ? '+' : ''}${money(t.amount_cents)}</td>
                  <td><button class="icon-btn" data-action="del-tx" data-id="${t.id}" aria-label="Delete entry">✕</button></td>
                </tr>`)}</tbody>
            </table>`
          : html`<p class="empty">${ledgerFilter === 'uncategorized' || ledgerSearch ? 'Nothing matches.' : 'No entries this month.'}</p>`}
      </section>
    </div>`);

  root.querySelector('[data-form=profile]').addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(e.target));
    try {
      await api.patch('/api/settings', { budget_profile: { location: f.location, monthly_income: f.monthly_income || 0, household: f.household, notes: f.notes } });
      await reloadSettings();
      toast('Saved');
      rerender();
    } catch (err) {
      toastError(err);
    }
  });

  // Estimates save when you leave the field or press Enter.
  root.querySelectorAll('.est-input').forEach((input) => {
    const save = async () => {
      const before = input.defaultValue;
      if (input.value === before) return;
      try {
        await api.patch(`/api/categories/${input.dataset.cat}`, { monthly_estimate: input.value || 0 });
        input.defaultValue = input.value;
        toast('Estimate saved');
        rerender();
      } catch (err) {
        toastError(err);
        input.value = before;
      }
    };
    input.addEventListener('change', save);
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        input.blur();
      }
    });
  });

  const txForm = root.querySelector('[data-form=tx]');
  txForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(txForm));
    try {
      await api.post('/api/transactions', {
        date: f.date, description: f.description, amount: f.amount, kind: f.kind,
        category_id: f.category_id ? Number(f.category_id) : null,
      });
      toast('Added');
      await rerender();
      document.querySelector('[data-form=tx] [name=description]')?.focus();
    } catch (err) {
      toastError(err);
    }
  });

  root.querySelectorAll('[name=filter]').forEach((r) => r.addEventListener('change', () => {
    ledgerFilter = r.value;
    rerender();
  }));
  let searchTimer;
  root.querySelector('[name=q]').addEventListener('input', (e) => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(async () => {
      ledgerSearch = e.target.value.trim();
      await rerender();
      const q = document.querySelector('.ledger [name=q]');
      q?.focus();
      q?.setSelectionRange(q.value.length, q.value.length);
    }, 300);
  });
  root.querySelectorAll('.tx-cat').forEach((sel) => sel.addEventListener('change', async () => {
    try {
      await api.patch(`/api/transactions/${sel.dataset.tx}`, { category_id: sel.value ? Number(sel.value) : null });
      rerender();
    } catch (err) {
      toastError(err);
    }
  }));

  onActions(root, {
    estimate: () => {
      if (missingProfile) {
        toast('Fill in where you live and your income first, then save.', { tone: 'danger' });
        root.querySelector('[data-form=profile] [name=location]').focus();
        return;
      }
      openAssistant({ action: 'estimate_budget' });
    },
    'sort-ledger': () => openAssistant({ action: 'review_ledger', params: { month } }),
    'new-category': () =>
      openDialog({
        title: 'New category',
        body: categoryForm(),
        onSubmit: async (v) => {
          await api.post('/api/categories', { name: v.name, kind: v.kind, monthly_estimate: v.monthly_estimate || 0, estimate_note: v.estimate_note });
          rerender();
        },
      }),
    'edit-category': async (el) => {
      const c = categories.find((x) => String(x.id) === el.dataset.id);
      openDialog({
        title: `Edit ${c.name}`,
        body: categoryForm(c),
        extraActions: html`<button type="button" class="btn btn-ghost-danger" data-delete>Delete</button>`,
        onOpen: (dlg, close) =>
          dlg.querySelector('[data-delete]').addEventListener('click', async () => {
            if (!(await confirmDialog(`Delete ${c.name}? If it has entries it is archived instead, so history stays intact.`))) return;
            const r = await api.del(`/api/categories/${c.id}`);
            close();
            toast(r.archived ? 'Archived (it has history)' : 'Deleted');
            rerender();
          }),
        onSubmit: async (v) => {
          const patch = { name: v.name, kind: v.kind, estimate_note: v.estimate_note };
          if (String(v.monthly_estimate || 0) !== String(dollars(c.monthly_estimate_cents) || 0)) patch.monthly_estimate = v.monthly_estimate || 0;
          await api.patch(`/api/categories/${c.id}`, patch);
          rerender();
        },
      });
    },
    'new-bill': () =>
      openDialog({
        title: 'New fixed bill',
        body: billForm({}, categories),
        onSubmit: async (v) => {
          await api.post('/api/bills', { name: v.name, amount: v.amount, due_day: Number(v.due_day), category_id: v.category_id ? Number(v.category_id) : null });
          rerender();
        },
      }),
    'edit-bill': (el) => {
      const b = bills.find((x) => String(x.id) === el.dataset.id);
      openDialog({
        title: `Edit ${b.name}`,
        body: billForm(b, categories),
        extraActions: html`<button type="button" class="btn btn-ghost-danger" data-delete>Delete</button>`,
        onOpen: (dlg, close) =>
          dlg.querySelector('[data-delete]').addEventListener('click', async () => {
            if (!(await confirmDialog(`Delete ${b.name}? Payments already in the ledger stay.`))) return;
            await api.del(`/api/bills/${b.id}`);
            close();
            rerender();
          }),
        onSubmit: async (v) => {
          await api.patch(`/api/bills/${b.id}`, {
            name: v.name, amount: v.amount, due_day: Number(v.due_day), category_id: v.category_id ? Number(v.category_id) : null, active: !!v.active,
          });
          rerender();
        },
      });
    },
    'pay-bill': async (el) => {
      await api.post(`/api/bills/${el.dataset.id}/pay`, { month });
      toast('Marked paid and added to the ledger');
      rerender();
    },
    'del-tx': async (el) => {
      await api.del(`/api/transactions/${el.dataset.id}`);
      rerender();
    },
  });
}

export function leave() {
  ledgerSearch = '';
  ledgerFilter = 'all';
}
