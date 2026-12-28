// Copies of the database, made before an update or a database upgrade, so a
// bad update never costs you data. They live in a "backups" folder next to the
// database, with one copy of every attachment and picture they need.

import fs from 'node:fs';
import path from 'node:path';

export const KEEP_BACKUPS = 10;

export function backupsDir(dbFile) {
  return path.join(path.dirname(path.resolve(dbFile)), 'backups');
}

// Milliseconds keep two backups in one second apart and in order. Names sort by
// time, which is how pruneBackups finds the oldest.
function stamp(d = new Date()) {
  const p = (n, w = 2) => String(n).padStart(w, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}-${p(d.getMilliseconds(), 3)}`;
}

/**
 * Writes a copy of the open database and returns its path. VACUUM INTO reads
 * one consistent snapshot, so the copy is sound even while the app or Claude
 * Desktop has the database open. Keeps the newest KEEP_BACKUPS copies.
 */
export function backupDatabase(db, { reason = 'manual', dir, keep = KEEP_BACKUPS } = {}) {
  if (!db.file || db.file === ':memory:') return null;
  const folder = dir ?? backupsDir(db.file);
  fs.mkdirSync(folder, { recursive: true });
  const base = path.basename(db.file).replace(/\.db$/i, '');
  const name = `${base}-${stamp()}-${reason.replace(/[^\w-]/g, '-')}`;
  let target = path.join(folder, `${name}.db`);
  // Same millisecond: wait for the next one rather than add a suffix that would sort wrong.
  while (fs.existsSync(target)) target = path.join(folder, `${base}-${stamp()}-${reason.replace(/[^\w-]/g, '-')}.db`);
  db.exec(`VACUUM INTO '${target.replaceAll("'", "''")}'`);
  pruneBackups(folder, base, keep);
  return target;
}

/** Removes all but the newest `keep` backups of one database. Names sort by time. */
export function pruneBackups(folder, base, keep = KEEP_BACKUPS) {
  const mine = fs
    .readdirSync(folder)
    .filter((f) => f.startsWith(`${base}-`) && /^\d{8}-\d{6}-/.test(f.slice(base.length + 1)) && f.endsWith('.db'))
    .sort();
  for (const f of mine.slice(0, Math.max(0, mine.length - keep))) fs.rmSync(path.join(folder, f), { force: true });
}

/** The two folders of files next to a database, by the names they have there. */
function fileFolders(dbFile) {
  const file = path.resolve(dbFile);
  const base = path.basename(file).replace(/\.db$/i, '');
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

/** Every attachment and picture a backup refers to. Throws if the backup cannot be read. */
function needs(Database, dbFile) {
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
  const names = fileFolders(db.file);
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
  pruneFiles(db.constructor, folder, path.basename(db.file).replace(/\.db$/i, ''), names);
  return failed;
}

/** Drops copies that no kept backup refers to. If a backup cannot be read, drops nothing. */
function pruneFiles(Database, folder, base, names) {
  const used = { files: new Set(), images: new Set() };
  try {
    for (const f of fs.readdirSync(folder)) {
      if (!f.startsWith(`${base}-`) || !f.endsWith('.db')) continue;
      const n = needs(Database, path.join(folder, f));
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
