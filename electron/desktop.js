// The part of Compass outside its window: the icon in the system tray, the
// reminders, starting with the computer, and picking a folder.
//
// Compass stays in the tray when its window closes, as long as a reminder is
// switched on. A closed app cannot remind you of anything. With all of them off
// closing the window quits, as it always did.
//
// Reminders on Windows are tray notifications, not Electron's Notification.
// That class adds a second Start menu entry of its own, called "Electron",
// which opens an empty window. Merely asking Notification.isSupported() does it.

import { app, dialog, Menu, nativeImage, Notification, powerMonitor, shell, Tray } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { UserError } from '../src/core/errors.js';
import { remindersOn, takeReminders } from '../src/core/reminders.js';
import { getSettings } from '../src/core/settings.js';
import { loginItem, shortcut, shortcutToWrite } from './start-menu.js';

const here = (name) => fileURLToPath(new URL(name, import.meta.url));
const APP_DIR = here('..').replace(/[\\/]+$/, '');
const WINDOWS = process.platform === 'win32';
const ICO = here('./icon.ico');
const CHECK_EVERY = 20_000;
const APART = 7000; // Windows shows one tray notification at a time

/**
 * @param {object} o
 * @param {object} o.db the open planner
 * @param {string} o.appId the Windows app ID
 * @param {boolean} o.test the test planner: no tray, no reminders, nothing in the Start menu
 * @param {() => Electron.BrowserWindow|null} o.window
 * @param {(hash?: string) => void} o.openWindow shows the window, at a page if given
 * @param {() => boolean} o.busy Claude is working on a reply
 * @param {{ read: () => object, write: (o: object) => void }} o.state small facts kept between runs
 */
export function createDesktop({ db, appId, test, window, openWindow, busy, state }) {
  let tray = null;
  let timer = null;
  let current = null; // the reminder a click on the tray notification belongs to
  let waiting = [];
  let pause = null;
  const shown = new Map(); // notification -> when it stops being useful
  // Never asked on Windows, see above.
  const supported = !test && (WINDOWS || Notification.isSupported());

  const clockTime = (at) =>
    new Date(2000, 0, 1, Number(at.slice(11, 13)), Number(at.slice(14, 16))).toLocaleTimeString(app.getLocale(), { hour: 'numeric', minute: '2-digit' });
  const wanted = () => {
    if (!supported) return false;
    try {
      return remindersOn(getSettings(db));
    } catch {
      return false;
    }
  };

  // ---------- the tray ----------

  function addTray() {
    if (tray) return;
    // The entry in the Start menu gives the reminders Compass's name and picture.
    if (WINDOWS) addToStartMenu();
    tray = new Tray(WINDOWS ? ICO : here('./tray.png'));
    tray.setToolTip('Compass');
    tray.setContextMenu(Menu.buildFromTemplate([
      { label: 'Open Compass', click: () => openWindow() },
      { type: 'separator' },
      { label: 'Quit Compass', click: () => app.quit() },
    ]));
    tray.on('click', () => openWindow());
    tray.on('balloon-click', () => openWindow(current?.open));
  }

  function removeTray() {
    tray?.destroy();
    tray = null;
  }

  /** Is there an icon to come back to? Without one, a closed window would leave a program nobody can reach. */
  function hasTray() {
    try {
      addTray();
    } catch (err) {
      console.error('Compass could not put its icon in the system tray:', err);
      removeTray();
    }
    return !!tray;
  }

  /** The tray icon is there exactly while a reminder is switched on. */
  function sync() {
    if (wanted()) hasTray();
    else if (tray && window()) removeTray();
  }

  // ---------- reminders ----------

  function show(r) {
    const silent = !getSettings(db).sound.on;
    if (WINDOWS) {
      if (!tray) return;
      current = r;
      tray.displayBalloon({ iconType: 'custom', icon: nativeImage.createFromPath(ICO), title: r.title, content: r.body, noSound: silent, respectQuietTime: true });
      return;
    }
    const n = new Notification({ title: r.title, body: r.body, silent, icon: here('./icon.png') });
    shown.set(n, r.until);
    n.on('click', () => {
      shown.delete(n);
      openWindow(r.open);
    });
    n.on('close', () => shown.delete(n));
    n.show();
  }

  /** One after the other, so the second does not wipe out the first. */
  function queue(list) {
    waiting.push(...list);
    if (pause || !waiting.length) return;
    show(waiting.shift());
    pause = setTimeout(() => {
      pause = null;
      queue([]);
    }, APART);
  }

  function check() {
    try {
      sync();
      if (!wanted()) return;
      queue(takeReminders(db, { time: clockTime }));
      const now = new Date();
      for (const [n, until] of shown) if (new Date(until) < now) n.close();
    } catch (err) {
      console.error('Compass could not check its reminders:', err);
    }
  }

  // ---------- Windows: Start menu ----------

  function addToStartMenu() {
    try {
      const programs = path.join(app.getPath('appData'), 'Microsoft', 'Windows', 'Start Menu', 'Programs');
      const want = shortcut({ electron: process.execPath, appDir: APP_DIR, icon: ICO, appId });
      const job = shortcutToWrite(programs, want, (file) => (fs.existsSync(file) ? shell.readShortcutLink(file) : null));
      if (job && !shell.writeShortcutLink(job.file, job.operation, want)) console.error(`Compass could not write ${job.file}`);
    } catch (err) {
      console.error('Compass could not add itself to the Start menu:', err);
    }
  }

  const login = loginItem({ electron: process.execPath, appDir: APP_DIR });
  const canOpenAtLogin = WINDOWS && !test;

  return {
    // ---------- for electron/main.js ----------
    start() {
      check();
      timer = setInterval(check, CHECK_EVERY);
      // Awake again: say what came due meanwhile, if it still helps.
      powerMonitor.on('resume', check);
      powerMonitor.on('unlock-screen', check);
    },
    stop() {
      clearInterval(timer);
      clearTimeout(pause);
      for (const n of shown.keys()) n.close();
      removeTray();
    },
    wouldStay: wanted,
    /** The window was closed. True if Compass stays, and the first time it says so. */
    staysOpen() {
      if (!wanted() || !hasTray()) return false;
      if (!state.read().tray_explained) {
        state.write({ tray_explained: true });
        queue([{ title: 'Compass is still running', body: 'That way it can remind you. Click its icon by the clock to open it, right-click it to quit.', until: '9999-01-01T00:00' }]);
      }
      return true;
    },

    // ---------- for the server (src/api.js) ----------
    inTray: () => !window() && !!tray,
    status: () => ({
      desktop: true,
      test,
      reminders: supported,
      can_open_at_login: canOpenAtLogin,
      opens_at_login: canOpenAtLogin && app.getLoginItemSettings(login).openAtLogin,
    }),
    showExample() {
      if (!supported) throw new UserError(test ? 'The test planner gives no reminders.' : 'This computer has nothing that shows notifications.');
      if (!hasTray()) throw new UserError('Compass could not put its icon by the clock, which its reminders need. The log says why.');
      queue([{ title: 'MATH 221 in 10 minutes', body: 'This is what a reminder looks like.', until: '9999-01-01T00:00' }]);
      return { shown: true };
    },
    openAtLogin(on) {
      if (!canOpenAtLogin) throw new UserError('Compass can only start with the computer on Windows.');
      app.setLoginItemSettings({ ...login, openAtLogin: on });
      return { opens_at_login: app.getLoginItemSettings(login).openAtLogin };
    },
    async pickFolder({ from } = {}) {
      const start = from && path.isAbsolute(from) && fs.existsSync(from) ? from : app.getPath('home');
      const r = await dialog.showOpenDialog(window(), { title: 'Choose a folder for the second copy', defaultPath: start, properties: ['openDirectory', 'createDirectory'] });
      return { folder: r.canceled ? null : r.filePaths[0] };
    },
    /** For npm run update. Only when the window is closed and nothing is going on. */
    quitFromTray() {
      if (window() || !tray || busy()) throw new UserError('Compass is open. Close its window first.');
      setTimeout(() => app.quit(), 50); // after this answer is on its way
      return { quitting: true, pid: process.pid };
    },
  };
}
