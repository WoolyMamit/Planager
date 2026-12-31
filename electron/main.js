// Compass as a desktop app. One window, no browser. The app's server runs
// inside this process on 127.0.0.1, the window shows it, and nothing else on
// the page changes. Your data stays where it always was (~/.compass, or
// ~/.planager from before the rename). The tray icon and the reminders are in
// desktop.js.
//
// The window is locked down: no Node in the page, a sandboxed renderer, no
// new windows, and no navigating away. Links to anything else go to the
// operating system: web pages to your browser, Obsidian notes to Obsidian,
// attachments to the app that opens that kind of file.

import { app, BrowserWindow, dialog, Menu, net, screen, session, shell } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import util from 'node:util';
import { getTaskFile } from '../src/core/files.js';
import { openDb } from '../src/db.js';
import { createServer } from '../src/server.js';
import { createDesktop } from './desktop.js';

const ICON = fileURLToPath(new URL(process.platform === 'win32' ? './icon.ico' : './icon.png', import.meta.url));
const PORT = Number(process.env.COMPASS_PORT || process.env.PLANAGER_PORT) || 4747;
const ORIGIN = `http://127.0.0.1:${PORT}`;
// The test planner (npm run test-app) runs as a second, separate app.
const PROFILE = process.env.COMPASS_PROFILE === 'test' ? 'test' : '';

// Attachments of these types open in their usual app. Anything else, scripts
// and programs above all, is shown in its folder instead of being run.
const OPEN_DIRECTLY = new Set([
  '.pdf', '.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp', '.heic', '.txt', '.md', '.csv', '.rtf',
  '.doc', '.docx', '.odt', '.xls', '.xlsx', '.ods', '.ppt', '.pptx', '.odp', '.pages', '.numbers', '.key',
]);
const EXTERNAL_PROTOCOLS = new Set(['https:', 'http:', 'mailto:', 'obsidian:']);

app.setName(PROFILE ? 'Compass (test planner)' : 'Compass');
// Window size and the app's own cache. Your planner is not kept here.
app.setPath('userData', path.join(app.getPath('appData'), PROFILE ? 'Compass Test' : 'Compass'));
const APP_ID = PROFILE ? 'compass.planner.test' : 'compass.planner';
if (process.platform === 'win32') app.setAppUserModelId(APP_ID);
// Started with the computer: wait in the tray, without a window.
const quietly = (argv) => argv.includes('--tray');

let db = null;
let server = null;
let desktop = null;
let win = null;
let ready = false; // the server answers, so a window has something to show
let asked = false; // opened a second time before that
let confirmedQuit = false;

// ---------- errors ----------

// Compass usually runs without a terminal, so what goes wrong is also written
// to a file. It starts over once it reaches a megabyte.
const LOG = path.join(app.getPath('userData'), 'compass.log');

function keepLog() {
  try {
    fs.mkdirSync(path.dirname(LOG), { recursive: true });
    if (fs.statSync(LOG, { throwIfNoEntry: false })?.size > 1e6) fs.rmSync(LOG);
  } catch {
    /* no log then */
  }
  const print = console.error;
  console.error = (...args) => {
    print(...args);
    try {
      fs.appendFileSync(LOG, `${new Date().toLocaleString('sv')} ${util.format(...args)}\n`);
    } catch {
      /* a full disk must not stop the app */
    }
  };
}

// ---------- small facts kept between runs: the window's size and place ----------

const stateFile = () => path.join(app.getPath('userData'), 'window.json');

function readState() {
  try {
    return JSON.parse(fs.readFileSync(stateFile(), 'utf8')) ?? {};
  } catch {
    return {};
  }
}

function writeState(change) {
  try {
    fs.mkdirSync(app.getPath('userData'), { recursive: true });
    fs.writeFileSync(stateFile(), JSON.stringify({ ...readState(), ...change }));
  } catch {
    /* only a convenience */
  }
}

function savedBounds() {
  try {
    const s = readState();
    const visible = screen.getAllDisplays().some(({ workArea: a }) => s.x < a.x + a.width - 80 && s.x + s.width > a.x + 80 && s.y >= a.y - 10 && s.y < a.y + a.height - 80);
    return visible ? s : { width: s.width, height: s.height, maximized: s.maximized };
  } catch {
    return {};
  }
}

function saveBounds() {
  if (win && !win.isDestroyed()) writeState({ ...win.getNormalBounds(), maximized: win.isMaximized() });
}

// ---------- links, attachments ----------

function openAttachment(id) {
  let file;
  try {
    file = getTaskFile(db, id);
  } catch {
    return;
  }
  if (!file.path || !fs.existsSync(file.path)) {
    dialog.showMessageBox(win, { type: 'warning', message: `${file.name} is missing from the attachments folder.` });
    return;
  }
  if (OPEN_DIRECTLY.has(path.extname(file.path).toLowerCase())) {
    shell.openPath(file.path).then((err) => {
      if (err) shell.showItemInFolder(file.path);
    });
  } else {
    shell.showItemInFolder(file.path);
  }
}

/** Anything the page tries to open that is not the app itself. */
function handleExternal(url) {
  if (url.startsWith(`${ORIGIN}/api/files/`)) {
    const id = Number(url.slice(`${ORIGIN}/api/files/`.length).split(/[/?#]/)[0]);
    if (Number.isInteger(id) && id > 0) openAttachment(id);
    return;
  }
  if (url.startsWith(`${ORIGIN}/`)) return;
  let protocol;
  try {
    protocol = new URL(url).protocol;
  } catch {
    return;
  }
  if (EXTERNAL_PROTOCOLS.has(protocol)) shell.openExternal(url);
}

// ---------- menu ----------

function buildMenu() {
  const isMac = process.platform === 'darwin';
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      ...(isMac ? [{ role: 'appMenu' }] : []),
      { role: 'fileMenu' },
      { role: 'editMenu' },
      {
        label: 'View',
        submenu: [
          { role: 'reload' },
          { type: 'separator' },
          { role: 'resetZoom' },
          { role: 'zoomIn' },
          { role: 'zoomOut' },
          { type: 'separator' },
          { role: 'togglefullscreen' },
          { role: 'toggleDevTools' },
        ],
      },
      { role: 'windowMenu' },
    ]),
  );
}

// ---------- the window ----------

/** Quitting mid-reply stops Claude, so ask first. Asks once per quit. */
function mayQuit() {
  if (confirmedQuit || !server?.assistant?.active) return true;
  const question = {
    type: 'question',
    buttons: ['Keep working', 'Quit anyway'],
    defaultId: 0,
    cancelId: 0,
    message: 'Claude is still working on a reply.',
    detail: 'Quitting stops it. What it already changed is kept.',
  };
  const choice = win ? dialog.showMessageBoxSync(win, question) : dialog.showMessageBoxSync(question);
  confirmedQuit = choice === 1;
  return confirmedQuit;
}

// macOS checks spelling itself. Everywhere else Electron would download a
// dictionary from Google's servers, so Compass brings its own and points the
// download at itself (public/dictionaries). Should a later Electron ask for a
// file that is not there, spelling stops being checked and nothing is fetched.
const OWN_SPELLCHECK = process.platform === 'darwin';

/** Before anything else uses the session: it asks for its languages as soon as it exists. */
function holdSpelling() {
  if (OWN_SPELLCHECK) return;
  session.defaultSession.setSpellCheckerLanguages([]);
  session.defaultSession.setSpellCheckerDictionaryDownloadURL(`${ORIGIN}/dictionaries/`);
}

/** Once the server can answer. */
function startSpelling() {
  if (!OWN_SPELLCHECK) session.defaultSession.setSpellCheckerLanguages(['en-US']);
}

/** The right-click menu: spelling in text fields, and cut, copy and paste. */
function contextMenu(_event, p) {
  const items = [];
  if (p.isEditable && p.misspelledWord) {
    for (const word of p.dictionarySuggestions.slice(0, 5)) items.push({ label: word, click: () => win.webContents.replaceMisspelling(word) });
    if (!items.length) items.push({ label: 'No suggestions', enabled: false });
    items.push(
      { type: 'separator' },
      { label: `Add "${p.misspelledWord}" to the dictionary`, click: () => session.defaultSession.addWordToSpellCheckerDictionary(p.misspelledWord) },
      { type: 'separator' },
    );
  }
  if (p.isEditable) items.push({ role: 'cut', enabled: p.editFlags.canCut });
  if (p.isEditable || p.selectionText.trim()) items.push({ role: 'copy', enabled: p.editFlags.canCopy });
  if (p.isEditable) items.push({ role: 'paste', enabled: p.editFlags.canPaste }, { type: 'separator' }, { role: 'selectAll' });
  if (items.length) Menu.buildFromTemplate(items).popup({ window: win });
}

/** Shows the window, opening it if it was closed. `hash` is the page to show. */
function openWindow(hash) {
  if (!win) return createWindow(hash);
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
  if (hash) win.webContents.executeJavaScript(`location.hash = ${JSON.stringify(hash)}`).catch(() => {});
}

function createWindow(hash = '') {
  const s = savedBounds();
  win = new BrowserWindow({
    width: s.width ?? 1366,
    height: s.height ?? 860,
    ...(s.x !== undefined ? { x: s.x, y: s.y } : {}),
    minWidth: 720,
    minHeight: 520,
    title: app.getName(),
    icon: ICON,
    backgroundColor: '#e9e0c8',
    autoHideMenuBar: process.platform !== 'darwin',
    show: false,
    webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false, spellcheck: true },
  });
  if (s.maximized) win.maximize();
  win.once('ready-to-show', () => win.show());
  win.webContents.on('did-change-theme-color', (_event, color) => color && win?.setBackgroundColor(color));

  win.webContents.on('context-menu', contextMenu);
  win.webContents.setWindowOpenHandler(({ url }) => {
    handleExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (event, url) => {
    if (url.startsWith(`${ORIGIN}/`)) return;
    event.preventDefault();
    handleExternal(url);
  });

  win.on('close', (event) => {
    saveBounds();
    // Compass goes on in the tray, and so does Claude. Without a tray this quits.
    if (!desktop.wouldStay() && !mayQuit()) event.preventDefault();
  });
  win.on('closed', () => {
    win = null;
  });

  win.loadURL(`${ORIGIN}/${hash}`);
}

// ---------- start and stop ----------

function listen() {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(PORT, '127.0.0.1', () => {
      server.off('error', reject);
      resolve();
    });
  });
}

async function anotherCompassOn(port) {
  try {
    const r = await fetch(`http://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(1000) });
    return ['compass', 'planager'].includes((await r.json()).app);
  } catch {
    return false;
  }
}

async function start() {
  keepLog();
  if (process.platform === 'darwin' && app.dock) app.dock.setIcon(ICON);
  holdSpelling();
  // Pages may not ask for the camera, notifications or anything else.
  session.defaultSession.setPermissionRequestHandler((_wc, permission, done) => done(permission === 'clipboard-sanitized-write'));
  buildMenu();
  try {
    db = openDb();
  } catch (err) {
    dialog.showErrorBox('Compass could not open your planner', err.message);
    app.exit(1);
    return;
  }
  desktop = createDesktop({
    db,
    appId: APP_ID,
    test: !!PROFILE,
    window: () => win,
    openWindow,
    busy: () => !!server?.assistant?.active,
    state: { read: readState, write: writeState },
  });
  // The system's own network: its proxy, and the certificates a virus scanner may have added.
  server = createServer(db, PORT, { desktop, logged: LOG, fetch: (url, options) => net.fetch(url, options) });
  try {
    await listen();
  } catch (err) {
    const message = err.code === 'EADDRINUSE'
      ? (await anotherCompassOn(PORT))
        ? 'Compass is already running from a terminal (npm run serve). Stop it there with Ctrl+C, then open the app again.'
        : `Port ${PORT} is taken by another program. Close it, or start Compass with COMPASS_PORT set to a free port.`
      : err.message;
    dialog.showErrorBox('Compass could not start', message);
    app.exit(1);
    return;
  }
  startSpelling();
  console.log(`Compass is open. Data file: ${db.file}`);
  desktop.start();
  server.chores.start();
  ready = true;
  if (asked || !(quietly(process.argv) && desktop.inTray())) createWindow();
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  // Opened again while it runs: show the window. Not when it was the computer starting up.
  app.on('second-instance', (_event, argv) => {
    if (quietly(argv)) return;
    if (ready) openWindow();
    else asked = true;
  });
  app.on('activate', () => ready && openWindow());
  app.whenReady().then(start);
  // Closing the window leaves Compass in the tray while a reminder is switched on, and quits it otherwise.
  app.on('window-all-closed', () => {
    if (!desktop?.staysOpen()) app.quit();
  });
  app.on('before-quit', (event) => {
    saveBounds();
    if (!mayQuit()) event.preventDefault();
  });
  app.on('will-quit', (event) => {
    if (!server) return;
    event.preventDefault();
    const s = server;
    server = null;
    desktop.stop();
    s.assistant.shutdown();
    // Open polling connections can hold close() up, so do not wait long.
    let finished = false;
    const done = () => {
      if (finished) return;
      finished = true;
      try {
        db?.close();
      } catch {
        /* already closed */
      }
      app.exit(0);
    };
    s.close(done);
    setTimeout(done, 1500).unref();
  });
}
