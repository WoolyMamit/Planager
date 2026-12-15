// SQLite storage shared by the web app and the Claude Desktop MCP server.
// Both processes open the same file; WAL mode plus a busy timeout lets them
// read and write concurrently without stepping on each other.

import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { backupDatabase } from './backup.js';

const require = createRequire(import.meta.url);

// node:sqlite prints an ExperimentalWarning on load. It is harmless, but it
// clutters the terminal and Claude Desktop's MCP log, so filter just that one.
function loadSqlite() {
  const original = process.emitWarning;
  process.emitWarning = function (warning, ...rest) {
    const text = typeof warning === 'string' ? warning : warning?.message;
    if (text && text.includes('SQLite')) return;
    return original.call(this, warning, ...rest);
  };
  try {
    return require('node:sqlite');
  } finally {
    process.emitWarning = original;
  }
}

const { DatabaseSync } = loadSqlite();

/** Folder for task attachments: next to the database so one backup covers both. */
export function filesDir(dbFile) {
  const file = path.resolve(dbFile);
  const base = path.basename(file).replace(/\.db$/i, '');
  return path.join(path.dirname(file), base === 'planager' ? 'files' : `${base}-files`);
}

export function defaultDbPath() {
  if (process.env.PLANAGER_DB) return path.resolve(process.env.PLANAGER_DB);
  return path.join(os.homedir(), '.planager', 'planager.db');
}

export const MIGRATIONS = [
  // v1
  `
  CREATE TABLE settings (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );

  CREATE TABLE goals (
    id            INTEGER PRIMARY KEY,
    title         TEXT NOT NULL,
    description   TEXT NOT NULL DEFAULT '',
    kind          TEXT NOT NULL DEFAULT 'tasks' CHECK (kind IN ('tasks', 'numeric')),
    target_value  REAL,
    current_value REAL NOT NULL DEFAULT 0,
    unit          TEXT NOT NULL DEFAULT '',
    target_date   TEXT,
    status        TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'completed', 'archived')),
    created_at    TEXT NOT NULL,
    completed_at  TEXT
  );

  CREATE TABLE tasks (
    id               INTEGER PRIMARY KEY,
    title            TEXT NOT NULL,
    notes            TEXT NOT NULL DEFAULT '',
    due_date         TEXT,
    estimate_minutes INTEGER,
    priority         INTEGER NOT NULL DEFAULT 2 CHECK (priority BETWEEN 1 AND 4),
    status           TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'done', 'dropped')),
    goal_id          INTEGER REFERENCES goals(id) ON DELETE SET NULL,
    plan             TEXT NOT NULL DEFAULT '',
    created_at       TEXT NOT NULL,
    completed_at     TEXT
  );
  CREATE INDEX tasks_status ON tasks(status);
  CREATE INDEX tasks_due ON tasks(due_date);

  -- Time blocks on the calendar. kind='task' is a work session (optionally
  -- tied to a task); kind='event' is a fixed commitment that blocks time.
  CREATE TABLE blocks (
    id         INTEGER PRIMARY KEY,
    kind       TEXT NOT NULL CHECK (kind IN ('task', 'event')),
    task_id    INTEGER REFERENCES tasks(id) ON DELETE CASCADE,
    title      TEXT NOT NULL,
    start_at   TEXT NOT NULL,
    end_at     TEXT NOT NULL,
    notes      TEXT NOT NULL DEFAULT '',
    source     TEXT NOT NULL DEFAULT 'user' CHECK (source IN ('user', 'claude')),
    status     TEXT NOT NULL DEFAULT 'planned' CHECK (status IN ('planned', 'done', 'skipped')),
    created_at TEXT NOT NULL,
    CHECK (end_at > start_at)
  );
  CREATE INDEX blocks_start ON blocks(start_at);
  CREATE INDEX blocks_task ON blocks(task_id);

  CREATE TABLE budget_categories (
    id                  INTEGER PRIMARY KEY,
    name                TEXT NOT NULL UNIQUE COLLATE NOCASE,
    kind                TEXT NOT NULL DEFAULT 'expense' CHECK (kind IN ('expense', 'income')),
    monthly_limit_cents INTEGER NOT NULL DEFAULT 0 CHECK (monthly_limit_cents >= 0),
    archived            INTEGER NOT NULL DEFAULT 0
  );

  CREATE TABLE bills (
    id           INTEGER PRIMARY KEY,
    name         TEXT NOT NULL,
    amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
    due_day      INTEGER NOT NULL CHECK (due_day BETWEEN 1 AND 31),
    category_id  INTEGER REFERENCES budget_categories(id) ON DELETE SET NULL,
    active       INTEGER NOT NULL DEFAULT 1,
    created_at   TEXT NOT NULL
  );

  CREATE TABLE transactions (
    id           INTEGER PRIMARY KEY,
    date         TEXT NOT NULL,
    kind         TEXT NOT NULL DEFAULT 'expense' CHECK (kind IN ('expense', 'income')),
    amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
    category_id  INTEGER REFERENCES budget_categories(id) ON DELETE SET NULL,
    description  TEXT NOT NULL DEFAULT '',
    bill_id      INTEGER REFERENCES bills(id) ON DELETE SET NULL,
    created_at   TEXT NOT NULL
  );
  CREATE INDEX transactions_date ON transactions(date);
  `,

  // v2: task definitions with files and estimates, recurring events, pinned
  // sessions, goal check-ins, and Claude's budget estimates.
  `
  ALTER TABLE tasks RENAME COLUMN notes TO description;
  -- estimate_minutes stays yours. Claude adds its own estimate next to it.
  ALTER TABLE tasks ADD COLUMN claude_estimate_minutes INTEGER;
  ALTER TABLE tasks ADD COLUMN estimate_note TEXT NOT NULL DEFAULT '';
  -- How long it really took, entered when you finish. Feeds future estimates.
  ALTER TABLE tasks ADD COLUMN actual_minutes INTEGER;
  ALTER TABLE tasks ADD COLUMN planned_at TEXT;

  CREATE TABLE task_files (
    id          INTEGER PRIMARY KEY,
    task_id     INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
    name        TEXT NOT NULL,
    stored_name TEXT NOT NULL,
    mime        TEXT NOT NULL DEFAULT '',
    size        INTEGER NOT NULL,
    created_at  TEXT NOT NULL
  );
  CREATE INDEX task_files_task ON task_files(task_id);

  -- A session you moved or resized yourself. Claude leaves it alone.
  ALTER TABLE blocks ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0;

  -- Repeating blocked-out time. Occurrences are computed, not stored.
  CREATE TABLE recurring_events (
    id            INTEGER PRIMARY KEY,
    title         TEXT NOT NULL,
    freq          TEXT NOT NULL CHECK (freq IN ('daily', 'weekly', 'monthly')),
    interval      INTEGER NOT NULL DEFAULT 1 CHECK (interval BETWEEN 1 AND 52),
    weekdays      TEXT NOT NULL DEFAULT '',
    month_day     INTEGER CHECK (month_day BETWEEN 1 AND 31),
    month_week    INTEGER CHECK (month_week IN (1, 2, 3, 4, -1)),
    month_weekday TEXT,
    start_time    TEXT NOT NULL,
    end_time      TEXT NOT NULL,
    start_date    TEXT NOT NULL,
    end_date      TEXT,
    skip_dates    TEXT NOT NULL DEFAULT '',
    notes         TEXT NOT NULL DEFAULT '',
    created_at    TEXT NOT NULL,
    CHECK (end_time > start_time)
  );

  CREATE TABLE goal_checkins (
    id         INTEGER PRIMARY KEY,
    goal_id    INTEGER NOT NULL REFERENCES goals(id) ON DELETE CASCADE,
    date       TEXT NOT NULL,
    note       TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE INDEX goal_checkins_goal ON goal_checkins(goal_id, date);

  -- Expected monthly spending per category beyond fixed bills, and why.
  ALTER TABLE budget_categories RENAME COLUMN monthly_limit_cents TO monthly_estimate_cents;
  ALTER TABLE budget_categories ADD COLUMN estimate_note TEXT NOT NULL DEFAULT '';
  ALTER TABLE budget_categories ADD COLUMN estimate_source TEXT NOT NULL DEFAULT 'user';
  ALTER TABLE budget_categories ADD COLUMN estimated_at TEXT;
  `,
];

const DEFAULT_CATEGORIES = [
  ['Income', 'income'],
  ['Housing', 'expense'],
  ['Utilities', 'expense'],
  ['Phone and internet', 'expense'],
  ['Groceries', 'expense'],
  ['Dining out', 'expense'],
  ['Transportation', 'expense'],
  ['Insurance', 'expense'],
  ['Health', 'expense'],
  ['Personal care', 'expense'],
  ['Subscriptions', 'expense'],
  ['Entertainment', 'expense'],
  ['Shopping', 'expense'],
  ['Gifts and giving', 'expense'],
  ['Debt payments', 'expense'],
  ['Savings', 'expense'],
  ['Other', 'expense'],
];

function migrate(db) {
  const { user_version: version } = db.prepare('PRAGMA user_version').get();
  // An existing database about to be upgraded: copy it first. There is no way back otherwise.
  if (version > 0 && version < MIGRATIONS.length) backupDatabase(db, { reason: `before-v${MIGRATIONS.length}` });
  for (let v = version; v < MIGRATIONS.length; v++) {
    db.exec('BEGIN');
    try {
      db.exec(MIGRATIONS[v]);
      if (v === 0) {
        const insert = db.prepare('INSERT INTO budget_categories (name, kind) VALUES (?, ?)');
        for (const c of DEFAULT_CATEGORIES) insert.run(...c);
      }
      db.exec(`PRAGMA user_version = ${v + 1}`);
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  }
}

/** Opens (creating if needed) the planner database. Pass ':memory:' for tests. */
export function openDb(file = defaultDbPath()) {
  if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec('PRAGMA busy_timeout = 5000');
  if (file !== ':memory:') db.exec('PRAGMA journal_mode = WAL');
  db.exec('PRAGMA foreign_keys = ON');
  db.file = file;
  db.filesDir = file === ':memory:' ? null : filesDir(file);
  migrate(db);
  return db;
}

/** Runs fn inside a transaction. node:sqlite has no built-in helper for this. */
export function transaction(db, fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

/** Changes whenever *another* connection (e.g. the MCP server) commits. */
export function dataVersion(db) {
  return db.prepare('PRAGMA data_version').get().data_version;
}
