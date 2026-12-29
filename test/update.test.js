// npm run update and database backups, against real git repositories in a temp folder.

import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, before, describe, it } from 'node:test';
import { backupDatabase, backupFiles, pruneBackups } from '../src/backup.js';
import { addTaskFile, deleteTaskFile } from '../src/core/files.js';
import { saveImage } from '../src/core/images.js';
import { listRecurring } from '../src/core/recurring.js';
import { updateSettings } from '../src/core/settings.js';
import { createTask, listTasks } from '../src/core/tasks.js';
import { MIGRATIONS, openDb } from '../src/db.js';
import { runUpdate, UpdateStop } from '../src/update.js';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'planager-update-'));
after(() => fs.rmSync(root, { recursive: true, force: true }));

const git = (cwd, ...args) =>
  execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false', ...args], {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();

function freePort() {
  return new Promise((resolve) => {
    const s = net.createServer().listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });
}

describe('database backups', () => {
  it('copies the database with its data and version, and keeps only the newest', () => {
    const dir = fs.mkdtempSync(path.join(root, 'b-'));
    const db = openDb(path.join(dir, 'planager.db'));
    createTask(db, { title: 'Keep me' });
    const copy = backupDatabase(db, { reason: 'test' });
    db.close();
    assert.match(path.basename(copy), /^planager-\d{8}-\d{6}-\d{3}-test\.db$/);
    const restored = openDb(copy);
    assert.deepEqual(listTasks(restored).map((t) => t.title), ['Keep me']);
    assert.equal(restored.prepare('PRAGMA user_version').get().user_version, MIGRATIONS.length);
    restored.close();

    const folder = path.dirname(copy);
    for (const s of ['20240101-000000', '20240102-000000', '20240103-000000']) fs.writeFileSync(path.join(folder, `planager-${s}-old.db`), '');
    fs.writeFileSync(path.join(folder, 'notes.txt'), 'not a backup');
    pruneBackups(folder, 'planager', 2);
    assert.deepEqual(fs.readdirSync(folder).sort(), ['notes.txt', 'planager-20240103-000000-old.db', path.basename(copy)].sort());
  });

  it('keeps attachments and pictures as long as a backup needs them', () => {
    const dir = fs.mkdtempSync(path.join(root, 'a-'));
    const db = openDb(path.join(dir, 'compass.db'));
    const task = createTask(db, { title: 'Essay' });
    const kept = addTaskFile(db, task.id, { name: 'draft.txt', data: Buffer.from('first') });
    const { ref } = saveImage(db, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64'));
    updateSettings(db, { appearance: { banner: ref } });
    backupDatabase(db, { reason: 'one' });
    assert.deepEqual(backupFiles(db), []);
    const copy = path.join(dir, 'backups', 'files', String(task.id), path.basename(kept.path));
    assert.equal(fs.readFileSync(copy, 'utf8'), 'first');
    assert.ok(fs.existsSync(path.join(dir, 'backups', 'images', ref.slice(5))));

    // Edited in its own program: the copy follows. Deleted in Compass: the copy stays for the old backup.
    fs.writeFileSync(kept.path, 'second draft');
    backupFiles(db);
    assert.equal(fs.readFileSync(copy, 'utf8'), 'second draft');
    deleteTaskFile(db, kept.id);
    backupDatabase(db, { reason: 'two' });
    backupFiles(db);
    assert.ok(fs.existsSync(copy));

    // Once no kept backup refers to it, it goes. An unreadable backup stops any cleaning up.
    const folder = path.join(dir, 'backups');
    const [oldest] = fs.readdirSync(folder).filter((f) => f.endsWith('.db')).sort();
    fs.writeFileSync(path.join(folder, 'compass-20200101-000000-000-odd.db'), 'not a database, but long enough to look at');
    fs.rmSync(path.join(folder, oldest));
    backupFiles(db);
    assert.ok(fs.existsSync(copy));
    fs.rmSync(path.join(folder, 'compass-20200101-000000-000-odd.db'));
    backupFiles(db);
    assert.ok(!fs.existsSync(copy));
    db.close();
  });

  it('carries repeating events over to the layout that allows night shifts', () => {
    const dir = fs.mkdtempSync(path.join(root, 'v5-'));
    const file = path.join(dir, 'planager.db');
    const old = new DatabaseSync(file);
    for (const m of MIGRATIONS.slice(0, 4)) old.exec(m);
    old.exec("INSERT INTO recurring_events (id, title, freq, weekdays, start_time, end_time, start_date, skip_dates, created_at) VALUES (7, 'Class', 'weekly', 'mon,wed', '10:00', '11:15', '2026-09-01', '2026-11-25', '2026-08-20T09:00')");
    old.exec('PRAGMA user_version = 4');
    old.close();
    const db = openDb(file);
    const [r] = listRecurring(db);
    assert.deepEqual([r.id, r.title, r.weekdays, r.start_time, r.end_time, r.skip_dates], [7, 'Class', ['mon', 'wed'], '10:00', '11:15', ['2026-11-25']]);
    db.close();
  });

  it('backs up an existing database before upgrading it', () => {
    const dir = fs.mkdtempSync(path.join(root, 'm-'));
    const file = path.join(dir, 'planager.db');
    const old = new DatabaseSync(file);
    old.exec(MIGRATIONS[0]);
    old.exec("INSERT INTO tasks (title, created_at) VALUES ('From v1', '2026-01-01T09:00')");
    old.exec('PRAGMA user_version = 1');
    old.close();

    const db = openDb(file);
    assert.equal(db.prepare('PRAGMA user_version').get().user_version, MIGRATIONS.length);
    db.close();
    const [backup] = fs.readdirSync(path.join(dir, 'backups'));
    assert.match(backup, new RegExp(`-before-v${MIGRATIONS.length}\\.db$`));
    const copy = new DatabaseSync(path.join(dir, 'backups', backup));
    assert.equal(copy.prepare('PRAGMA user_version').get().user_version, 1);
    assert.equal(copy.prepare('SELECT title FROM tasks').get().title, 'From v1');
    copy.close();
  });

  it('keeps backups made in the same second apart, and prunes the oldest', () => {
    const dir = fs.mkdtempSync(path.join(root, 's-'));
    const db = openDb(path.join(dir, 'planager.db'));
    const made = Array.from({ length: 14 }, () => backupDatabase(db, { reason: 'burst' }));
    db.close();
    assert.equal(new Set(made).size, 14);
    // The newest 10 are the ones still on disk.
    assert.deepEqual(fs.readdirSync(path.join(dir, 'backups')).sort(), made.slice(-10).map((f) => path.basename(f)).sort());
  });

  it('refuses to upgrade, and changes nothing, when the backup cannot be written', () => {
    const dir = fs.mkdtempSync(path.join(root, 'f-'));
    const file = path.join(dir, 'planager.db');
    const old = new DatabaseSync(file);
    old.exec(MIGRATIONS[0]);
    old.exec('PRAGMA user_version = 1');
    old.close();
    fs.writeFileSync(path.join(dir, 'backups'), 'a file where the folder goes');
    assert.throws(() => openDb(file), /backup failed, so nothing was changed/);
    const check = new DatabaseSync(file);
    assert.equal(check.prepare('PRAGMA user_version').get().user_version, 1);
    check.close();
  });

  it('does not back up a brand new database', () => {
    const dir = fs.mkdtempSync(path.join(root, 'n-'));
    openDb(path.join(dir, 'planager.db')).close();
    assert.equal(fs.existsSync(path.join(dir, 'backups')), false);
  });
});

describe('npm run update', () => {
  let author;
  let user;
  let dbFile;
  let port;
  let fakeNpm;
  const npmMarker = () => path.join(root, 'npm-ran');
  const update = (opts = {}) => {
    const lines = [];
    return runUpdate({ repoDir: user, dbFile, port, npm: fakeNpm, log: (l) => lines.push(l), ...opts }).then((r) => ({ ...r, lines }));
  };
  const publish = (file, text) => {
    fs.writeFileSync(path.join(author, file), text);
    git(author, 'commit', '-qam', `Change ${file}`);
    git(author, 'push', '-q');
  };

  before(async () => {
    const remote = path.join(root, 'remote.git');
    git(root, 'init', '-q', '--bare', '-b', 'main', remote);
    author = path.join(root, 'author');
    git(root, 'clone', '-q', remote, author);
    fs.writeFileSync(path.join(author, 'package.json'), '{"name":"x","version":"1.0.0"}\n');
    fs.writeFileSync(path.join(author, 'package-lock.json'), '{"name":"x","lockfileVersion":3}\n');
    fs.writeFileSync(path.join(author, 'README.md'), 'v1\n');
    git(author, 'add', '.');
    git(author, 'commit', '-qm', 'First');
    git(author, 'push', '-q', '-u', 'origin', 'main');
    user = path.join(root, 'user');
    git(root, 'clone', '-q', remote, user);
    fs.mkdirSync(path.join(user, 'node_modules'));

    dbFile = path.join(root, 'data', 'planager.db');
    const db = openDb(dbFile);
    createTask(db, { title: 'Real work' });
    db.close();
    port = await freePort();
    fakeNpm = path.join(root, 'fake-npm.sh');
    fs.writeFileSync(fakeNpm, `#!/bin/sh\necho "$@" > "${npmMarker()}"\n`, { mode: 0o755 });
  });

  it('says so when there is nothing new', async () => {
    const r = await update();
    assert.equal(r.updated, false);
    assert.deepEqual(r.lines.at(-1), 'Already up to date.');
  });

  it('backs up the data, fast-forwards, and skips npm when dependencies did not change', async () => {
    publish('README.md', 'v2\n');
    const r = await update();
    assert.equal(r.updated, true);
    assert.equal(fs.readFileSync(path.join(user, 'README.md'), 'utf8'), 'v2\n');
    assert.equal(r.installed, false);
    assert.equal(fs.existsSync(npmMarker()), false);
    const copy = openDb(r.backup);
    assert.deepEqual(listTasks(copy).map((t) => t.title), ['Real work']);
    copy.close();
    assert.ok(r.lines.some((l) => l.includes('Change README.md')));
  });

  it('runs npm ci when the dependencies changed', async () => {
    publish('package-lock.json', '{"name":"x","lockfileVersion":3,"packages":{}}\n');
    const r = await update();
    assert.equal(r.installed, true);
    assert.equal(fs.readFileSync(npmMarker(), 'utf8').trim(), 'ci');
    fs.rmSync(npmMarker());
  });

  it('drops a package-lock.json that npm rewrote, then reinstalls', async () => {
    fs.writeFileSync(path.join(user, 'package-lock.json'), '{"rewritten":true}\n');
    publish('README.md', 'v3\n');
    const r = await update();
    assert.equal(r.updated, true);
    assert.equal(r.installed, true);
    assert.match(fs.readFileSync(path.join(user, 'package-lock.json'), 'utf8'), /"packages":\{\}/);
    fs.rmSync(npmMarker());
  });

  it('refuses to overwrite files you edited', async () => {
    fs.writeFileSync(path.join(user, 'README.md'), 'my notes\n');
    publish('README.md', 'v4\n');
    const head = git(user, 'rev-parse', 'HEAD');
    await assert.rejects(update(), (err) => err instanceof UpdateStop && /README\.md/.test(err.message) && /git stash/.test(err.message));
    assert.equal(git(user, 'rev-parse', 'HEAD'), head);
    assert.equal(fs.readFileSync(path.join(user, 'README.md'), 'utf8'), 'my notes\n');
    git(user, 'checkout', '--', 'README.md');
  });

  it('refuses to merge commits that are only on this computer', async () => {
    fs.writeFileSync(path.join(user, 'local.txt'), 'mine\n');
    git(user, 'add', 'local.txt');
    git(user, 'commit', '-qm', 'Local only');
    await assert.rejects(update(), (err) => err instanceof UpdateStop && /not on GitHub/.test(err.message));
    git(user, 'reset', '-q', '--hard', 'HEAD~1');
  });

  it('refuses while Compass is open', async () => {
    const fake = http.createServer((req, res) => res.end(JSON.stringify({ ok: true, app: 'planager' })));
    await new Promise((resolve) => fake.listen(0, '127.0.0.1', resolve));
    try {
      await assert.rejects(update({ port: fake.address().port }), (err) => err instanceof UpdateStop && /Compass is open. Close its window/.test(err.message));
    } finally {
      await new Promise((resolve) => fake.close(resolve));
    }
  });

  // A Compass whose window is closed: it answers, and ends its program when asked to quit.
  const inTray = async ({ stubborn = false } = {}) => {
    const program = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
    const asked = [];
    const fake = http.createServer((req, res) => {
      asked.push(`${req.method} ${req.url}`);
      if (req.method !== 'POST') return res.end(JSON.stringify({ ok: true, app: 'compass', tray: true }));
      if (stubborn) return res.writeHead(400).end('{"error":"Compass is open."}');
      res.end(JSON.stringify({ quitting: true, pid: program.pid }));
      setTimeout(() => {
        program.kill('SIGKILL');
        fake.close();
        fake.closeAllConnections();
      }, 300);
    });
    await new Promise((resolve) => fake.listen(0, '127.0.0.1', resolve));
    return { port: fake.address().port, asked, end: () => { program.kill('SIGKILL'); fake.close(); fake.closeAllConnections(); } };
  };

  it('closes a Compass that waits in the tray, and only when there is something to install', async () => {
    await update();
    const idle = await inTray();
    try {
      assert.equal((await update({ port: idle.port })).updated, false);
      assert.deepEqual(idle.asked, ['GET /api/health'], 'nothing new, so it goes on running');
    } finally {
      idle.end();
    }
    publish('README.md', 'v5\n');
    const app = await inTray();
    try {
      const r = await update({ port: app.port });
      assert.equal(r.updated, true);
      assert.ok(app.asked.includes('POST /api/desktop/quit'));
      assert.ok(r.lines.some((l) => /Closing Compass/.test(l)));
      assert.ok(r.lines.at(-1).includes('npm start'));
    } finally {
      app.end();
    }
  });

  it('changes nothing when that Compass does not close', async () => {
    publish('README.md', 'v6\n');
    const head = git(user, 'rev-parse', 'HEAD');
    const app = await inTray({ stubborn: true });
    try {
      await assert.rejects(update({ port: app.port }), (err) => err instanceof UpdateStop && /did not close/.test(err.message));
      assert.equal(git(user, 'rev-parse', 'HEAD'), head);
    } finally {
      app.end();
    }
    assert.equal((await update()).updated, true);
  });

  it('installs missing dependencies even when the code is already up to date', async () => {
    // New code that needs a package, as after a plain git pull with no npm install.
    publish('package.json', '{"name":"x","version":"1.0.0","dependencies":{"left-pad":"1.0.0"}}\n');
    assert.equal((await update()).installed, true);
    fs.rmSync(npmMarker());
    // The fake npm installs nothing, so the package is still missing next time.
    const again = await update();
    assert.equal(again.updated, false);
    assert.equal(again.installed, true);
    assert.ok(again.lines.some((l) => /some dependencies are missing/.test(l)));
    assert.equal(fs.readFileSync(npmMarker(), 'utf8').trim(), 'ci');
    fs.rmSync(npmMarker());
    // Once it is there, nothing is installed.
    fs.mkdirSync(path.join(user, 'node_modules', 'left-pad'), { recursive: true });
    fs.writeFileSync(path.join(user, 'node_modules', 'left-pad', 'package.json'), '{}');
    const done = await update();
    assert.deepEqual(done.lines.at(-1), 'Already up to date.');
    assert.equal(fs.existsSync(npmMarker()), false);
  });

  it('explains what to do in a folder that is not a git clone', async () => {
    const plain = fs.mkdtempSync(path.join(root, 'zip-'));
    await assert.rejects(update({ repoDir: plain }), (err) => err instanceof UpdateStop && /not a git clone/.test(err.message));
  });
});
