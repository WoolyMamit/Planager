// The Start menu entry on Windows, and the server's side of the desktop app.
// The tray and the notifications themselves need Electron and are not covered here.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { loginItem, shortcut, shortcutToWrite } from '../electron/start-menu.js';
import { createServer } from '../src/server.js';
import { openDb } from '../src/db.js';

const PROGRAMS = 'C:\\Users\\Sam\\AppData\\Roaming\\Microsoft\\Windows\\Start Menu\\Programs';
const where = { electron: 'C:\\Users\\Sam\\My Apps\\Compass\\node_modules\\electron\\dist\\electron.exe', appDir: 'C:\\Users\\Sam\\My Apps\\Compass' };
const want = shortcut({ ...where, icon: `${where.appDir}\\electron\\icon.ico`, appId: 'compass.planner' });

describe('Start menu entry', () => {
  it('opens Compass from its folder, spaces and all', () => {
    assert.equal(want.args, '"C:\\Users\\Sam\\My Apps\\Compass"');
    assert.deepEqual([want.target, want.cwd, want.iconIndex, want.appUserModelId], [where.electron, where.appDir, 0, 'compass.planner']);
    // Electron adds the quotes here itself. A second pair would break the path.
    assert.deepEqual(loginItem(where), { path: where.electron, args: [where.appDir, '--tray'] });
  });

  it('is written once, and again only when the folder moved', () => {
    const files = {};
    const read = (f) => files[f] ?? null;
    const first = shortcutToWrite(PROGRAMS, want, read);
    assert.deepEqual(first, { file: `${PROGRAMS}\\Compass.lnk`, operation: 'create' });
    files[first.file] = { ...want, target: want.target.toUpperCase() };
    assert.equal(shortcutToWrite(PROGRAMS, want, read), null, 'Windows does not care about upper and lower case');
    files[first.file] = { ...want, args: '"C:\\Old\\Compass"' };
    assert.deepEqual(shortcutToWrite(PROGRAMS, want, read), { file: first.file, operation: 'replace' });
  });

  it("leaves another program's Compass alone", () => {
    const files = { [`${PROGRAMS}\\Compass.lnk`]: { target: 'C:\\Program Files\\Other\\Compass.exe', args: '', cwd: '', icon: '', appUserModelId: 'other.compass' } };
    const read = (f) => files[f] ?? null;
    assert.deepEqual(shortcutToWrite(PROGRAMS, want, read), { file: `${PROGRAMS}\\Compass Planner.lnk`, operation: 'create' });
    files[`${PROGRAMS}\\Compass Planner.lnk`] = { ...want, appUserModelId: 'someone.else' };
    assert.equal(shortcutToWrite(PROGRAMS, want, read), null);
  });
});

describe('the server and the desktop app', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'compass-desktop-'));
  const db = openDb(path.join(dir, 'compass.db'));
  const assistant = { active: null, shutdown() {} };
  const tray = { is: false, quit: 0 };
  const desktop = {
    inTray: () => tray.is,
    status: () => ({ desktop: true, reminders: true }),
    showExample: () => ({ shown: true }),
    pickFolder: async ({ from }) => ({ folder: `${from}/picked` }),
    openAtLogin: (on) => ({ opens_at_login: on }),
    quitFromTray: () => ({ quitting: true, pid: (tray.quit += 1) }),
  };
  const servers = [];
  const listen = async (options) => {
    const port = await new Promise((resolve) => {
      const s = net.createServer().listen(0, '127.0.0.1', () => {
        const { port: p } = s.address();
        s.close(() => resolve(p));
      });
    });
    const server = createServer(db, port, options);
    servers.push(server);
    await new Promise((resolve) => server.listen(port, '127.0.0.1', resolve));
    return async (method, url, body) => {
      const r = await fetch(`http://127.0.0.1:${port}${url}`, { method, headers: { 'content-type': 'application/json' }, body: body && JSON.stringify(body) });
      return { ...(await r.json()), status: r.status };
    };
  };
  let app;
  let browser;
  before(async () => {
    app = await listen({ assistant, desktop });
    browser = await listen({ assistant });
  });
  after(async () => {
    for (const s of servers) await new Promise((resolve) => s.close(resolve));
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('says it is in the tray only when nothing is going on', async () => {
    assert.deepEqual(await app('GET', '/api/health'), { status: 200, ok: true, app: 'compass' });
    tray.is = true;
    assert.equal((await app('GET', '/api/health')).tray, true);
    assert.equal((await browser('GET', '/api/health')).tray, undefined);
    assistant.active = { id: 1 };
    assert.equal((await app('GET', '/api/health')).tray, undefined);
    assistant.active = null;
    tray.is = false;
  });

  it('passes on what only the desktop can do, and a browser says so', async () => {
    assert.deepEqual(await app('POST', '/api/desktop/folder', { from: '/stick' }), { status: 200, folder: '/stick/picked' });
    assert.equal((await app('POST', '/api/desktop/reminder', {})).shown, true);
    assert.equal((await app('POST', '/api/desktop/login', { on: true })).opens_at_login, true);
    assert.equal((await app('POST', '/api/desktop/quit', {})).quitting, true);
    assert.deepEqual(await browser('GET', '/api/desktop'), { status: 200, desktop: false });
    for (const what of ['folder', 'reminder', 'login', 'quit']) {
      const r = await browser('POST', `/api/desktop/${what}`, {});
      assert.deepEqual([r.status, r.error], [400, 'Only the desktop app can do that.'], what);
    }
  });

  it('backs up and restores over the API, but not while Claude is working', async () => {
    await app('POST', '/api/tasks', { title: 'Then' });
    const made = await app('POST', '/api/backups', {});
    assert.deepEqual([made.status, made.backups.length, made.backups[0].reason, made.missed], [200, 1, 'manual', []]);
    await app('POST', '/api/tasks', { title: 'Since' });
    const [backup] = made.backups;
    assistant.active = { id: 1 };
    assert.match((await app('POST', '/api/backups/restore', backup)).error, /Claude is still working/);
    assistant.active = null;
    assert.equal((await app('POST', '/api/backups/restore', backup)).restored, backup.at);
    const tasks = await (await fetch(`http://127.0.0.1:${servers[0].address().port}/api/tasks`)).json();
    assert.deepEqual(tasks.map((t) => t.title), ['Then']);
    assert.equal((await app('POST', '/api/backups/restore', { name: 'nope.db', place: 'here' })).status, 400);
  });

  it('takes a semester, breaks and reschedules over the API', async () => {
    const s = await app('POST', '/api/semesters', {
      start_date: '2027-01-19', end_date: '2027-05-07', breaks: [{ title: 'Spring break', start_date: '2027-03-15', end_date: '2027-03-19' }],
      courses: [{ title: 'MATH 221', meetings: [{ weekdays: ['mon'], start_time: '10:00', end_time: '10:50' }], exam: { date: '2027-05-11', start_time: '08:00', end_time: '10:00' } }],
    });
    assert.deepEqual([s.status, s.title, s.courses.length], [200, 'Spring 2027', 1]);
    const form = await app('GET', `/api/semesters/${s.id}`);
    assert.equal((await app('PATCH', `/api/semesters/${s.id}`, { ...form, title: 'Spring term' })).title, 'Spring term');
    assert.equal((await app('POST', '/api/semesters', { start_date: '' })).status, 400);
    const week = await app('GET', '/api/calendar?start=2027-03-15&end=2027-03-22');
    assert.deepEqual([week.breaks.length, week.recurring.map((o) => o.date)], [1, ['2027-03-22']]);
    const b = await app('POST', '/api/breaks', { title: 'Holiday', start_date: '2027-02-15' });
    assert.equal((await app('PATCH', `/api/breaks/${b.id}`, { title: 'Day off' })).title, 'Day off');
    assert.equal((await app('DELETE', `/api/breaks/${b.id}`)).deleted, true);
    assert.equal((await app('DELETE', `/api/semesters/${s.id}`)).deleted, true);

    const t = await app('POST', '/api/tasks', { title: 'Essay', estimate_minutes: 60 });
    const found = await app('GET', `/api/tasks/${t.id}/find-time?minutes=60&spread=true`);
    assert.equal(found.sessions.length, 1);
    assert.equal((await app('POST', `/api/tasks/${t.id}/sessions`, { sessions: found.sessions })).status, 200);
    const late = await app('GET', '/api/late?minutes=15');
    assert.deepEqual([late.status, late.minutes, Array.isArray(late.moves)], [200, 15, true]);
    assert.equal((await app('POST', '/api/late', { moves: [] })).error, 'Nothing to move.');
    const block = await app('POST', '/api/blocks', { kind: 'task', task_id: t.id, start: '2027-01-20T10:00', end: '2027-01-20T11:00' });
    assert.match((await app('POST', `/api/blocks/${block.id}/finish`, {})).error, /not running/);
    assert.equal((await app('GET', `/api/blocks/${block.id}/next-slot`)).slot, null, 'the hour it needs is booked already');
    assert.equal((await app('POST', `/api/blocks/${block.id}/again`, { start: '2027-01-21T10:00', end: '2027-01-21T11:00' })).status, 200);
  });
});
