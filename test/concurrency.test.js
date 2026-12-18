// Several processes on one database, as in real use: the app, Claude Desktop's
// MCP server and the in-app assistant's MCP server all open the same file.

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { pathToFileURL } from 'node:url';
import { backupsDir } from '../src/backup.js';
import { MIGRATIONS, openDb, transaction } from '../src/db.js';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'planager-concurrency-'));
const src = (file) => pathToFileURL(path.resolve('src', file)).href;
after(() => fs.rmSync(dir, { recursive: true, force: true }));

/**
 * Starts `count` processes that all run `body` at the same instant, and
 * resolves with what each printed. `body` is module code with `db` (from openDb)
 * in scope unless it opens the file itself.
 */
function race(count, body) {
  // Real elapsed time, so a test run with a faked Date cannot stall the start.
  const now = () => performance.timeOrigin + performance.now();
  const startAt = now() + 600;
  const code = `
    const until = ${startAt};
    while (performance.timeOrigin + performance.now() < until) {}
    ${body}
  `;
  return Promise.all(
    Array.from({ length: count }, () =>
      new Promise((resolve) => {
        const child = spawn(process.execPath, ['--input-type=module', '-e', code]);
        let out = '';
        child.stdout.on('data', (d) => (out += d));
        child.stderr.on('data', (d) => (out += d));
        child.on('close', (status) => resolve({ status, out: out.trim() }));
      }),
    ),
  );
}

describe('several processes on one database', () => {
  it('upgrades an old database once when several processes open it together', async () => {
    const file = path.join(dir, 'old.db');
    // A version 1 database, as an older Compass left it.
    const { DatabaseSync } = await import('node:sqlite');
    const raw = new DatabaseSync(file);
    raw.exec('PRAGMA journal_mode = WAL');
    raw.exec(MIGRATIONS[0]);
    raw.exec('PRAGMA user_version = 1');
    raw.close();

    const results = await race(4, `
      const { openDb } = await import(${JSON.stringify(src('db.js'))});
      try {
        const db = openDb(${JSON.stringify(file)});
        console.log('version', db.prepare('PRAGMA user_version').get().user_version);
      } catch (err) {
        console.log('failed', err.message);
      }
    `);
    for (const r of results) assert.match(r.out, new RegExp(`version ${MIGRATIONS.length}$`), r.out);
    const backups = fs.readdirSync(backupsDir(file)).filter((f) => f.startsWith('old-'));
    assert.equal(backups.length, 1, 'one backup, made by the process that upgraded');
  });

  it('creates a new database when several processes open it together', async () => {
    const file = path.join(dir, 'fresh.db');
    const results = await race(5, `
      const { openDb } = await import(${JSON.stringify(src('db.js'))});
      try {
        const db = openDb(${JSON.stringify(file)});
        console.log('categories', db.prepare('SELECT COUNT(*) AS n FROM budget_categories').get().n);
      } catch (err) {
        console.log('failed', err.message);
      }
    `);
    const counts = results.map((r) => r.out.split('\n').pop());
    assert.equal(new Set(counts).size, 1, counts.join(' | '));
    assert.match(counts[0], /^categories \d+$/);
  });

  it('counts every project progress add made at the same time', async () => {
    const file = path.join(dir, 'projects.db');
    const db = openDb(file);
    const { createProject } = await import('../src/core/projects.js');
    const project = createProject(db, { title: 'Read', target_value: 1000 });
    const results = await race(4, `
      const { openDb } = await import(${JSON.stringify(src('db.js'))});
      const { logProjectProgress } = await import(${JSON.stringify(src('core/projects.js'))});
      const db = openDb(${JSON.stringify(file)});
      for (let i = 0; i < 50; i++) logProjectProgress(db, ${project.id}, { add: 1 });
      console.log('done');
    `);
    for (const r of results) assert.match(r.out, /done$/, r.out);
    assert.equal(db.prepare('SELECT current_value AS v FROM projects WHERE id = ?').get(project.id).v, 200);
    db.close();
  });

  it('never books one free slot twice when several processes schedule at once', async () => {
    const file = path.join(dir, 'slots.db');
    const db = openDb(file);
    const { createTask } = await import('../src/core/tasks.js');
    const task = createTask(db, { title: 'Write' });
    const results = await race(3, `
      const { openDb } = await import(${JSON.stringify(src('db.js'))});
      const { scheduleSessions } = await import(${JSON.stringify(src('core/schedule.js'))});
      const db = openDb(${JSON.stringify(file)});
      let booked = 0;
      for (let d = 1; d <= 28; d++) {
        const day = '2030-03-' + String(d).padStart(2, '0');
        try {
          scheduleSessions(db, [{ task_id: ${task.id}, start: day + 'T10:00', end: day + 'T11:00' }], { allowOutsideAvailability: true });
          booked++;
        } catch (err) {
          if (!/overlaps/.test(err.message)) throw err;
        }
      }
      console.log('booked', booked);
    `);
    const booked = results.reduce((n, r) => n + Number(/booked (\d+)$/.exec(r.out)?.[1] ?? NaN), 0);
    assert.equal(booked, 28, results.map((r) => r.out).join('\n'));
    const doubled = db.prepare('SELECT start_at FROM blocks GROUP BY start_at HAVING COUNT(*) > 1').all();
    assert.deepEqual(doubled, []);
    db.close();
  });
});

describe('transaction()', () => {
  it('nests: an inner failure undoes only the inner part', () => {
    const db = openDb(':memory:');
    db.exec('CREATE TABLE t (x INTEGER)');
    transaction(db, () => {
      db.prepare('INSERT INTO t VALUES (1)').run();
      assert.throws(() =>
        transaction(db, () => {
          db.prepare('INSERT INTO t VALUES (2)').run();
          throw new Error('inner');
        }),
        { message: 'inner' },
      );
      db.prepare('INSERT INTO t VALUES (3)').run();
    });
    assert.deepEqual(db.prepare('SELECT x FROM t ORDER BY x').all().map((r) => r.x), [1, 3]);
    assert.throws(() => transaction(db, () => { throw new Error('outer'); }), /outer/);
    assert.equal(db.isTransaction ?? false, false);
  });

  it('refuses an async function instead of committing before it finishes', () => {
    const db = openDb(':memory:');
    db.exec('CREATE TABLE t (x INTEGER)');
    assert.throws(() => transaction(db, async () => db.prepare('INSERT INTO t VALUES (1)').run()), /synchronous/);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM t').get().n, 0);
  });
});
