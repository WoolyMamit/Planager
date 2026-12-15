// SQLite storage shared by the web app and the Claude Desktop MCP server.
// Both processes open the same file; WAL mode plus a busy timeout lets them
// read and write concurrently without stepping on each other.

import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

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

export function defaultDbPath() {
  if (process.env.PLANAGER_DB) return path.resolve(process.env.PLANAGER_DB);
  return path.join(os.homedir(), '.planager', 'planager.db');
}

const MIGRATIONS = [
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
];

const DEFAULT_CATEGORIES = [
  ['Income', 'income', 0],
  ['Housing', 'expense', 0],
  ['Utilities', 'expense', 0],
  ['Groceries', 'expense', 0],
  ['Dining out', 'expense', 0],
  ['Transportation', 'expense', 0],
  ['Health', 'expense', 0],
  ['Entertainment', 'expense', 0],
  ['Shopping', 'expense', 0],
  ['Savings', 'expense', 0],
  ['Other', 'expense', 0],
];

function migrate(db) {
  const { user_version: version } = db.prepare('PRAGMA user_version').get();
  for (let v = version; v < MIGRATIONS.length; v++) {
    db.exec('BEGIN');
    try {
      db.exec(MIGRATIONS[v]);
      if (v === 0) {
        const insert = db.prepare(
          'INSERT INTO budget_categories (name, kind, monthly_limit_cents) VALUES (?, ?, ?)',
        );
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
  migrate(db);
  db.file = file;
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
