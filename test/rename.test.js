// The app was called Planager before V2. A planner, an environment variable
// or a Claude Desktop entry from then must keep working after the rename.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { claudeSetupInfo, installIntoClaudeConfig, MCP_ENTRY } from '../src/claude-config.js';
import { deleteProject, getProject } from '../src/core/projects.js';
import { getTask } from '../src/core/tasks.js';
import { defaultDbPath, filesDir, MIGRATIONS, openDb } from '../src/db.js';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'compass-rename-'));
after(() => fs.rmSync(dir, { recursive: true, force: true }));

const touch = (file) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, '');
};

describe('data location', () => {
  it('uses ~/.compass for a new install', () => {
    const home = path.join(dir, 'new');
    assert.equal(defaultDbPath({ env: {}, home }), path.join(home, '.compass', 'compass.db'));
  });

  it('keeps using a planner made under the old name, where it is', () => {
    const home = path.join(dir, 'old');
    touch(path.join(home, '.planager', 'planager.db'));
    assert.equal(defaultDbPath({ env: {}, home }), path.join(home, '.planager', 'planager.db'));
  });

  it('prefers ~/.compass once it exists', () => {
    const home = path.join(dir, 'both');
    touch(path.join(home, '.planager', 'planager.db'));
    touch(path.join(home, '.compass', 'compass.db'));
    assert.equal(defaultDbPath({ env: {}, home }), path.join(home, '.compass', 'compass.db'));
  });

  it('honors COMPASS_DB first, then PLANAGER_DB', () => {
    const home = path.join(dir, 'env');
    const a = path.join(dir, 'a.db');
    const b = path.join(dir, 'b.db');
    assert.equal(defaultDbPath({ env: { COMPASS_DB: a, PLANAGER_DB: b }, home }), a);
    assert.equal(defaultDbPath({ env: { PLANAGER_DB: b }, home }), b);
  });

  it('keeps attachments in "files" next to either usual planner', () => {
    assert.equal(filesDir(path.join(dir, 'compass.db')), path.join(dir, 'files'));
    assert.equal(filesDir(path.join(dir, 'planager.db')), path.join(dir, 'files'));
    assert.equal(filesDir(path.join(dir, 'demo.db')), path.join(dir, 'demo-files'));
  });
});

describe('goals become projects', () => {
  it('carries goals, linked tasks, check-ins and measures over unchanged', () => {
    const file = path.join(dir, 'v3.db');
    const old = new DatabaseSync(file);
    for (const sql of MIGRATIONS.slice(0, 3)) old.exec(sql);
    old.exec(`
      INSERT INTO goals (id, title, kind, target_value, current_value, unit, created_at) VALUES (7, 'Save for Seville', 'numeric', 2500, 900, 'USD', '2026-11-01T09:00');
      INSERT INTO goals (id, title, created_at) VALUES (8, 'MATH 221', '2026-11-01T09:00');
      INSERT INTO tasks (id, title, goal_id, created_at) VALUES (1, 'Scholarship essay', 7, '2026-11-02T09:00');
      INSERT INTO tasks (id, title, goal_id, status, created_at) VALUES (2, 'Problem set 5', 8, 'done', '2026-11-02T09:00');
      INSERT INTO goal_checkins (goal_id, date, note, created_at) VALUES (7, '2026-12-01', 'Saved 100 this month', '2026-12-01T09:00');
      PRAGMA user_version = 3;`);
    old.close();

    const db = openDb(file);
    try {
      const saving = getProject(db, 7);
      assert.equal(saving.title, 'Save for Seville');
      assert.equal(saving.progress, 0.36);
      assert.equal(saving.image, '');
      assert.deepEqual(saving.tasks.map((t) => t.title), ['Scholarship essay']);
      assert.equal(saving.checkins[0].note, 'Saved 100 this month');
      assert.equal(getProject(db, 8).tasks_done, 1);
      assert.equal(getTask(db, 1).project_title, 'Save for Seville');
      // The foreign keys moved with the tables.
      deleteProject(db, 7);
      assert.equal(getTask(db, 1).project_id, null);
      assert.equal(db.prepare('SELECT COUNT(*) AS n FROM project_checkins').get().n, 0);
      assert.equal(db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE name LIKE '%goal%'").get().n, 0);
    } finally {
      db.close();
    }
  });
});

describe('Claude Desktop entry', () => {
  const ours = { command: 'node', args: ['/Users/me/Planager/src/mcp.js'], env: { PLANAGER_DB: '/x.db' } };
  const other = { command: 'python', args: ['server.py'] };

  it('replaces the old "planager" entry and keeps other servers', () => {
    const file = path.join(dir, 'cfg1', 'claude_desktop_config.json');
    touch(file);
    fs.writeFileSync(file, JSON.stringify({ mcpServers: { planager: ours, weather: other }, theme: 'dark' }));
    const result = installIntoClaudeConfig('/data/compass.db', file);
    const config = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.equal(result.replaced_old, true);
    assert.deepEqual(Object.keys(config.mcpServers).sort(), ['compass', 'weather']);
    assert.deepEqual(config.mcpServers.compass.args, [MCP_ENTRY]);
    assert.equal(config.mcpServers.compass.env.COMPASS_DB, '/data/compass.db');
    assert.equal(config.theme, 'dark');
    assert.ok(fs.existsSync(result.backup));
  });

  it('leaves a "planager" entry alone if it is some other program', () => {
    const file = path.join(dir, 'cfg2', 'claude_desktop_config.json');
    touch(file);
    fs.writeFileSync(file, JSON.stringify({ mcpServers: { planager: other } }));
    const result = installIntoClaudeConfig('/data/compass.db', file);
    assert.equal(result.replaced_old, false);
    assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(file, 'utf8')).mcpServers).sort(), ['compass', 'planager']);
  });

  it('reports a setup from before the rename as working, under the old name', () => {
    const saved = process.env.XDG_CONFIG_HOME;
    process.env.XDG_CONFIG_HOME = path.join(dir, 'xdg');
    try {
      const file = path.join(dir, 'xdg', 'Claude', 'claude_desktop_config.json');
      touch(file);
      fs.writeFileSync(file, JSON.stringify({ mcpServers: { planager: { ...ours, args: [MCP_ENTRY] } } }));
      const info = claudeSetupInfo('/data/compass.db');
      if (process.platform === 'linux') {
        assert.equal(info.installed, true);
        assert.equal(info.old_name, true);
      }
    } finally {
      if (saved === undefined) delete process.env.XDG_CONFIG_HOME;
      else process.env.XDG_CONFIG_HOME = saved;
    }
  });
});
