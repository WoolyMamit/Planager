// SQLite storage shared by the app and the tool server the Ask Claude panel uses.
// Both processes open the same file. WAL mode plus a busy timeout lets them
// read and write at the same time, and every change runs in transaction()
// so one process never overwrites what another just wrote.

import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { backupDatabase } from './backup.js';

const require = createRequire(import.meta.url);

// node:sqlite prints an ExperimentalWarning on load. It is harmless, but it
// clutters the terminal and Claude Code's MCP log, so filter just that one.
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
  return path.join(path.dirname(file), base === 'compass' || base === 'planager' ? 'files' : `${base}-files`);
}

/** Where a new install keeps its data. */
export const dataHome = (home = os.homedir()) => path.join(home, '.compass');
/** Where the app kept its data while it was called Planager. */
export const legacyDbPath = (home = os.homedir()) => path.join(home, '.planager', 'planager.db');

/**
 * The planner file. COMPASS_DB wins, then PLANAGER_DB from before the rename.
 * A planner made under the old name stays where it is: moving it while Claude
 * Desktop has it open could split your data into two files.
 */
export function defaultDbPath({ env = process.env, home = os.homedir() } = {}) {
  const chosen = env.COMPASS_DB || env.PLANAGER_DB;
  if (chosen) return path.resolve(chosen);
  const current = path.join(dataHome(home), 'compass.db');
  const legacy = legacyDbPath(home);
  if (!fs.existsSync(current) && fs.existsSync(legacy)) return legacy;
  return current;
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

  // v3: every change Claude makes to the map of you (its notes about you),
  // with the text before and after, so you can see it and undo it.
  `
  CREATE TABLE map_changes (
    id      INTEGER PRIMARY KEY,
    at      TEXT NOT NULL,
    folder  TEXT NOT NULL,
    path    TEXT NOT NULL,
    action  TEXT NOT NULL CHECK (action IN ('create', 'append', 'replace', 'rewrite', 'delete', 'undo')),
    before  TEXT,
    after   TEXT,
    reason  TEXT NOT NULL DEFAULT '',
    undone  INTEGER NOT NULL DEFAULT 0,
    undo_of INTEGER
  );
  `,

  // v4 (Compass V2): goals are now projects. Same rows under new names, so
  // tasks, check-ins and measures carry over. Each project can show a picture:
  // '' picks built-in art for it, 'art:<name>' is built-in art the user chose,
  // 'file:<name>' is their own image in the images folder.
  `
  ALTER TABLE goals RENAME TO projects;
  ALTER TABLE goal_checkins RENAME TO project_checkins;
  ALTER TABLE project_checkins RENAME COLUMN goal_id TO project_id;
  ALTER TABLE tasks RENAME COLUMN goal_id TO project_id;
  DROP INDEX goal_checkins_goal;
  CREATE INDEX project_checkins_project ON project_checkins(project_id, date);
  CREATE INDEX tasks_project ON tasks(project_id);
  ALTER TABLE projects ADD COLUMN image TEXT NOT NULL DEFAULT '';
  `,

  // v5: a repeating event may end the next day (a night shift, 22:00-06:00).
  // SQLite cannot change a CHECK, so the table is rebuilt around the new one.
  `
  CREATE TABLE recurring_new (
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
    CHECK (end_time <> start_time)
  );
  INSERT INTO recurring_new SELECT id, title, freq, interval, weekdays, month_day, month_week, month_weekday, start_time, end_time, start_date, end_date, skip_dates, notes, created_at FROM recurring_events;
  DROP TABLE recurring_events;
  ALTER TABLE recurring_new RENAME TO recurring_events;
  `,

  // v6: breaks and semesters, tasks that repeat, and reminders already given.
  // A course is a project that belongs to a semester. Its class times are
  // repeating events that name it, and its final exam is an event on the calendar.
  `
  CREATE TABLE breaks (
    id         INTEGER PRIMARY KEY,
    title      TEXT NOT NULL,
    start_date TEXT NOT NULL,
    end_date   TEXT NOT NULL,
    created_at TEXT NOT NULL,
    CHECK (end_date >= start_date)
  );

  CREATE TABLE semesters (
    id         INTEGER PRIMARY KEY,
    title      TEXT NOT NULL,
    start_date TEXT NOT NULL,
    end_date   TEXT NOT NULL,
    created_at TEXT NOT NULL,
    CHECK (end_date >= start_date)
  );

  ALTER TABLE projects ADD COLUMN semester_id INTEGER REFERENCES semesters(id) ON DELETE SET NULL;
  ALTER TABLE projects ADD COLUMN exam_id INTEGER REFERENCES blocks(id) ON DELETE SET NULL;
  ALTER TABLE recurring_events ADD COLUMN project_id INTEGER REFERENCES projects(id) ON DELETE SET NULL;
  -- 1: stops during breaks, like a class. 0: goes on, like a job.
  ALTER TABLE recurring_events ADD COLUMN pauses INTEGER NOT NULL DEFAULT 0;

  -- A task that comes back once it is finished. repeat_from 'due' keeps to a
  -- schedule: repeat_next is when the next one is due, and repeat_day keeps a
  -- monthly one on the 31st through shorter months. 'done' waits that long
  -- after you finish. repeat_of is the finished task a copy came from.
  ALTER TABLE tasks ADD COLUMN repeat_every INTEGER;
  ALTER TABLE tasks ADD COLUMN repeat_unit TEXT CHECK (repeat_unit IN ('day', 'week', 'month'));
  ALTER TABLE tasks ADD COLUMN repeat_from TEXT CHECK (repeat_from IN ('due', 'done'));
  ALTER TABLE tasks ADD COLUMN repeat_next TEXT;
  ALTER TABLE tasks ADD COLUMN repeat_day INTEGER;
  ALTER TABLE tasks ADD COLUMN repeat_of INTEGER REFERENCES tasks(id) ON DELETE SET NULL;
  CREATE INDEX tasks_repeat_of ON tasks(repeat_of);

  CREATE TABLE reminders_sent (
    key TEXT PRIMARY KEY,
    at  TEXT NOT NULL
  );
  `,

  // v7: due dates from Canvas, and the time of day something is due.
  `
  -- HH:MM. Null means by the end of the day.
  ALTER TABLE tasks ADD COLUMN due_time TEXT;

  -- One row per course in the feed. use 0: you left it out. chosen 1: you
  -- picked its project yourself, so Compass does not guess any more. listed 0:
  -- it has left the feed, as when you drop a class.
  CREATE TABLE canvas_courses (
    id         TEXT PRIMARY KEY,
    code       TEXT NOT NULL,
    project_id INTEGER REFERENCES projects(id) ON DELETE SET NULL,
    use        INTEGER NOT NULL DEFAULT 1,
    chosen     INTEGER NOT NULL DEFAULT 0,
    listed     INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL
  );

  -- One row per due date in the feed, with the values last seen there, so a
  -- change by the teacher can be told from one of yours. A row without a task
  -- is one you deleted, or, with skipped 1, one that never became a task. own 1:
  -- the task is one you had typed in yourself.
  CREATE TABLE canvas_items (
    key       TEXT PRIMARY KEY,
    course_id TEXT REFERENCES canvas_courses(id) ON DELETE CASCADE,
    task_id   INTEGER REFERENCES tasks(id) ON DELETE SET NULL,
    title     TEXT NOT NULL,
    due_date  TEXT NOT NULL,
    due_time  TEXT,
    url       TEXT NOT NULL DEFAULT '',
    details   TEXT NOT NULL DEFAULT '',
    skipped   INTEGER NOT NULL DEFAULT 0,
    gone      INTEGER NOT NULL DEFAULT 0,
    own       INTEGER NOT NULL DEFAULT 0
  );
  CREATE UNIQUE INDEX canvas_items_task ON canvas_items(task_id);

  -- What Overview tells you about since you last pressed Got it.
  CREATE TABLE canvas_news (
    task_id  INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
    kind     TEXT NOT NULL CHECK (kind IN ('new', 'moved', 'gone')),
    was_date TEXT,
    was_time TEXT,
    at       TEXT NOT NULL,
    PRIMARY KEY (task_id, kind)
  );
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

function schemaVersion(db) {
  return db.prepare('PRAGMA user_version').get().user_version;
}

function migrate(db) {
  if (schemaVersion(db) >= MIGRATIONS.length) return;
  // After an update the app and the panel's tool server can open the old
  // database at the same moment. Each upgrade step must run once, so take the
  // write lock first and read the version again under it. A process that waited
  // finds the work done and goes on.
  db.exec('BEGIN IMMEDIATE');
  try {
    const version = schemaVersion(db);
    if (version > 0 && version < MIGRATIONS.length) backupBeforeUpgrade(db);
    for (let v = version; v < MIGRATIONS.length; v++) {
      db.exec(MIGRATIONS[v]);
      if (v === 0) {
        const insert = db.prepare('INSERT INTO budget_categories (name, kind) VALUES (?, ?)');
        for (const c of DEFAULT_CATEGORIES) insert.run(...c);
      }
      db.exec(`PRAGMA user_version = ${v + 1}`);
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

// An existing database about to be upgraded: copy it first. There is no way
// back otherwise. VACUUM cannot run inside a transaction, so a second
// connection reads the copy. The lock this one holds keeps anyone from writing
// in between, so the copy is exactly what the upgrade starts from.
function backupBeforeUpgrade(db) {
  const reader = new DatabaseSync(db.file);
  try {
    reader.exec('PRAGMA busy_timeout = 5000');
    reader.file = db.file;
    backupDatabase(reader, { reason: `before-v${MIGRATIONS.length}` });
  } catch (err) {
    throw new Error(
      `Compass needs to upgrade its database and makes a backup first, but the backup failed, so nothing was changed. ` +
        `Make sure the folder next to ${db.file} can be written to, then start Compass again. (${err.message})`,
      { cause: err },
    );
  } finally {
    reader.close();
  }
}

// Turning on WAL needs a moment of sole access to the file. When two processes
// create a new database together, SQLite reports "database is locked" at once
// here instead of waiting out busy_timeout, so wait and retry by hand.
function enableWal(db) {
  const until = Date.now() + 5000;
  for (;;) {
    try {
      db.exec('PRAGMA journal_mode = WAL');
      return;
    } catch (err) {
      if (!/locked|busy/i.test(err.message) || Date.now() > until) throw err;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
    }
  }
}

/** Opens (creating if needed) the planner database. Pass ':memory:' for tests. */
export function openDb(file = defaultDbPath()) {
  if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec('PRAGMA busy_timeout = 5000');
  if (file !== ':memory:') enableWal(db);
  db.exec('PRAGMA foreign_keys = ON');
  db.file = file;
  db.filesDir = file === ':memory:' ? null : filesDir(file);
  migrate(db);
  return db;
}

/**
 * Runs fn inside a transaction. node:sqlite has no built-in helper for this.
 * BEGIN IMMEDIATE takes the write lock before fn reads anything, so a change
 * worked out from what fn read cannot be overwritten by another process (the
 * app and the panel's tool server both write to this file). Calls
 * nest: an inner one becomes a savepoint of the outer. fn must be synchronous.
 */
export function transaction(db, fn) {
  const depth = db.txDepth ?? 0;
  const savepoint = `sp${depth}`;
  db.exec(depth ? `SAVEPOINT ${savepoint}` : 'BEGIN IMMEDIATE');
  db.txDepth = depth + 1;
  try {
    const result = fn();
    if (typeof result?.then === 'function') throw new Error('transaction() needs a synchronous function');
    db.exec(depth ? `RELEASE ${savepoint}` : 'COMMIT');
    return result;
  } catch (err) {
    // SQLite may already have rolled back on its own (a full disk, say). Keep
    // the error that explains why rather than "no transaction is active".
    try {
      db.exec(depth ? `ROLLBACK TO ${savepoint}; RELEASE ${savepoint}` : 'ROLLBACK');
    } catch {
      /* already rolled back */
    }
    throw err;
  } finally {
    db.txDepth = depth;
  }
}

/** Changes whenever *another* connection (e.g. the MCP server) commits. */
export function dataVersion(db) {
  return db.prepare('PRAGMA data_version').get().data_version;
}
