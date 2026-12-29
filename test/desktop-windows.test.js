// The tray and the reminders the way they run on Windows, against a stand-in
// for Electron (test/fixtures/fake-electron.mjs). Real Windows draws the icon
// and the notification. This checks that Compass asks for the right ones.

import assert from 'node:assert/strict';
import { register } from 'node:module';
import { after, afterEach, beforeEach, describe, it, mock } from 'node:test';
import { createBlock } from '../src/core/schedule.js';
import { updateSettings } from '../src/core/settings.js';
import { createTask } from '../src/core/tasks.js';
import { formatDateTime } from '../src/core/time.js';
import { openDb } from '../src/db.js';

const fake = new URL('./fixtures/fake-electron.mjs', import.meta.url).href;
register(`data:text/javascript,${encodeURIComponent(`export const resolve = (s, c, next) => (s === 'electron' ? { url: ${JSON.stringify(fake)}, shortCircuit: true } : next(s, c));`)}`);
const platform = Object.getOwnPropertyDescriptor(process, 'platform');
Object.defineProperty(process, 'platform', { ...platform, value: 'win32' });
const { breakTray, calls, powerMonitor, trays } = await import(fake);
const { createDesktop } = await import('../electron/desktop.js');
after(() => Object.defineProperty(process, 'platform', platform));

let db;
let win;
let opened;
let facts;
let desktop;
const at = (minutes) => formatDateTime(new Date(Date.now() + minutes * 60_000));
const event = (title, minutes) => createBlock(db, { kind: 'event', title, start: at(minutes), end: at(minutes + 60) });
const balloons = () => calls.filter(([what]) => what === 'balloon').map(([, o]) => o.title);
const make = (test = false) =>
  createDesktop({ db, appId: 'compass.planner', test, window: () => win, openWindow: (hash) => opened.push(hash), busy: () => false, state: { read: () => facts, write: (f) => Object.assign(facts, f) } });

beforeEach(() => {
  mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: new Date(2027, 0, 18, 12, 0) });
  db = openDb(':memory:');
  calls.length = 0;
  win = {};
  opened = [];
  facts = {};
  breakTray(false);
  desktop = make();
});
afterEach(() => {
  desktop.stop();
  powerMonitor.removeAllListeners();
  mock.timers.reset();
  db.close();
});

describe('Compass on Windows', () => {
  it('puts itself by the clock and in the Start menu, and reminds from there', () => {
    event('Dentist', 8);
    desktop.start();
    assert.equal(trays.length, 1);
    assert.match(trays[0].icon, /icon\.ico$/);
    assert.deepEqual(trays[0].menu.map((m) => m.label ?? m.type), ['Open Compass', 'separator', 'Quit Compass']);
    const [, file, operation, details] = calls.find(([what]) => what === 'shortcut');
    assert.match(file, /Start Menu\\Programs\\Compass\.lnk$/);
    assert.deepEqual([operation, details.appUserModelId, details.target], ['create', 'compass.planner', process.execPath]);
    const [, balloon] = calls.find(([what]) => what === 'balloon');
    assert.deepEqual([balloon.title, balloon.content, balloon.noSound, balloon.iconType], ['Dentist in 8 minutes', '12:08 PM - 1:08 PM', false, 'custom']);
  });

  it('shows several one after the other, and a click opens the one on screen', () => {
    const t = createTask(db, { title: 'Essay' });
    createBlock(db, { kind: 'task', task_id: t.id, start: at(5), end: at(65) });
    event('Dentist', 6);
    desktop.start();
    assert.deepEqual(balloons(), ['Essay in 5 minutes']);
    trays[0].emit('balloon-click');
    mock.timers.tick(7000);
    assert.deepEqual(balloons(), ['Essay in 5 minutes', 'Dentist in 6 minutes']);
    trays[0].emit('balloon-click');
    trays[0].emit('click');
    assert.deepEqual(opened, [`#/tasks/${t.id}`, '#/calendar/week/2027-01-18', undefined]);
  });

  it('keeps looking while it waits, and when the computer wakes up', () => {
    desktop.start();
    event('Choir', 11);
    mock.timers.tick(40_000);
    assert.deepEqual(balloons(), []);
    mock.timers.tick(40_000);
    assert.deepEqual(balloons(), ['Choir in 10 minutes']);
    mock.timers.tick(60 * 60_000);
    event('Rowing', 3);
    powerMonitor.emit('resume');
    assert.deepEqual(balloons(), ['Choir in 10 minutes', 'Rowing in 3 minutes']);
  });

  it('is silent when Compass is', () => {
    updateSettings(db, { sound: { on: false } });
    event('Dentist', 8);
    desktop.start();
    assert.equal(calls.find(([what]) => what === 'balloon')[1].noSound, true);
  });

  it('stays when the window closes, and says so the first time only', () => {
    desktop.start();
    assert.equal(desktop.inTray(), false);
    win = null;
    assert.equal(desktop.staysOpen(), true);
    assert.equal(desktop.inTray(), true);
    assert.equal(desktop.staysOpen(), true);
    mock.timers.tick(20_000);
    assert.deepEqual(balloons(), ['Compass is still running']);
    assert.deepEqual(desktop.quitFromTray(), { quitting: true, pid: process.pid });
    mock.timers.tick(100);
    assert.ok(calls.some(([what]) => what === 'quit'));
  });

  it('quits with its window when every reminder is off, or when there can be no icon', () => {
    desktop.start();
    updateSettings(db, { reminders: { start: false, due: false, bills: false } });
    mock.timers.tick(20_000);
    assert.equal(trays.length, 0);
    assert.equal(desktop.staysOpen(), false);
    updateSettings(db, { reminders: { due: true } });
    breakTray(true);
    const { error } = console;
    console.error = () => {};
    try {
      assert.equal(desktop.staysOpen(), false, 'a program without a window or an icon could never be reached');
      assert.throws(() => desktop.showExample(), /could not put its icon by the clock/);
    } finally {
      console.error = error;
    }
  });

  it('starts with the computer when asked, and picks folders', async () => {
    assert.deepEqual(desktop.status(), { desktop: true, test: false, reminders: true, can_open_at_login: true, opens_at_login: false });
    assert.deepEqual(desktop.openAtLogin(true), { opens_at_login: true });
    const [, asked] = calls.find(([what]) => what === 'set login');
    assert.deepEqual([asked.openAtLogin, asked.path, asked.args.at(-1)], [true, process.execPath, '--tray']);
    assert.ok(!asked.args[0].includes('"'), 'Electron adds the quotes');
    assert.equal(desktop.openAtLogin(false).opens_at_login, false);
    assert.deepEqual(await desktop.pickFolder({ from: '' }), { folder: 'E:\\' });
  });

  it('leaves the computer alone for the test planner', () => {
    event('Dentist', 8);
    const other = make(true);
    other.start();
    assert.deepEqual([trays.length, calls.length, other.staysOpen(), other.status().reminders], [0, 0, false, false]);
    assert.throws(() => other.showExample(), /test planner gives no reminders/);
    assert.throws(() => other.openAtLogin(true), /only start with the computer on Windows/);
    other.stop();
  });
});
