import { NotFoundError, UserError } from './errors.js';
import { getSettings } from './settings.js';
import { currentMonth, monthBounds, nowLocal, parseDate, parseMonth, todayLocal } from './time.js';
import { cents, has, int, oneOf, str } from './validate.js';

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

export function createCategory(db, input) {
  const name = str(input.name, 'name', { max: 60, required: true });
  const kind = oneOf(input.kind ?? 'expense', 'kind', ['expense', 'income']);
  const limit = input.monthly_limit == null || input.monthly_limit === '' || Number(input.monthly_limit) === 0 ? 0 : cents(input.monthly_limit, 'monthly_limit');
  if (db.prepare('SELECT 1 FROM budget_categories WHERE name = ? COLLATE NOCASE').get(name)) {
    throw new UserError(`a category named "${name}" already exists`);
  }
  const { lastInsertRowid } = db
    .prepare('INSERT INTO budget_categories (name, kind, monthly_limit_cents) VALUES (?, ?, ?)')
    .run(name, kind, limit);
  return getCategory(db, Number(lastInsertRowid));
}

export function updateCategory(db, id, patch) {
  const cat = getCategory(db, id);
  const fields = {};
  if (has(patch, 'name')) fields.name = str(patch.name, 'name', { max: 60, required: true });
  if (has(patch, 'kind')) fields.kind = oneOf(patch.kind, 'kind', ['expense', 'income']);
  if (has(patch, 'monthly_limit')) {
    fields.monthly_limit_cents = patch.monthly_limit === '' || Number(patch.monthly_limit) === 0 ? 0 : cents(patch.monthly_limit, 'monthly_limit');
  }
  if (has(patch, 'archived')) fields.archived = patch.archived ? 1 : 0;
  const keys = Object.keys(fields);
  if (!keys.length) throw new UserError('nothing to update');
  db.prepare(`UPDATE budget_categories SET ${keys.map((k) => `${k} = :${k}`).join(', ')} WHERE id = :id`).run({ ...fields, id: cat.id });
  return getCategory(db, cat.id);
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

export function listTransactions(db, month) {
  const { first, last } = monthBounds(parseMonth(month));
  return db.prepare(`${TX_SELECT} WHERE x.date BETWEEN ? AND ? ORDER BY x.date DESC, x.id DESC`).all(first, last);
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

export function budgetSummary(db, month = currentMonth()) {
  parseMonth(month);
  const { first, last } = monthBounds(month);
  const settings = getSettings(db);
  const categories = listCategories(db, { includeArchived: true });
  const totals = db
    .prepare(
      `SELECT category_id, kind, SUM(amount_cents) AS total FROM transactions
       WHERE date BETWEEN ? AND ? GROUP BY category_id, kind`,
    )
    .all(first, last);

  let income = 0;
  let expense = 0;
  const byCat = new Map();
  for (const r of totals) {
    if (r.kind === 'income') income += r.total;
    else expense += r.total;
    const key = r.category_id ?? 'none';
    const entry = byCat.get(key) ?? { expense: 0, income: 0 };
    entry[r.kind] += r.total;
    byCat.set(key, entry);
  }

  const rows = categories
    .filter((c) => !c.archived || byCat.has(c.id))
    .map((c) => {
      const t = byCat.get(c.id) ?? { expense: 0, income: 0 };
      const spent = c.kind === 'income' ? t.income : t.expense;
      return {
        id: c.id,
        name: c.name,
        kind: c.kind,
        limit_cents: c.monthly_limit_cents,
        amount_cents: spent,
        remaining_cents: c.kind === 'expense' && c.monthly_limit_cents ? c.monthly_limit_cents - spent : null,
        over_limit: c.kind === 'expense' && c.monthly_limit_cents > 0 && spent > c.monthly_limit_cents,
      };
    });

  const budgeted = categories.filter((c) => c.kind === 'expense' && !c.archived).reduce((s, c) => s + c.monthly_limit_cents, 0);
  const bills = listBills(db, month);
  const daily = {};
  for (const r of db
    .prepare('SELECT date, kind, SUM(amount_cents) AS total FROM transactions WHERE date BETWEEN ? AND ? GROUP BY date, kind')
    .all(first, last)) {
    daily[r.date] ??= { expense_cents: 0, income_cents: 0 };
    daily[r.date][`${r.kind}_cents`] = r.total;
  }

  return {
    month,
    currency: settings.currency,
    income_cents: income,
    expense_cents: expense,
    net_cents: income - expense,
    budgeted_cents: budgeted,
    budget_remaining_cents: budgeted ? budgeted - expense : null,
    uncategorized_expense_cents: byCat.get('none')?.expense ?? 0,
    categories: rows,
    bills,
    bills_unpaid_cents: bills.filter((b) => !b.paid).reduce((s, b) => s + b.amount_cents, 0),
    daily,
  };
}

