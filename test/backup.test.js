// Daily backups, the second place, and going back to a backup.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { BACKUP_HOME, KEEP_BACKUPS, KEEP_DAILY, backupDatabase, backupsDir, readBackups, secondDir } from '../src/backup.js';
import { createChores } from '../src/chores.js';
import { addTaskFile, listTaskFiles } from '../src/core/files.js';
import { createProject } from '../src/core/projects.js';
import { getSettings, updateSettings } from '../src/core/settings.js';
import { createTask, deleteTask, listTasks, updateTask } from '../src/core/tasks.js';
import { MIGRATIONS, openDb } from '../src/db.js';
import { backupNow, dailyBackup, isThere, listBackups, noteCopy, restoreBackup } from '../src/restore.js';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'compass-backup-'));
const opened = [];
after(() => {
  for (const db of opened) if (db.isOpen) db.close();
  fs.rmSync(root, { recursive: true, force: true });
});
let n = 0;
function planner(name = 'compass') {
  const dir = path.join(root, `p${(n += 1)}`);
  const db = openDb(path.join(dir, `${name}.db`));
  opened.push(db);
  return db;
}
const place = () => fs.mkdtempSync(path.join(root, 'stick-'));
const day = (d, h = 8) => new Date(2027, 0, d, h, 0);
const titles = (db) => listTasks(db, { status: 'all' }).map((t) => t.title).sort();
const reasons = (dir) => readBackups(dir).map((b) => b.reason);

describe('daily backups', () => {
  it('makes one a day and keeps two weeks of them, apart from the ones before an update', () => {
    const db = planner();
    backupDatabase(db, { reason: 'before-update', clock: day(1) });
    for (let d = 1; d <= 20; d++) {
      assert.ok(dailyBackup(db, { clock: day(d) }).made, `day ${d}`);
      assert.equal(dailyBackup(db, { clock: day(d, 20) }).made, null, 'a second look the same day makes none');
    }
    const kept = readBackups(backupsDir(db.file));
    assert.equal(kept.filter((b) => b.reason === 'daily').length, KEEP_DAILY);
    assert.equal(kept[0].at, '2027-01-20T08:00');
    assert.ok(kept.some((b) => b.reason === 'before-update'), 'twenty daily copies did not push it out');
    for (let i = 0; i < 12; i++) backupDatabase(db, { reason: 'manual', clock: day(21, i) });
    assert.equal(reasons(backupsDir(db.file)).filter((r) => r === 'manual').length, KEEP_BACKUPS);
    assert.equal(reasons(backupsDir(db.file)).filter((r) => r === 'daily').length, KEEP_DAILY);
  });

  it('copies the newest to the second place, whole, with the files it needs', () => {
    const db = planner();
    const stick = place();
    const t = createTask(db, { title: 'Essay' });
    addTaskFile(db, t.id, { name: 'prompt.txt', data: Buffer.from('Write 500 words') });
    updateSettings(db, { backup: { folder: stick } });
    const done = dailyBackup(db, { clock: day(5), computer: 'My PC' });
    assert.deepEqual(done.second, { copied: true, missed: [] });
    const dir = secondDir(stick, 'My PC');
    assert.equal(dir, path.join(stick, BACKUP_HOME, 'My-PC'));
    assert.deepEqual(readBackups(dir).map((b) => b.reason), ['daily']);
    assert.equal(fs.readdirSync(path.join(dir, 'files', String(t.id))).length, 1);
    assert.deepEqual(fs.readdirSync(dir).filter((f) => f.endsWith('.tmp')), []);
    assert.deepEqual(dailyBackup(db, { clock: day(5), computer: 'My PC' }).second, { copied: false });
    noteCopy(db, { clock: day(5) });
    assert.equal(getSettings(db).backup.copied_at, '2027-01-05T08:00');
  });

  it('waits for an unplugged stick, and catches up when it is back', () => {
    const db = planner();
    const stick = place();
    updateSettings(db, { backup: { folder: stick } });
    fs.renameSync(stick, `${stick}-away`);
    const done = dailyBackup(db, { clock: day(5) });
    assert.ok(done.made);
    assert.equal(done.second, null);
    assert.deepEqual(listBackups(db).second, { folder: stick, there: false, copied_at: null });
    fs.renameSync(`${stick}-away`, stick);
    assert.deepEqual(dailyBackup(db, { clock: day(5, 9) }), { made: null, second: { copied: true, missed: [] } });
  });

  it('keeps two computers apart in one place', () => {
    const cloud = place();
    const [pc, laptop] = [planner(), planner()];
    createTask(pc, { title: 'On the PC' });
    createTask(laptop, { title: 'On the laptop' });
    for (const db of [pc, laptop]) updateSettings(db, { backup: { folder: cloud } });
    for (let d = 1; d <= 16; d++) {
      dailyBackup(pc, { clock: day(d), computer: 'PC' });
      dailyBackup(laptop, { clock: day(d, 9), computer: 'Laptop' });
    }
    const list = listBackups(pc, { computer: 'PC' }).backups;
    assert.equal(list.filter((b) => b.place === 'here').length, KEEP_DAILY);
    assert.equal(list.filter((b) => b.place === 'Laptop' && b.other_computer).length, KEEP_DAILY);
    // The laptop's planner can be opened on the PC.
    restoreBackup(pc, list.find((b) => b.place === 'Laptop'), { computer: 'PC' });
    assert.deepEqual(titles(pc), ['On the laptop']);
  });

  it('refuses a second place that would not help', () => {
    const db = planner();
    const set = (folder) => updateSettings(db, { backup: { folder } });
    assert.throws(() => set('E: drive'), /full path/);
    assert.throws(() => set(path.join(root, 'nowhere')), /is not there/);
    assert.throws(() => set(path.dirname(db.file)), /already in that folder/);
    fs.mkdirSync(backupsDir(db.file), { recursive: true });
    assert.throws(() => set(backupsDir(db.file)), /already in that folder/);
    const file = path.join(root, 'a file');
    fs.writeFileSync(file, '');
    assert.throws(() => set(file), /is not there/);
    const stick = place();
    set(`"${stick}"`);
    assert.equal(getSettings(db).backup.folder, stick);
    set(`  ${stick}  `);
    assert.equal(getSettings(db).backup.folder, stick);
    noteCopy(db, { clock: day(3) });
    set(stick);
    assert.equal(getSettings(db).backup.copied_at, '2027-01-03T08:00');
    set('');
    assert.deepEqual(getSettings(db).backup, { folder: '', copied_at: '' });
  });

  it('answers quickly when a drive does not', async () => {
    assert.equal(await isThere(root), true);
    assert.equal(await isThere(path.join(root, 'nowhere')), false);
    assert.equal(await isThere(''), false);
  });
});

describe('going back to a backup', () => {
  it('brings everything back, attachments too, and can itself be undone', () => {
    const db = planner();
    const project = createProject(db, { title: 'MATH 221' });
    const t = createTask(db, { title: 'Essay', project_id: project.id, due_date: '2027-01-15', repeat_every: 1, repeat_unit: 'week' });
    addTaskFile(db, t.id, { name: 'prompt.txt', data: Buffer.from('Write 500 words') });
    updateSettings(db, { profile: { name: 'Sam' } });
    dailyBackup(db, { clock: day(5) });

    deleteTask(db, t.id);
    createTask(db, { title: 'Added since' });
    updateSettings(db, { profile: { name: 'Pat' } });
    const stick = place();
    updateSettings(db, { backup: { folder: stick } });

    const [entry] = listBackups(db).backups;
    const out = restoreBackup(db, entry, { clock: day(6) });
    assert.equal(out.restored, '2027-01-05T08:00');
    assert.deepEqual(out.missing, []);
    assert.deepEqual(titles(db), ['Essay']);
    assert.equal(getSettings(db).profile.name, 'Sam');
    assert.equal(getSettings(db).backup.folder, stick, 'where backups go stays');
    const [file] = listTaskFiles(db, t.id);
    assert.equal(fs.readFileSync(file.path, 'utf8'), 'Write 500 words');
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
    assert.equal(db.prepare('PRAGMA foreign_keys').get().foreign_keys, 1);
    // Still a working planner.
    assert.equal(updateTask(db, t.id, { status: 'done' }, { clock: day(6) }).next_task.due_date, '2027-01-22');

    const undo = listBackups(db).backups.find((b) => b.reason === 'before-restore');
    assert.equal(undo.name, out.kept);
    restoreBackup(db, undo, { clock: day(7) });
    assert.deepEqual(titles(db), ['Added since']);
    assert.equal(getSettings(db).profile.name, 'Pat');
    assert.equal(fs.readdirSync(os.tmpdir()).filter((f) => f.startsWith('compass-restore-')).length, 0);
  });

  it('works while another program has the planner open', () => {
    const db = planner();
    createTask(db, { title: 'Then' });
    backupNow(db);
    createTask(db, { title: 'Since' });
    const other = openDb(db.file);
    opened.push(other);
    assert.equal(titles(other).length, 2);
    restoreBackup(db, listBackups(db).backups[0]);
    assert.deepEqual(titles(other), ['Then']);
    createTask(other, { title: 'From there' });
    assert.deepEqual(titles(db), ['From there', 'Then']);
  });

  it('opens a backup from before the last database upgrade', () => {
    const db = planner();
    const folder = backupsDir(db.file);
    fs.mkdirSync(folder, { recursive: true });
    // A planner as an earlier Compass left it.
    const old = new db.constructor(path.join(folder, 'planager-20261220-081500-000-before-v6.db'));
    for (let v = 0; v < 5; v++) old.exec(MIGRATIONS[v]);
    old.exec("PRAGMA user_version = 5; INSERT INTO tasks (title, created_at) VALUES ('Old times', '2026-12-20T08:15')");
    old.close();
    const [entry] = listBackups(db).backups;
    assert.deepEqual([entry.at, entry.reason], ['2026-12-20T08:15', 'before-v6']);
    restoreBackup(db, entry);
    assert.deepEqual(listTasks(db).map((t) => [t.title, t.repeat_text]), [['Old times', '']]);
  });

  it('changes nothing when the backup is damaged, newer or gone', () => {
    const db = planner();
    createTask(db, { title: 'Keep me' });
    const folder = backupsDir(db.file);
    fs.mkdirSync(folder, { recursive: true });
    const names = ['compass-20270101-080000-000-daily.db', 'compass-20270102-080000-000-daily.db', 'compass-20270103-080000-000-daily.db'];
    fs.writeFileSync(path.join(folder, names[0]), 'not a database at all');
    fs.writeFileSync(path.join(folder, names[1]), '');
    const future = new db.constructor(path.join(folder, names[2]));
    future.exec(`CREATE TABLE tasks (id INTEGER); PRAGMA user_version = ${MIGRATIONS.length + 1}`);
    future.close();
    assert.throws(() => restoreBackup(db, { name: names[0] }), /cannot be read, so nothing was changed/);
    assert.throws(() => restoreBackup(db, { name: names[1] }), /cannot be read, so nothing was changed/);
    assert.throws(() => restoreBackup(db, { name: names[2] }), /made by a newer Compass/);
    assert.throws(() => restoreBackup(db, { name: '../../etc/passwd' }), /not there any more/);
    assert.throws(() => restoreBackup(db, { name: names[0], place: '../..' }), /not there any more/);
    assert.deepEqual(titles(db), ['Keep me']);
    assert.deepEqual(reasons(folder), ['daily', 'daily', 'daily'], 'no copy is made for a restore that never began');
  });

  it('says which attachments could not come back', () => {
    const db = planner();
    const t = createTask(db, { title: 'Essay' });
    addTaskFile(db, t.id, { name: 'prompt.txt', data: Buffer.from('x') });
    backupDatabase(db, { reason: 'manual' }); // the database only, as before an upgrade
    deleteTask(db, t.id);
    const out = restoreBackup(db, listBackups(db).backups[0]);
    assert.equal(out.missing.length, 1);
    assert.match(out.missing[0], /prompt\.txt$/);
    assert.deepEqual(titles(db), ['Essay']);
  });
});

describe('the backup thread', () => {
  it('backs up without the app noticing a change by someone else', async () => {
    const db = planner();
    const stick = place();
    updateSettings(db, { backup: { folder: stick } });
    createTask(db, { title: 'Essay' });
    const version = db.prepare('PRAGMA data_version').get().data_version;
    const chores = createChores(db);
    const [first, second, asked] = await Promise.all([chores.backup(), chores.backup(), chores.backup({ now: true })]);
    assert.ok(first.made && first.second.copied);
    assert.equal(second.made, null);
    assert.ok(asked.made && asked.second.copied);
    assert.equal(db.prepare('PRAGMA data_version').get().data_version, version);
    assert.match(getSettings(db).backup.copied_at, /^\d{4}-\d\d-\d\dT\d\d:\d\d$/);
    assert.deepEqual(reasons(backupsDir(db.file)), ['manual', 'daily']);
    const memory = openDb(':memory:');
    assert.deepEqual(await createChores(memory).backup(), { made: null, second: null });
  });

  it('starts by itself after opening, and reports a failure instead of stopping the app', async () => {
    const db = planner();
    const chores = createChores(db);
    chores.start({ first: 1, every: 60_000 });
    for (let i = 0; i < 100 && !reasons(backupsDir(db.file)).length; i++) await new Promise((r) => setTimeout(r, 30));
    assert.deepEqual(reasons(backupsDir(db.file)), ['daily']);
    chores.stop();
    await chores.backup(); // waits for the one above to finish
    fs.rmSync(backupsDir(db.file), { recursive: true });
    fs.writeFileSync(backupsDir(db.file), 'a file in the way');
    await assert.rejects(chores.backup(), /The backup failed/);
    fs.rmSync(backupsDir(db.file));
    assert.ok((await chores.backup()).made, 'and the next one works again');
  });
});
