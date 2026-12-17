import { transaction } from '../db.js';
import { NotFoundError, UserError } from './errors.js';
import { getSettings } from './settings.js';
import { currentMonth, monthBounds, nowLocal, parseDate, parseMonth, todayLocal } from './time.js';
import { cents, centsOrZero, has, int, oneOf, str } from './validate.js';

// ---------- categories ----------

export function listCategories(db, { includeArchived = false } = {}) {
  return db
    .prepare(`SELECT * FROM budget_categories ${includeArchived ? '' : 'WHERE archived = 0'} ORDER BY kind DESC, name`)
    .all();
}

function getCategory(db, id) {
  const row = db.prepare('SELECT * FROM budget_categories WHERE id = ?').get(int(id, 'category id'));
  if (!row) throw new NotFoundError('Category', id);
  return row;
}

/** Finds a category by id or (case-insensitive) name. */
export function resolveCategory(db, { category_id, category } = {}) {
  if (category_id != null && category_id !== '') return getCategory(db, category_id);
  if (category == null || category === '') return null;
  const name = String(category).trim();
  const row = db.prepare('SELECT * FROM budget_categories WHERE name = ? COLLATE NOCASE').get(name);
  if (!row) {
    const names = listCategories(db).map((c) => c.name).join(', ');
    throw new UserError(`no budget category named "${name}". Existing categories: ${names}`);
  }
  return row;
}

/** Zero, empty or missing means "no estimate". "monthly_limit" is the old name. */
function estimateCents(input) {
  const v = has(input, 'monthly_estimate') ? input.monthly_estimate : input.monthly_limit;
  if (v === undefined) return undefined;
  return centsOrZero(v, 'monthly_estimate');
}

export function createCategory(db, input, { source = 'user', clock } = {}) {
  const name = str(input.name, 'name', { max: 60, required: true });
  const kind = oneOf(input.kind ?? 'expense', 'kind', ['expense', 'income']);
  const estimate = estimateCents(input) ?? 0;
  const note = str(input.estimate_note, 'estimate_note', { max: 2000 });
  const existing = db.prepare('SELECT * FROM budget_categories WHERE name = ? COLLATE NOCASE').get(name);
  if (existing && !existing.archived) throw new UserError(`a category named "${name}" already exists`);
  if (existing) {
    // Deleting a category with history only archives it, so "adding it again" brings it back.
    db.prepare(
      `UPDATE budget_categories SET archived = 0, kind = ?, monthly_estimate_cents = ?, estimate_note = ?, estimate_source = ?, estimated_at = ? WHERE id = ?`,
    ).run(kind, estimate, note, source, estimate ? nowLocal(clock) : null, existing.id);
    return getCategory(db, existing.id);
  }
  const { lastInsertRowid } = db
    .prepare(
      `INSERT INTO budget_categories (name, kind, monthly_estimate_cents, estimate_note, estimate_source, estimated_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    )
    .run(name, kind, estimate, note, source, estimate ? nowLocal(clock) : null);
  return getCategory(db, Number(lastInsertRowid));
}

export function updateCategory(db, id, patch) {
  const cat = getCategory(db, id);
  const fields = {};
  if (has(patch, 'name')) {
    fields.name = str(patch.name, 'name', { max: 60, required: true });
    if (db.prepare('SELECT 1 FROM budget_categories WHERE name = ? COLLATE NOCASE AND id != ?').get(fields.name, cat.id)) {
      throw new UserError(`a category named "${fields.name}" already exists`);
    }
  }
  if (has(patch, 'kind')) fields.kind = oneOf(patch.kind, 'kind', ['expense', 'income']);
  const estimate = estimateCents(patch);
  if (estimate !== undefined) {
    fields.monthly_estimate_cents = estimate;
    fields.estimate_source = 'user';
    fields.estimated_at = nowLocal();
  }
  if (has(patch, 'estimate_note')) fields.estimate_note = str(patch.estimate_note, 'estimate_note', { max: 2000 });
  if (has(patch, 'archived')) fields.archived = patch.archived ? 1 : 0;
  const keys = Object.keys(fields);
  if (!keys.length) throw new UserError('nothing to update');
  db.prepare(`UPDATE budget_categories SET ${keys.map((k) => `${k} = :${k}`).join(', ')} WHERE id = :id`).run({ ...fields, id: cat.id });
  return getCategory(db, cat.id);
}

/**
 * Saves expected monthly spending per category (beyond fixed bills), with the
 * reasoning. Used by Claude. Missing categories are created if asked.
 */
export function setEstimates(db, estimates, { source = 'claude', createMissing = true, clock } = {}) {
  if (!Array.isArray(estimates) || !estimates.length) throw new UserError('estimates must be a non-empty list');
  const now = nowLocal(clock);
  const saved = [];
  transaction(db, () => {
    for (const [i, e] of estimates.entries()) {
      if (!e || typeof e !== 'object') throw new UserError(`estimates[${i}] must be an object with category and amount`);
      const name = str(e.category, `estimates[${i}].category`, { max: 60, required: true });
      const amount = centsOrZero(e.amount, `estimates[${i}].amount`);
      const note = str(e.note, `estimates[${i}].note`, { max: 2000 });
      let cat = db.prepare('SELECT * FROM budget_categories WHERE name = ? COLLATE NOCASE').get(name);
      if (!cat) {
        if (!createMissing) throw new UserError(`no budget category named "${name}"`);
        const { lastInsertRowid } = db.prepare("INSERT INTO budget_categories (name, kind) VALUES (?, 'expense')").run(name);
        cat = getCategory(db, Number(lastInsertRowid));
      }
      if (cat.kind !== 'expense') throw new UserError(`"${cat.name}" is an income category. Set income in the budget profile instead.`);
      db.prepare(
        `UPDATE budget_categories SET monthly_estimate_cents = ?, estimate_note = ?, estimate_source = ?, estimated_at = ?, archived = 0 WHERE id = ?`,
      ).run(amount, note, source, now, cat.id);
      saved.push(getCategory(db, cat.id));
    }
  });
  return { saved };
}

/** Deletes an unused category; archives one that has history. */
export function deleteCategory(db, id) {
  const cat = getCategory(db, id);
  const used =
    db.prepare('SELECT 1 FROM transactions WHERE category_id = ? LIMIT 1').get(cat.id) ||
    db.prepare('SELECT 1 FROM bills WHERE category_id = ? LIMIT 1').get(cat.id);
  if (used) {
    db.prepare('UPDATE budget_categories SET archived = 1 WHERE id = ?').run(cat.id);
    return { archived: true };
  }
  db.prepare('DELETE FROM budget_categories WHERE id = ?').run(cat.id);
  return { deleted: true };
}

// ---------- transactions ----------

const TX_SELECT = `
  SELECT x.*, c.name AS category_name, b.name AS bill_name
  FROM transactions x
  LEFT JOIN budget_categories c ON c.id = x.category_id
  LEFT JOIN bills b ON b.id = x.bill_id
`;

/** The ledger for a month. Filters: uncategorized only, category name, text search. */
export function listTransactions(db, month, { uncategorized = false, category, search, limit = 500 } = {}) {
  const { first, last } = monthBounds(parseMonth(month));
  const where = ['x.date BETWEEN :first AND :last'];
  const p = { first, last, limit: int(limit, 'limit', { min: 1, max: 2000 }) };
  if (uncategorized) where.push('x.category_id IS NULL');
  if (category) {
    where.push('x.category_id = :cat');
    p.cat = resolveCategory(db, { category }).id;
  }
  if (search) {
    where.push("x.description LIKE :q ESCAPE '\\'");
    p.q = `%${String(search).replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
  }
  return db.prepare(`${TX_SELECT} WHERE ${where.join(' AND ')} ORDER BY x.date DESC, x.id DESC LIMIT :limit`).all(p);
}

/** Sets categories on many ledger entries at once. All-or-nothing. */
export function categorizeTransactions(db, items) {
  if (!Array.isArray(items) || !items.length) throw new UserError('items must be a non-empty list');
  if (items.length > 500) throw new UserError('at most 500 items per call');
  // Check and write under one lock: a category deleted in between must not slip through.
  return transaction(db, () => {
    const plan = items.map((it, i) => {
      if (!it || typeof it !== 'object') throw new UserError(`items[${i}] must be an object with id and category`);
      const tx = getTransaction(db, it.id);
      const cat = resolveCategory(db, { category: it.category, category_id: it.category_id });
      if (!cat) throw new UserError(`items[${i}]: give a category`);
      return [tx.id, cat.id];
    });
    for (const [id, cat] of plan) db.prepare('UPDATE transactions SET category_id = ? WHERE id = ?').run(cat, id);
    return { updated: plan.length };
  });
}

function getTransaction(db, id) {
  const row = db.prepare(`${TX_SELECT} WHERE x.id = ?`).get(int(id, 'transaction id'));
  if (!row) throw new NotFoundError('Transaction', id);
  return row;
}

export function addTransaction(db, input, { clock } = {}) {
  const category = resolveCategory(db, input);
  const kind = oneOf(input.kind ?? category?.kind ?? 'expense', 'kind', ['expense', 'income']);
  const date = input.date ? parseDate(input.date, 'date') : todayLocal(clock);
  const amount = cents(input.amount, 'amount');
  const description = str(input.description, 'description', { max: 300 });
  const billId = input.bill_id == null ? null : int(input.bill_id, 'bill_id');
  const { lastInsertRowid } = db
    .prepare(
      `INSERT INTO transactions (date, kind, amount_cents, category_id, description, bill_id, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(date, kind, amount, category?.id ?? null, description, billId, nowLocal(clock));
  return getTransaction(db, Number(lastInsertRowid));
}

export function updateTransaction(db, id, patch) {
  const existing = getTransaction(db, id);
  const fields = {};
  if (has(patch, 'date')) fields.date = parseDate(patch.date, 'date');
  if (has(patch, 'kind')) fields.kind = oneOf(patch.kind, 'kind', ['expense', 'income']);
  if (has(patch, 'amount')) fields.amount_cents = cents(patch.amount, 'amount');
  if (has(patch, 'description')) fields.description = str(patch.description, 'description', { max: 300 });
  if (has(patch, 'category_id') || has(patch, 'category')) fields.category_id = resolveCategory(db, patch)?.id ?? null;
  const keys = Object.keys(fields);
  if (!keys.length) throw new UserError('nothing to update');
  db.prepare(`UPDATE transactions SET ${keys.map((k) => `${k} = :${k}`).join(', ')} WHERE id = :id`).run({ ...fields, id: existing.id });
  return getTransaction(db, existing.id);
}

export function deleteTransaction(db, id) {
  const { changes } = db.prepare('DELETE FROM transactions WHERE id = ?').run(int(id, 'transaction id'));
  if (!changes) throw new NotFoundError('Transaction', id);
  return { deleted: true };
}

// ---------- bills (recurring monthly) ----------

function billDueDate(month, dueDay) {
  const { days } = monthBounds(month);
  return `${month}-${String(Math.min(dueDay, days)).padStart(2, '0')}`;
}

/** Bills with this month's due date and whether a payment was logged. */
export function listBills(db, month = currentMonth(), { includeInactive = false } = {}) {
  parseMonth(month);
  const { first, last } = monthBounds(month);
  return db
    .prepare(
      `SELECT b.*, c.name AS category_name,
         (SELECT x.id FROM transactions x WHERE x.bill_id = b.id AND x.date BETWEEN :first AND :last LIMIT 1) AS paid_transaction_id
       FROM bills b LEFT JOIN budget_categories c ON c.id = b.category_id
       ${includeInactive ? '' : 'WHERE b.active = 1'}
       ORDER BY b.due_day, b.name`,
    )
    .all({ first, last })
    .map((b) => ({ ...b, due_date: billDueDate(month, b.due_day), paid: b.paid_transaction_id != null }));
}

function getBill(db, id) {
  const row = db.prepare('SELECT * FROM bills WHERE id = ?').get(int(id, 'bill id'));
  if (!row) throw new NotFoundError('Bill', id);
  return row;
}

export function createBill(db, input, { clock } = {}) {
  const name = str(input.name, 'name', { max: 100, required: true });
  const amount = cents(input.amount, 'amount');
  const dueDay = int(input.due_day, 'due_day', { min: 1, max: 31 });
  const category = resolveCategory(db, input);
  const { lastInsertRowid } = db
    .prepare('INSERT INTO bills (name, amount_cents, due_day, category_id, active, created_at) VALUES (?, ?, ?, ?, 1, ?)')
    .run(name, amount, dueDay, category?.id ?? null, nowLocal(clock));
  return getBill(db, Number(lastInsertRowid));
}

export function updateBill(db, id, patch) {
  const bill = getBill(db, id);
  const fields = {};
  if (has(patch, 'name')) fields.name = str(patch.name, 'name', { max: 100, required: true });
  if (has(patch, 'amount')) fields.amount_cents = cents(patch.amount, 'amount');
  if (has(patch, 'due_day')) fields.due_day = int(patch.due_day, 'due_day', { min: 1, max: 31 });
  if (has(patch, 'category_id') || has(patch, 'category')) fields.category_id = resolveCategory(db, patch)?.id ?? null;
  if (has(patch, 'active')) fields.active = patch.active ? 1 : 0;
  const keys = Object.keys(fields);
  if (!keys.length) throw new UserError('nothing to update');
  db.prepare(`UPDATE bills SET ${keys.map((k) => `${k} = :${k}`).join(', ')} WHERE id = :id`).run({ ...fields, id: bill.id });
  return getBill(db, bill.id);
}

export function deleteBill(db, id) {
  const { changes } = db.prepare('DELETE FROM bills WHERE id = ?').run(int(id, 'bill id'));
  if (!changes) throw new NotFoundError('Bill', id);
  return { deleted: true };
}

/** Logs a payment for a bill in the given month (idempotent per month). */
export function payBill(db, id, { month = currentMonth(), date, amount } = {}, { clock } = {}) {
  const bill = getBill(db, id);
  parseMonth(month);
  const already = listBills(db, month, { includeInactive: true }).find((b) => b.id === bill.id);
  if (already?.paid) throw new UserError(`${bill.name} is already marked paid for ${month}`);
  return addTransaction(
    db,
    {
      date: date ?? billDueDate(month, bill.due_day),
      kind: 'expense',
      amount: amount ?? bill.amount_cents / 100,
      category_id: bill.category_id,
      description: bill.name,
      bill_id: bill.id,
    },
    { clock },
  );
}

// ---------- summary ----------

/**
 * The month as planned (income from your profile, fixed bills, Claude's or
 * your estimates) next to what actually happened in the ledger.
 */
export function budgetSummary(db, month = currentMonth()) {
  parseMonth(month);
  const { first, last } = monthBounds(month);
  const settings = getSettings(db);
  const profile = settings.budget_profile;
  const categories = listCategories(db, { includeArchived: true });
  const totals = db
    .prepare(
      `SELECT category_id, kind, SUM(amount_cents) AS total, COUNT(*) AS n FROM transactions
       WHERE date BETWEEN ? AND ? GROUP BY category_id, kind`,
    )
    .all(first, last);
  const bills = listBills(db, month);

  let income = 0;
  let expense = 0;
  const byCat = new Map();
  for (const r of totals) {
    if (r.kind === 'income') income += r.total;
    else expense += r.total;
    const key = r.category_id ?? 'none';
    const entry = byCat.get(key) ?? { expense: 0, income: 0, count: 0 };
    entry[r.kind] += r.total;
    entry.count += r.n;
    byCat.set(key, entry);
  }
  const fixedByCat = new Map();
  for (const b of bills) fixedByCat.set(b.category_id ?? 'none', (fixedByCat.get(b.category_id ?? 'none') ?? 0) + b.amount_cents);

  const row = (c, key) => {
    const t = byCat.get(key) ?? { expense: 0, income: 0, count: 0 };
    const actual = c.kind === 'income' ? t.income : t.expense;
    const fixed = fixedByCat.get(key) ?? 0;
    const estimate = c.monthly_estimate_cents ?? 0;
    const planned = c.kind === 'expense' ? fixed + estimate : null;
    return {
      id: c.id,
      name: c.name,
      kind: c.kind,
      fixed_cents: fixed,
      estimate_cents: estimate,
      estimate_note: c.estimate_note ?? '',
      estimate_source: c.estimate_source ?? 'user',
      estimated_at: c.estimated_at ?? null,
      planned_cents: planned,
      actual_cents: actual,
      transactions: t.count,
      remaining_cents: planned ? planned - actual : null,
      over: c.kind === 'expense' && planned > 0 && actual > planned,
    };
  };
  const rows = categories
    .filter((c) => !c.archived || byCat.has(c.id) || fixedByCat.has(c.id))
    .map((c) => row(c, c.id));
  if (byCat.has('none') || fixedByCat.has('none')) {
    rows.push(row({ id: null, name: 'Uncategorized', kind: 'expense', monthly_estimate_cents: 0 }, 'none'));
  }

  const fixed = bills.reduce((sum, b) => sum + b.amount_cents, 0);
  const estimated = categories.filter((c) => c.kind === 'expense' && !c.archived).reduce((sum, c) => sum + c.monthly_estimate_cents, 0);
  const plannedIncome = profile.monthly_income_cents;
  const daily = {};
  for (const r of db
    .prepare('SELECT date, kind, SUM(amount_cents) AS total FROM transactions WHERE date BETWEEN ? AND ? GROUP BY date, kind')
    .all(first, last)) {
    daily[r.date] ??= { expense_cents: 0, income_cents: 0 };
    daily[r.date][`${r.kind}_cents`] = r.total;
  }
  const uncategorized = byCat.get('none') ?? { expense: 0, income: 0, count: 0 };

  return {
    month,
    currency: settings.currency,
    profile,
    plan: {
      income_cents: plannedIncome,
      fixed_cents: fixed,
      estimated_cents: estimated,
      leftover_cents: plannedIncome ? plannedIncome - fixed - estimated : null,
      has_estimates: estimated > 0,
    },
    actual: {
      income_cents: income,
      expense_cents: expense,
      net_cents: income - expense,
      uncategorized_count: uncategorized.count,
      uncategorized_cents: uncategorized.expense + uncategorized.income,
    },
    // Planned spending minus actual spending so far (positive means room left).
    // Bills alone are not a spending plan: with no estimates every other
    // purchase would read as overspending, so there is no figure until then.
    remaining_cents: estimated ? fixed + estimated - expense : null,
    categories: rows,
    bills,
    bills_unpaid_cents: bills.filter((b) => !b.paid).reduce((sum, b) => sum + b.amount_cents, 0),
    daily,
  };
}

/** Spending per category for recent months, so estimates can follow reality. */
export function spendingHistory(db, { months = 3, before = currentMonth() } = {}) {
  const n = int(months, 'months', { min: 1, max: 24 });
  const list = [];
  let m = parseMonth(before);
  for (let i = 0; i < n; i++) {
    const [y, mo] = m.split('-').map(Number);
    m = mo === 1 ? `${y - 1}-12` : `${y}-${String(mo - 1).padStart(2, '0')}`;
    const { first, last } = monthBounds(m);
    const rows = db
      .prepare(
        `SELECT COALESCE(c.name, 'Uncategorized') AS category, x.kind, SUM(x.amount_cents) AS total_cents, COUNT(*) AS transactions
         FROM transactions x LEFT JOIN budget_categories c ON c.id = x.category_id
         WHERE x.date BETWEEN ? AND ? GROUP BY category, x.kind ORDER BY total_cents DESC`,
      )
      .all(first, last);
    list.push({ month: m, categories: rows, expense_cents: rows.filter((r) => r.kind === 'expense').reduce((s, r) => s + r.total_cents, 0) });
  }
  return { months: list };
}
