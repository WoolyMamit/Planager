import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { openDb } from '../src/db.js';
import { unconfirmedSessions } from '../src/core/schedule.js';
import { getSettings } from '../src/core/settings.js';
import { todayLocal } from '../src/core/time.js';
import { MARKER, checkRoot, seed } from '../scripts/seed-test.js';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'planager-seed-'));
after(() => fs.rmSync(dir, { recursive: true, force: true }));
const envFor = (name) => ({ COMPASS_TEST_ROOT: path.join(dir, name) });
const count = (db, sql) => db.prepare(sql).get().n;
const sampleCount = fs.readdirSync(new URL('../samples/assignments/', import.meta.url)).length;

describe('test data', () => {
  it('builds a student month with every sample file attached and the map copied', () => {
    const env = envFor('full');
    const out = seed({ env });
    assert.ok(fs.existsSync(path.join(out.root, MARKER)));
    const db = openDb(out.db);
    try {
      assert.equal(count(db, "SELECT COUNT(*) AS n FROM tasks WHERE status = 'open'"), 13);
      assert.equal(count(db, "SELECT COUNT(*) AS n FROM tasks WHERE status = 'done' AND actual_minutes > 0"), 4);
      assert.equal(count(db, 'SELECT COUNT(*) AS n FROM task_files'), sampleCount);
      for (const f of db.prepare('SELECT task_id, stored_name FROM task_files').all()) {
        assert.ok(fs.existsSync(path.join(out.root, 'files', String(f.task_id), f.stored_name)));
      }
      assert.equal(count(db, 'SELECT COUNT(*) AS n FROM recurring_events'), 7);
      assert.equal(count(db, 'SELECT COUNT(*) AS n FROM recurring_events WHERE pauses'), 5);
      assert.equal(count(db, 'SELECT COUNT(*) AS n FROM breaks'), 1);
      assert.equal(count(db, 'SELECT COUNT(*) AS n FROM tasks WHERE repeat_every = 1'), 1);
      assert.equal(count(db, 'SELECT COUNT(*) AS n FROM projects'), 10);
      assert.equal(count(db, "SELECT COUNT(*) AS n FROM tasks WHERE status = 'open' AND project_id IS NULL"), 3);
      assert.equal(unconfirmedSessions(db).length, 1);
      assert.ok(count(db, `SELECT COUNT(*) AS n FROM transactions WHERE date > '${todayLocal()}'`) === 0);
      assert.equal(getSettings(db).map.folder, out.mapFolder);
      const notes = fs.readdirSync(out.mapFolder, { recursive: true }).filter((f) => String(f).endsWith('.md'));
      assert.equal(notes.length, 5);
      assert.match(fs.readFileSync(path.join(out.mapFolder, 'Work', 'Focus.md'), 'utf8'), /1\.4 times the estimate/);
      assert.equal(count(db, 'SELECT COUNT(*) AS n FROM map_changes'), 1);
    } finally {
      db.close();
    }
  });

  it('refuses to seed twice, and --fresh starts over', () => {
    const env = envFor('twice');
    seed({ env });
    assert.throws(() => seed({ env }), /already has data/);
    const out = seed({ env, argv: ['--fresh'] });
    const db = openDb(out.db);
    try {
      assert.equal(count(db, 'SELECT COUNT(*) AS n FROM tasks'), 17);
      assert.equal(count(db, 'SELECT COUNT(*) AS n FROM map_changes'), 1);
    } finally {
      db.close();
    }
  });

  it('never deletes a folder it did not make', () => {
    const env = envFor('mine');
    fs.mkdirSync(env.COMPASS_TEST_ROOT);
    fs.writeFileSync(path.join(env.COMPASS_TEST_ROOT, 'notes.txt'), 'keep me');
    assert.throws(() => seed({ env, argv: ['--fresh'] }), /did not make/);
    assert.equal(fs.readFileSync(path.join(env.COMPASS_TEST_ROOT, 'notes.txt'), 'utf8'), 'keep me');
  });

  it('refuses the real planner folder and folders that hold it', () => {
    const home = os.homedir();
    assert.throws(() => checkRoot(home, {}), /too broad/);
    for (const folder of ['.compass', '.planager']) {
      assert.throws(() => checkRoot(path.join(home, folder), {}), /real planner/);
      assert.throws(() => checkRoot(path.join(home, folder, 'sub'), {}), /real planner/);
    }
    const custom = path.join(dir, 'real');
    assert.throws(() => checkRoot(custom, { COMPASS_DB: path.join(custom, 'compass.db') }), /real planner/);
    assert.throws(() => checkRoot(custom, { PLANAGER_DB: path.join(custom, 'planager.db') }), /real planner/);
    assert.doesNotThrow(() => checkRoot(path.join(dir, 'other'), { COMPASS_DB: path.join(custom, 'compass.db') }));
  });

  it('can leave the map empty, and never copies over notes that exist', () => {
    const empty = seed({ env: envFor('empty'), argv: ['--empty-map'] });
    assert.deepEqual(fs.readdirSync(empty.mapFolder), []);

    const vault = path.join(dir, 'obsidian', 'About me');
    fs.mkdirSync(vault, { recursive: true });
    fs.writeFileSync(path.join(vault, 'Mine.md'), '# Mine\n');
    const out = seed({ env: envFor('vault'), argv: ['--map', vault] });
    assert.equal(out.copiedMap, false);
    assert.deepEqual(fs.readdirSync(vault), ['Mine.md']);
    const db = openDb(out.db);
    try {
      assert.equal(getSettings(db).map.folder, vault);
      assert.equal(count(db, 'SELECT COUNT(*) AS n FROM map_changes'), 0);
    } finally {
      db.close();
    }
  });

  it('rejects unknown options', () => {
    assert.throws(() => seed({ env: envFor('typo'), argv: ['--frsh'] }), /Unknown option --frsh/);
  });
});
