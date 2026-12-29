// Copies of the database: one a day, and one before every update, database
// upgrade and restore. They live in a "backups" folder next to the database,
// with one copy of every attachment and picture they need. If you name a second
// place (a USB stick, a cloud folder), the newest copy goes there too. Putting
// a backup back is in restore.js.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const KEEP_BACKUPS = 10;
/** Daily copies are counted on their own, so they never push out the one from before an update. */
export const KEEP_DAILY = 14;
/** The folder Compass makes inside the second place. */
export const BACKUP_HOME = 'Compass backups';
const NAME = /^(.+)-(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})\d{2}(?:-\d{3})?-([\w-]+)\.db$/;

export function backupsDir(dbFile) {
  return path.join(path.dirname(path.resolve(dbFile)), 'backups');
}

// Milliseconds keep two backups in one second apart and in order. Names sort by
// time, which is how pruneBackups finds the oldest.
function stamp(d = new Date()) {
  const p = (n, w = 2) => String(n).padStart(w, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}-${p(d.getMilliseconds(), 3)}`;
}

const baseOf = (dbFile) => path.basename(dbFile).replace(/\.db$/i, '');

/**
 * Writes a copy of the open database and returns its path. VACUUM INTO reads
 * one consistent snapshot, so the copy is sound even while Claude is writing to
 * the database. Removes the oldest copies past the limits above.
 */
export function backupDatabase(db, { reason = 'manual', dir, keep = KEEP_BACKUPS, clock } = {}) {
  if (!db.file || db.file === ':memory:') return null;
  const folder = dir ?? backupsDir(db.file);
  fs.mkdirSync(folder, { recursive: true });
  const base = baseOf(db.file);
  const named = (at) => path.join(folder, `${base}-${stamp(at)}-${reason.replace(/[^\w-]/g, '-')}.db`);
  let target = named(clock);
  // Same millisecond: wait for the next one rather than add a suffix that would sort wrong.
  for (let ms = 1; fs.existsSync(target); ms++) target = named(clock ? new Date(clock.getTime() + ms) : undefined);
  db.exec(`VACUUM INTO '${target.replaceAll("'", "''")}'`);
  pruneBackups(folder, base, keep);
  return target;
}

/** The backups in a folder, newest first. `base` keeps to one database's. */
export function readBackups(folder, base) {
  if (!fs.existsSync(folder)) return [];
  return fs
    .readdirSync(folder)
    .map((name) => {
      const m = NAME.exec(name);
      return m && (!base || m[1] === base) ? { name, base: m[1], at: `${m[2]}-${m[3]}-${m[4]}T${m[5]}:${m[6]}`, reason: m[7] } : null;
    })
    .filter(Boolean)
    .sort((a, b) => b.name.slice(b.base.length).localeCompare(a.name.slice(a.base.length)));
}

/** Removes all but the newest `keep` backups of one database, and all but the newest daily ones. */
export function pruneBackups(folder, base, keep = KEEP_BACKUPS, keepDaily = KEEP_DAILY) {
  const mine = readBackups(folder, base);
  const daily = mine.filter((b) => b.reason === 'daily');
  const others = mine.filter((b) => b.reason !== 'daily');
  for (const b of [...daily.slice(keepDaily), ...others.slice(keep)]) fs.rmSync(path.join(folder, b.name), { force: true });
}

/** The two folders of files next to a database, by the names they have there. */
export function fileFolders(base) {
  const plain = base === 'compass' || base === 'planager';
  return { files: plain ? 'files' : `${base}-files`, images: plain ? 'images' : `${base}-images` };
}

/** Files under a folder, as paths relative to it. */
function walk(dir, under = '') {
  if (!fs.existsSync(path.join(dir, under))) return [];
  return fs.readdirSync(path.join(dir, under), { withFileTypes: true }).flatMap((e) => {
    const rel = path.join(under, e.name);
    return e.isDirectory() ? walk(dir, rel) : e.isFile() ? [rel] : [];
  });
}

/** Every attachment and picture a database file refers to. Throws if it cannot be read. */
export function filesNeededBy(Database, dbFile) {
  const db = new Database(dbFile, { readOnly: true });
  try {
    // Older layouts lack some of these tables.
    const all = (sql) => {
      try {
        return db.prepare(sql).all();
      } catch (err) {
        if (/no such (table|column)/.test(err.message)) return [];
        throw err;
      }
    };
    db.prepare('SELECT count(*) FROM sqlite_master').get(); // not a database at all: say so
    const look = all("SELECT value FROM settings WHERE key = 'appearance'")[0];
    const images = [...all('SELECT image FROM projects').map((r) => r.image), look ? JSON.parse(look.value).banner : ''];
    return {
      files: all('SELECT task_id, stored_name FROM task_files').map((r) => path.join(String(r.task_id), r.stored_name)),
      images: images.filter((r) => typeof r === 'string' && r.startsWith('file:')).map((r) => r.slice(5)),
    };
  } finally {
    db.close();
  }
}

/**
 * Copies attachments and pictures next to the backups. Each is copied once
 * (they never change, unless you edit one in its own app, which copies it
 * again), and stays as long as a kept backup refers to it, even if you delete
 * it in Compass. Returns the names of any that could not be copied.
 */
export function backupFiles(db, { dir } = {}) {
  if (!db.file || db.file === ':memory:') return [];
  const folder = dir ?? backupsDir(db.file);
  const from = path.dirname(path.resolve(db.file));
  const names = fileFolders(baseOf(db.file));
  const failed = [];
  for (const name of Object.values(names)) {
    for (const rel of walk(path.join(from, name))) {
      if (rel.endsWith('.tmp')) continue;
      const [source, target] = [path.join(from, name, rel), path.join(folder, name, rel)];
      try {
        const now = fs.statSync(source);
        const then = fs.statSync(target, { throwIfNoEntry: false });
        if (then && then.size === now.size && then.mtimeMs >= now.mtimeMs) continue;
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.copyFileSync(source, target);
      } catch {
        failed.push(path.basename(rel)); // open in another program, or no room
      }
    }
  }
  pruneFiles(db.constructor, folder, baseOf(db.file), names);
  return failed;
}

/** Drops copies that no kept backup refers to. If a backup cannot be read, drops nothing. */
function pruneFiles(Database, folder, base, names) {
  const used = { files: new Set(), images: new Set() };
  try {
    for (const f of fs.readdirSync(folder)) {
      if (!f.startsWith(`${base}-`) || !f.endsWith('.db')) continue;
      const n = filesNeededBy(Database, path.join(folder, f));
      for (const k of ['files', 'images']) for (const x of n[k]) used[k].add(x);
    }
  } catch {
    return;
  }
  for (const k of ['files', 'images']) {
    for (const rel of walk(path.join(folder, names[k]))) {
      if (used[k].has(rel)) continue;
      fs.rmSync(path.join(folder, names[k], rel), { force: true });
      const parent = path.dirname(path.join(folder, names[k], rel));
      if (k === 'files' && !fs.readdirSync(parent).length) fs.rmdirSync(parent);
    }
  }
}

// ---------- the second place ----------

/** This computer's folder in the second place. Two computers can share one place without mixing their copies. */
export const secondDir = (place, computer = os.hostname()) => path.join(place, BACKUP_HOME, computer.replace(/[^\w.-]+/g, '-') || 'computer');

/**
 * Copies the newest backup and the files it needs to the second place. Returns
 * null when the place is not there (an unplugged stick), else whether anything
 * new was copied. The name appears only once the copy is whole, so a cloud
 * drive never uploads half of one.
 */
export function copyToSecond(db, place, { computer } = {}) {
  if (!db.file || db.file === ':memory:' || !fs.statSync(place, { throwIfNoEntry: false })?.isDirectory()) return null;
  const base = baseOf(db.file);
  const [newest] = readBackups(backupsDir(db.file), base);
  if (!newest) return { copied: false };
  const folder = secondDir(place, computer);
  const target = path.join(folder, newest.name);
  if (fs.existsSync(target)) return { copied: false };
  fs.mkdirSync(folder, { recursive: true });
  const part = `${target}.tmp`;
  try {
    fs.copyFileSync(path.join(backupsDir(db.file), newest.name), part);
    fs.renameSync(part, target);
  } finally {
    fs.rmSync(part, { force: true });
  }
  pruneBackups(folder, base);
  return { copied: true, missed: backupFiles(db, { dir: folder }) };
}
