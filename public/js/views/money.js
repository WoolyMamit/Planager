// Money, one month at a time, in three tabs.
// This month: what is left, what you spent, and the ledger of every entry.
// Plan: an estimate per category (Claude's or yours) against what you spent.
// Setup: your income and situation, and the fixed bills that repeat monthly.

import { api } from '../api.js';
import { openAssistant } from '../assistant.js';
import {
  confirmDialog, fmtDate, html, money, monthLabel, onActions, openDialog, option, plural, progressBar, raw, relativeDay, shiftMonth,
  toast, toastError, todayISO,
} from '../ui.js';

const TABS = [['month', 'This month'], ['plan', 'Plan'], ['setup', 'Setup']];
const dollars = (cents) => (cents ? (cents / 100).toFixed(2) : '');
let ledgerFilter = 'all';
let ledgerSearch = '';
let appliedSearch = null;

/** Category choices, with the item's own one kept when it has been archived since. */
function categoryOptions(categories, id, name, none) {
  const gone = id && !categories.some((c) => c.id === id);
  return html`${option('', none, id ?? '')}${gone ? option(id, `${name ?? 'Archived category'} (archived)`, id) : ''}${categories.map((c) => option(c.id, c.name, id ?? ''))}`;
}

function readout(label, value, foot = '', tone = '') {
  return html`<div class="readout ${tone}"><div class="readout-label">${label}</div><div class="readout-value">${value}</div>${foot ? html`<div class="readout-foot">${foot}</div>` : ''}</div>`;
}

function billForm(b = {}, categories) {
  return html`
    <label>Name<input name="name" required maxlength="100" value="${b.name ?? ''}" placeholder="Rent, phone, streaming" autofocus /></label>
    <div class="grid-3">
      <label>Amount<input type="number" min="0.01" step="0.01" name="amount" required value="${dollars(b.amount_cents)}" /></label>
      <label>Due day of month<input type="number" min="1" max="31" name="due_day" required value="${b.due_day ?? ''}" /></label>
      <label>Category<select name="category_id">${categoryOptions(categories.filter((c) => c.kind === 'expense'), b.category_id, b.category_name, 'None')}</select></label>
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
        <button class="link" data-action="edit-category" data-id="${c.id}">${c.name}</button>
        ${c.estimate_source === 'claude' && c.estimate_cents ? html`<span class="tag tag-claude" title="Estimated by Claude${c.estimated_at ? ` on ${fmtDate(c.estimated_at.slice(0, 10))}` : ''}">Claude's estimate</span>` : ''}
      </div>
      <div class="plan-fixed">${c.fixed_cents ? money(c.fixed_cents) : ''}</div>
      <div class="plan-estimate">
        <input type="number" min="0" step="1" class="est-input" data-cat="${c.id}" value="${c.estimate_cents ? (c.estimate_cents / 100).toFixed(0) : ''}" placeholder="0" aria-label="${c.name} estimate" />
      </div>
      <div class="plan-actual">${planned || c.actual_cents ? money(c.actual_cents) : ''}${planned ? html`<span class="muted"> of ${money(planned)}</span>` : ''}</div>
      ${planned ? html`<div class="plan-bar">${progressBar(c.actual_cents / planned, { tone })}</div>` : ''}
      ${c.estimate_note ? html`<div class="plan-note">${c.estimate_note}</div>` : ''}
    </li>`;
}

function head(tab, month, summary, txCount) {
  const thisMonth = todayISO().slice(0, 7);
  const nav = tab === 'setup'
    ? html`<h1>Money</h1>`
    : html`<div class="row gap-s">
        <a class="icon-btn" href="#/money/${tab}/${shiftMonth(month, -1)}" aria-label="Previous month">‹</a>
        <h1>${monthLabel(month)}</h1>
        <a class="icon-btn" href="#/money/${tab}/${shiftMonth(month, 1)}" aria-label="Next month">›</a>
        ${month !== thisMonth ? html`<a class="btn btn-small" href="#/money/${tab}/${thisMonth}">This month</a>` : ''}
      </div>`;
  const claude = tab === 'plan'
    ? html`<button class="btn btn-claude" data-action="estimate" title="Claude estimates each category from your situation and local prices">Estimate with Claude</button>`
    : tab === 'month' && txCount
      ? html`<button class="btn btn-claude" data-action="sort-ledger" title="Claude fills in missing categories and compares the month with your plan">Sort with Claude</button>`
      : '';
  return html`
    <header class="page-head">
      ${nav}
      <div class="row gap-s wrap">
        <nav class="seg-links" aria-label="Money view">${TABS.map(([id, label]) => html`<a href="#/money/${id}${id === 'setup' ? '' : `/${month}`}" ${id === tab ? raw('aria-current="page"') : ''}>${label}</a>`)}</nav>
        ${claude}
      </div>
    </header>`;
}

function monthTab(month, summary, txs, categories) {
  const { plan, actual } = summary;
  // Bills alone are not a plan. Until there are estimates, count from income.
  const planned = plan.has_estimates ? plan.fixed_cents + plan.estimated_cents : 0;
  const unpaid = summary.bills_unpaid_cents;
  const bills = summary.bills.filter((b) => b.active);
  const base = planned || plan.income_cents;
  const left = base ? base - actual.expense_cents - unpaid : null;
  const thisMonth = todayISO().slice(0, 7);
  const nothing = !base && !actual.expense_cents && !actual.income_cents && !bills.length;

  return html`
    ${nothing
      ? html`<p class="banner">Add your income and fixed bills in <a href="#/money/setup">Setup</a>, then set what you expect to spend under Plan.</p>`
      : html`<section class="readouts readouts-top">
          ${readout('Left to spend', left == null ? '--' : money(left),
            left == null ? html`<a href="#/money/setup">Add your income</a>` : planned ? `of ${money(planned)} planned, after unpaid bills` : 'of your income, after unpaid bills',
            left < 0 ? 'tone-danger' : 'tone-big')}
          ${readout('Spent', money(actual.expense_cents), actual.income_cents ? `${money(actual.income_cents)} received` : '')}
          ${bills.length ? readout('Bills due', money(unpaid), unpaid ? plural(bills.filter((b) => !b.paid).length, 'unpaid bill') : 'All paid') : ''}
        </section>`}

    <div class="money-layout">
      <section class="card ledger">
        <header class="card-head"><h2>Ledger</h2></header>
        <form class="tx-form" data-form="tx" autocomplete="off">
          <input type="date" name="date" value="${month === thisMonth ? todayISO() : `${month}-01`}" aria-label="Date" required />
          <input name="description" placeholder="What" maxlength="300" aria-label="Description" class="grow" />
          <input type="number" name="amount" min="0.01" step="0.01" placeholder="Amount" aria-label="Amount" required class="w-small" />
          <select name="category_id" aria-label="Category">${option('', 'No category', '')}${categories.map((c) => option(c.id, c.name, ''))}</select>
          <select name="kind" aria-label="Type">${option('expense', 'Spent', 'expense')}${option('income', 'Received', '')}</select>
          <button class="btn btn-primary">Add</button>
        </form>
        ${txs.length || ledgerFilter !== 'all' || ledgerSearch
          ? html`<div class="row gap-s ledger-filters">
              <div class="seg-links small" role="group" aria-label="Show">
                <button type="button" data-action="ledger-filter" data-filter="all" aria-pressed="${String(ledgerFilter === 'all')}">All</button>
                <button type="button" data-action="ledger-filter" data-filter="uncategorized" aria-pressed="${String(ledgerFilter === 'uncategorized')}">No category${actual.uncategorized_count ? html` <span class="count">${actual.uncategorized_count}</span>` : ''}</button>
              </div>
              <input type="search" name="q" value="${ledgerSearch}" placeholder="Search" aria-label="Search the ledger" class="grow" />
            </div>`
          : ''}
        ${txs.length
          ? html`<table class="tx-table">
              <thead><tr><th>Date</th><th>What</th><th>Category</th><th class="num">Amount</th><th></th></tr></thead>
              <tbody>${txs.map((t) => html`
                <tr class="${t.kind === 'income' ? 'is-income' : ''}">
                  <td class="nowrap">${fmtDate(t.date, { month: 'short', day: 'numeric' })}</td>
                  <td>${t.description || html`<span class="muted">-</span>`}${t.bill_name ? html` <span class="tag">bill</span>` : ''}</td>
                  <td><select class="tx-cat ${t.category_id ? '' : 'is-empty'}" data-tx="${t.id}" aria-label="Category">${categoryOptions(categories, t.category_id, t.category_name, 'No category')}</select></td>
                  <td class="num">${t.kind === 'income' ? '+' : ''}${money(t.amount_cents)}</td>
                  <td><button class="btn btn-small btn-ghost" data-action="del-tx" data-id="${t.id}" aria-label="Delete entry">Delete</button></td>
                </tr>`)}</tbody>
            </table>`
          : html`<p class="empty">${ledgerFilter === 'uncategorized' || ledgerSearch ? 'Nothing matches.' : 'Nothing entered this month.'}</p>`}
      </section>

      ${bills.length
        ? html`<section class="card">
            <header class="card-head"><h2>Bills</h2></header>
            <ul class="bill-list">${bills.map((b) => html`
              <li>
                <span class="bill-name">${b.name}</span>
                <span class="muted small">${b.paid ? 'paid' : `due ${relativeDay(b.due_date)}`}</span>
                <span class="bill-amount">${money(b.amount_cents)}</span>
                ${b.paid ? html`<span class="tag tag-ok">Paid</span>` : html`<button class="btn btn-small" data-action="pay-bill" data-id="${b.id}">Mark paid</button>`}
              </li>`)}</ul>
          </section>`
        : ''}
    </div>`;
}

function planTab(summary) {
  const { plan } = summary;
  // Bills alone are not a plan. Until there are estimates, count from income.
  const planned = plan.has_estimates ? plan.fixed_cents + plan.estimated_cents : 0;
  const rows = summary.categories
    .filter((c) => c.kind === 'expense')
    .sort((a, b) => (b.planned_cents || b.actual_cents ? 1 : 0) - (a.planned_cents || a.actual_cents ? 1 : 0) || (b.planned_cents ?? 0) - (a.planned_cents ?? 0) || a.name.localeCompare(b.name));
  return html`
    <section class="readouts readouts-top">
      ${readout('Income', plan.income_cents ? money(plan.income_cents) : '--', plan.income_cents ? 'take-home' : html`<a href="#/money/setup">Add it in Setup</a>`)}
      ${readout('Planned spending', money(planned), `${money(plan.fixed_cents)} in bills, ${money(plan.estimated_cents)} estimated`)}
      ${plan.leftover_cents != null ? readout('Planned leftover', money(plan.leftover_cents), 'income minus the plan', plan.leftover_cents < 0 ? 'tone-danger' : 'tone-big') : ''}
    </section>
    <section class="card">
      <header class="card-head">
        <h2>By category</h2>
        <button class="btn btn-small" data-action="new-category">+ Category</button>
      </header>
      <div class="plan-headings"><span>Category</span><span>Bills</span><span>Monthly estimate</span><span>Spent</span></div>
      <ul class="plan-list">${rows.map(planRow)}</ul>
    </section>`;
}

function setupTab(profile, bills, fixedTotal) {
  return html`
    <div class="money-layout setup">
      <form class="card" data-form="profile">
        <header class="card-head"><h2>Your situation</h2></header>
        <div class="grid-2">
          <label>Where you live<input name="location" maxlength="200" value="${profile.location}" placeholder="City and country" /></label>
          <label>Monthly take-home income<input type="number" min="0" step="0.01" name="monthly_income" value="${dollars(profile.monthly_income_cents)}" placeholder="After tax" /></label>
        </div>
        <label>Household<input name="household" maxlength="1000" value="${profile.household}" placeholder="e.g. 2 adults, 1 cat, one car" /></label>
        <label>Anything else that shapes your spending
          <textarea name="notes" rows="3" maxlength="4000" placeholder="e.g. I cook most nights and take the train to work.">${profile.notes}</textarea></label>
        <div class="row gap-s end"><button class="btn btn-primary">Save</button></div>
      </form>

      <section class="card">
        <header class="card-head">
          <h2>Fixed bills</h2>
          <button class="btn btn-small" data-action="new-bill">+ Bill</button>
        </header>
        ${bills.length
          ? html`<ul class="bill-list">${bills.map((b) => html`
              <li class="${b.active ? '' : 'is-closed'}">
                <button class="link bill-name" data-action="edit-bill" data-id="${b.id}">${b.name}</button>
                <span class="muted small">day ${b.due_day}${b.category_name ? ` · ${b.category_name}` : ''}${b.active ? '' : ' · inactive'}</span>
                <span class="bill-amount">${money(b.amount_cents)}</span>
              </li>`)}</ul>
              <p class="row between total"><span>Every month</span><strong>${money(fixedTotal)}</strong></p>`
          : html`<p class="empty">No fixed bills yet. Add anything that costs the same every month: rent, insurance, subscriptions.</p>`}
      </section>
    </div>`;
}

export async function render(root, { params, rerender, reloadSettings }) {
  const tab = TABS.some(([id]) => id === params[0]) ? params[0] : 'month';
  // A ledger entry opened from Search arrives as #/money/month/<month>/<words>.
  // Apply the words once, so clearing the ledger's own search box sticks.
  if (tab === 'month' && params[2] !== undefined && params[2] !== appliedSearch) {
    appliedSearch = params[2];
    try {
      ledgerSearch = decodeURIComponent(params[2]);
    } catch {
      ledgerSearch = params[2];
    }
    ledgerFilter = 'all';
  }
  const monthParam = tab === 'setup' ? null : params[1];
  const month = monthParam && /^\d{4}-\d{2}$/.test(monthParam) ? monthParam : todayISO().slice(0, 7);
  const [summary, categories, txs, bills] = await Promise.all([
    api.get('/api/budget', { month }),
    api.get('/api/categories'),
    tab === 'month' ? api.get('/api/transactions', { month, uncategorized: ledgerFilter === 'uncategorized' ? 1 : undefined, q: ledgerSearch || undefined }) : [],
    tab === 'setup' ? api.get('/api/bills', { month }) : [],
  ]);
  const profile = summary.profile;
  const missingProfile = !profile.location || !profile.monthly_income_cents;

  const body = tab === 'plan' ? planTab(summary) : tab === 'setup' ? setupTab(profile, bills, summary.plan.fixed_cents) : monthTab(month, summary, txs, categories);
  root.innerHTML = String(html`${head(tab, month, summary, txs.length || summary.actual.expense_cents || summary.actual.income_cents)}${body}`);

  root.querySelector('[data-form=profile]')?.addEventListener('submit', async (e) => {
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
  txForm?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(txForm));
    try {
      await api.post('/api/transactions', {
        date: f.date, description: f.description, amount: f.amount, kind: f.kind,
        category_id: f.category_id ? Number(f.category_id) : null,
      });
      txForm.reset();
      toast('Added');
      await rerender();
      document.querySelector('[data-form=tx] [name=description]')?.focus();
    } catch (err) {
      toastError(err);
    }
  });

  let searchTimer;
  root.querySelector('.ledger [name=q]')?.addEventListener('input', (e) => {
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
    'ledger-filter': (el) => {
      ledgerFilter = el.dataset.filter;
      rerender();
    },
    estimate: () => {
      if (missingProfile) {
        toast('Add where you live and your income first.', { tone: 'danger' });
        location.hash = '#/money/setup';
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
    'edit-category': (el) => {
      const c = categories.find((x) => String(x.id) === el.dataset.id);
      if (!c) return;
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
      const t = txs.find((x) => String(x.id) === el.dataset.id);
      if (!(await confirmDialog(`Delete ${t?.description ? `"${t.description}"` : 'this entry'}${t ? `, ${money(t.amount_cents)}` : ''} from the ledger?`))) return;
      await api.del(`/api/transactions/${el.dataset.id}`);
      rerender();
    },
  });
}

export function leave() {
  ledgerSearch = '';
  ledgerFilter = 'all';
  appliedSearch = null; // the same entry opened from Search again filters again
}
