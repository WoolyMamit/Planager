// The backups you can go back to, and going back to one.
//
// Restoring copies the backup's rows into the open database inside one
// transaction, instead of swapping files under it. So it works while Compass
// runs, it is all or nothing, and a copy of how things are now is made first.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { BACKUP_HOME, backupDatabase, backupFiles, backupsDir, copyToSecond, fileFolders, filesNeededBy, readBackups, secondDir } from './backup.js';
import { UserError } from './core/errors.js';
import { getSettings } from './core/settings.js';
import { formatDateTime } from './core/time.js';
import { MIGRATIONS, openDb, transaction } from './db.js';

/** Writes down when the second place last got a copy, so Settings can say it while the drive is unplugged. */
export function noteCopy(db, { clock } = {}) {
  const { backup } = getSettings(db);
  db.prepare("INSERT INTO settings (key, value) VALUES ('backup', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
    .run(JSON.stringify({ ...backup, copied_at: formatDateTime(clock ?? new Date()) }));
}

/** Copies to the second place if there is one, it is there, and it lacks the newest backup. */
function syncSecond(db, { computer } = {}) {
  const { folder } = getSettings(db).backup;
  return folder ? copyToSecond(db, folder, { computer }) : null;
}

/** Makes today's backup, unless there is one, and brings the second place up to date. */
export function dailyBackup(db, { clock, computer } = {}) {
  if (!db.file || db.file === ':memory:') return { made: null, second: null };
  const today = formatDateTime(clock ?? new Date()).slice(0, 10);
  const base = path.basename(db.file).replace(/\.db$/i, '');
  const have = readBackups(backupsDir(db.file), base).some((b) => b.reason === 'daily' && b.at.startsWith(today));
  let made = null;
  if (!have) {
    made = backupDatabase(db, { reason: 'daily', clock });
    backupFiles(db);
  }
  return { made, second: syncSecond(db, { computer }) };
}

/** Back up now: one more copy, here and in the second place. */
export function backupNow(db, { clock, computer } = {}) {
  const file = backupDatabase(db, { reason: 'manual', clock });
  const missed = backupFiles(db);
  return { made: file, missed, second: syncSecond(db, { computer }) };
}

/** Is the folder there right now? A network drive that is off can take half a minute to say no, so wait only briefly. */
export async function isThere(folder, ms = 2500) {
  if (!folder) return false;
  let timer;
  const late = new Promise((resolve) => (timer = setTimeout(resolve, ms, false)));
  const answer = await Promise.race([fs.promises.stat(folder).then((s) => s.isDirectory(), () => false), late]);
  clearTimeout(timer);
  return answer;
}

/**
 * Every backup you could restore, newest first. `place` is 'here' for the
 * folder next to the planner, or the name of a computer whose copies are in
 * the second place. Copies of this computer's that are in both show once.
 * `there` says whether the second place can be read right now (see isThere).
 */
export function listBackups(db, { computer, there = true } = {}) {
  const { folder, copied_at: copiedAt } = getSettings(db).backup;
  const here = db.file && db.file !== ':memory:' ? readBackups(backupsDir(db.file)).map((b) => ({ ...b, place: 'here' })) : [];
  const names = new Set(here.map((b) => b.name));
  const home = folder ? path.join(folder, BACKUP_HOME) : null;
  const own = folder ? path.basename(secondDir(folder, computer)) : null;
  const away = [];
  if (folder && there && fs.existsSync(home)) {
    for (const e of fs.readdirSync(home, { withFileTypes: true })) {
      if (!e.isDirectory()) continue;
      for (const b of readBackups(path.join(home, e.name))) if (e.name !== own || !names.has(b.name)) away.push({ ...b, place: e.name });
    }
  }
  return {
    backups: [...here, ...away].map(({ name, at, reason, place }) => ({ name, at, reason, place, other_computer: place !== 'here' && place !== own })).sort((a, b) => b.at.localeCompare(a.at) || b.name.localeCompare(a.name)),
    folder: db.file && db.file !== ':memory:' ? backupsDir(db.file) : null,
    second: folder ? { folder, there: there && fs.existsSync(folder), copied_at: copiedAt || null } : null,
  };
}

const tablesOf = (db, schema) =>
  db.prepare(`SELECT name FROM ${schema}.sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name`).all().map((r) => r.name);

/**
 * Puts a backup from listBackups() back. Everything in the planner becomes what
 * it was then, except where backups go. Attachments and pictures that are gone
 * since come back from the copies next to the backup.
 */
export function restoreBackup(db, { name, place = 'here' }, { clock, computer } = {}) {
  const entry = listBackups(db, { computer }).backups.find((b) => b.name === name && b.place === place);
  if (!entry) throw new UserError('That backup is not there any more.');
  const folder = place === 'here' ? backupsDir(db.file) : path.join(getSettings(db).backup.folder, BACKUP_HOME, place);

  // Work on a copy, brought up to today's layout first. The backup itself is never changed.
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'compass-restore-'));
  try {
    const file = path.join(temp, 'restore.db');
    let needed;
    try {
      fs.copyFileSync(path.join(folder, name), file);
      const probe = new db.constructor(file);
      try {
        const version = probe.prepare('PRAGMA user_version').get().user_version;
        if (version > MIGRATIONS.length) throw new UserError('That backup was made by a newer Compass. Update this one first, then restore it.');
        if (version < 1 || probe.prepare('PRAGMA quick_check').get().quick_check !== 'ok') throw new Error('not a sound planner');
      } finally {
        probe.close();
      }
      openDb(file).close();
      needed = filesNeededBy(db.constructor, file);
    } catch (err) {
      if (err instanceof UserError) throw err;
      throw new UserError(`That backup cannot be read, so nothing was changed. Pick another one. (${err.message})`);
    }

    const kept = backupDatabase(db, { reason: 'before-restore', clock });
    backupFiles(db);
    db.exec(`ATTACH DATABASE '${file.replaceAll("'", "''")}' AS restored`);
    try {
      const mine = tablesOf(db, 'main');
      const theirs = new Set(tablesOf(db, 'restored'));
      transaction(db, () => {
        // Rows refer to each other. They only have to match once all of them are in.
        db.exec('PRAGMA defer_foreign_keys = ON');
        const backup = db.prepare("SELECT value FROM settings WHERE key = 'backup'").get();
        for (const t of mine) db.exec(`DELETE FROM main."${t}"`);
        for (const t of mine) {
          if (!theirs.has(t)) continue;
          const cols = db.prepare(`PRAGMA main.table_info("${t}")`).all().map((c) => `"${c.name}"`).join(', ');
          db.exec(`INSERT INTO main."${t}" (${cols}) SELECT ${cols} FROM restored."${t}"`);
        }
        db.prepare("DELETE FROM settings WHERE key = 'backup'").run();
        if (backup) db.prepare("INSERT INTO settings (key, value) VALUES ('backup', ?)").run(backup.value);
      });
    } finally {
      db.exec('DETACH DATABASE restored');
    }

    // Files the restored planner names and that are not in place any more.
    const [from, to] = [fileFolders(entryBase(name)), fileFolders(path.basename(db.file).replace(/\.db$/i, ''))];
    const missing = [];
    for (const kind of ['files', 'images']) {
      for (const rel of needed[kind]) {
        const target = path.join(path.dirname(path.resolve(db.file)), to[kind], rel);
        if (fs.existsSync(target)) continue;
        try {
          fs.mkdirSync(path.dirname(target), { recursive: true });
          fs.copyFileSync(path.join(folder, from[kind], rel), target);
        } catch {
          missing.push(path.basename(rel));
        }
      }
    }
    return { restored: entry.at, kept: kept && path.basename(kept), missing };
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
}

const entryBase = (name) => name.replace(/-\d{8}-\d{6}.*$/, '');
