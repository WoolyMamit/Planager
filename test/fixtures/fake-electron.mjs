// Stands in for Electron as desktop.js sees it on Windows. Writes down every
// call. Notification must never be touched there: Electron answers by adding a
// second Start menu entry that opens an empty window.

import { EventEmitter } from 'node:events';

export const calls = [];
export const trays = [];
let login = false;
let trayWorks = true;
export const breakTray = (broken) => (trayWorks = !broken);

export const app = {
  getPath: (name) => `/users/sam/${name}`,
  getLocale: () => 'en-US',
  quit: () => calls.push(['quit']),
  getLoginItemSettings: (o) => (calls.push(['ask login', o]), { openAtLogin: login }),
  setLoginItemSettings: (o) => (calls.push(['set login', o]), (login = o.openAtLogin)),
};

export class Tray extends EventEmitter {
  constructor(icon) {
    super();
    if (!trayWorks) throw new Error('no tray today');
    this.icon = icon;
    trays.push(this);
  }
  setToolTip(text) {
    this.tip = text;
  }
  setContextMenu(menu) {
    this.menu = menu;
  }
  displayBalloon(o) {
    calls.push(['balloon', o]);
  }
  destroy() {
    trays.splice(trays.indexOf(this), 1);
  }
}

export class Notification {
  constructor() {
    throw new Error('Notification was used on Windows');
  }
  static isSupported() {
    throw new Error('Notification was asked about on Windows');
  }
}

export const Menu = { buildFromTemplate: (template) => template };
export const nativeImage = { createFromPath: (file) => ({ file }) };
export const powerMonitor = new EventEmitter();
export const shell = {
  readShortcutLink: () => null,
  writeShortcutLink: (file, operation, details) => (calls.push(['shortcut', file, operation, details]), true),
};
export const dialog = { showOpenDialog: async (_win, o) => (calls.push(['folder', o]), { canceled: false, filePaths: ['E:\\'] }) };
