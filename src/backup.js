// Copies of the database, made before an update or a database upgrade, so a
// bad update never costs you data. They live in a "backups" folder next to the
// database. Attachments are not copied: updates never change them.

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
