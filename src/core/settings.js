import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { BACKUP_HOME } from '../backup.js';
import { UserError } from './errors.js';
import { checkImageRef, pruneImages } from './images.js';
import { centsOrZero, has } from './validate.js';
import { WEEKDAYS, parseClock } from './time.js';

export const DEFAULT_SETTINGS = {
  // When Claude (or you) may schedule work sessions, per weekday.
  availability: {
    mon: [['18:00', '21:30']],
    tue: [['18:00', '21:30']],
    wed: [['18:00', '21:30']],
    thu: [['18:00', '21:30']],
    fri: [['18:00', '20:00']],
    sat: [['09:00', '12:00'], ['13:00', '17:00']],
    sun: [['13:00', '17:00']],
  },
  planning: {
    max_session_minutes: 90,
    min_session_minutes: 25,
    buffer_minutes: 10,
    max_planned_minutes_per_day: 240,
    // Free-text preferences passed to Claude when it plans.
    preferences: '',
  },
  week_start: 'sun',
  currency: 'USD',
  // The in-app assistant runs Claude Code. Empty values mean "find it" and
  // "use Claude Code's default model". web_search: when Claude may use Claude
  // Code's WebSearch tool (it runs on Anthropic's servers): never, only for
  // budget estimates, or for every message.
  assistant: {
    claude_path: '',
    model: '',
    web_search: 'budget',
  },
  // What Claude needs to estimate a monthly budget.
  budget_profile: {
    location: '',
    monthly_income_cents: 0,
    household: '',
    notes: '',
  },
  // Look of the app: one of five eras of maritime technology, oldest first in THEMES.
  // banner: the Overview picture. '' is built-in art that follows the time of
  // day, 'art:<preset>' fixed built-in art, 'file:<name>' your own image.
  appearance: {
    theme: 'steamship',
    effects: true,
    banner: '',
  },
  // What Compass sounds like. The sounds themselves follow the theme and the
  // time of day. Volumes are 0 to 100. away: the ship goes on while you use
  // other windows.
  sound: {
    on: true,
    ambience: 60,
    effects: 60,
    away: false,
  },
  // Desktop notifications: ten minutes before a class, an event or a session,
  // the evening before something is due, and the day a bill is due. While any
  // of them is on, closing the window leaves Compass in the system tray.
  reminders: {
    start: true,
    due: true,
    bills: true,
  },
  // A second place for the daily backup, such as a USB stick or a cloud drive
  // folder. copied_at is when the last copy went there. Only Compass sets it.
  backup: {
    folder: '',
    copied_at: '',
  },
  // How the Overview greets you. Empty: no name.
  profile: {
    name: '',
  },
  // Calendar display options. Daily spending is hidden unless you turn it on.
  calendar: {
    show_spending: false,
  },
  // The map of you: a folder of Markdown notes Claude keeps about you and
  // reads when it plans. Empty means not set up. Only the app can change it,
  // never Claude.
  map: {
    folder: '',
  },
};

const clone = (v) => JSON.parse(JSON.stringify(v));

export const THEMES = ['caravel', 'tallship', 'steamship', 'radar', 'satellite'];
// Themes from earlier versions map to their nearest match.
const LEGACY_THEMES = {
  midnight: 'tallship', aurora: 'radar', chart: 'caravel',
  verdigris: 'tallship', neon: 'steamship', parchment: 'caravel', green: 'radar', amber: 'steamship', enamel: 'satellite',
};

export function getSettings(db) {
  const settings = clone(DEFAULT_SETTINGS);
  for (const { key, value } of db.prepare('SELECT key, value FROM settings').all()) {
    if (!(key in settings)) continue;
    const parsed = JSON.parse(value);
    settings[key] =
      typeof parsed === 'object' && parsed && !Array.isArray(parsed) && key !== 'availability'
        ? { ...settings[key], ...parsed }
        : parsed;
  }
  const theme = LEGACY_THEMES[settings.appearance.theme] ?? settings.appearance.theme;
  settings.appearance.theme = THEMES.includes(theme) ? theme : DEFAULT_SETTINGS.appearance.theme;
  return settings;
}

function validateAvailability(av) {
  if (!av || typeof av !== 'object') throw new UserError('availability must be an object keyed by weekday');
  const out = {};
  for (const day of WEEKDAYS) {
    const ranges = av[day] ?? [];
    if (!Array.isArray(ranges)) throw new UserError(`availability.${day} must be a list of [start, end] pairs`);
    const parsed = ranges.map((r, i) => {
      if (!Array.isArray(r) || r.length !== 2) throw new UserError(`availability.${day}[${i}] must be [start, end]`);
      const s = parseClock(r[0], `availability.${day}[${i}] start`);
      const e = parseClock(r[1], `availability.${day}[${i}] end`);
      if (e <= s) throw new UserError(`availability.${day}[${i}]: end must be after start`);
      return [s, e, r];
    });
    parsed.sort((a, b) => a[0] - b[0]);
    for (let i = 1; i < parsed.length; i++) {
      if (parsed[i][0] < parsed[i - 1][1]) throw new UserError(`availability.${day} has overlapping ranges`);
    }
    out[day] = parsed.map(([, , r]) => [String(r[0]).trim().padStart(5, '0'), String(r[1]).trim().padStart(5, '0')]);
  }
  return out;
}

function intIn(value, field, min, max) {
  const n = Number(value);
  if (!Number.isInteger(n) || n < min || n > max) throw new UserError(`${field} must be a whole number from ${min} to ${max}`);
  return n;
}

function validatePlanning(p, current) {
  const merged = { ...current, ...p };
  return {
    max_session_minutes: intIn(merged.max_session_minutes, 'max_session_minutes', 10, 600),
    min_session_minutes: intIn(merged.min_session_minutes, 'min_session_minutes', 5, 600),
    buffer_minutes: intIn(merged.buffer_minutes, 'buffer_minutes', 0, 120),
    max_planned_minutes_per_day: intIn(merged.max_planned_minutes_per_day, 'max_planned_minutes_per_day', 15, 1440),
    preferences: String(merged.preferences ?? '').slice(0, 4000),
  };
}

export const WEB_SEARCH_MODES = ['off', 'budget', 'always'];

function validateAssistant(a, current) {
  if (!a || typeof a !== 'object') throw new UserError('assistant must be an object');
  const merged = { ...current, ...a };
  const claudePath = String(merged.claude_path ?? '').trim();
  if (claudePath.length > 1000) throw new UserError('claude_path is too long');
  // An executable path from settings gets run, so only accept a full path.
  if (claudePath && !path.isAbsolute(claudePath)) {
    throw new UserError('claude_path must be a full path, like /usr/local/bin/claude or C:\\Users\\you\\.local\\bin\\claude.exe');
  }
  const model = String(merged.model ?? '').trim();
  if (!/^[\w.\-[\]]{0,100}$/.test(model)) throw new UserError('model must be an alias like sonnet or opus, or a model ID');
  const webSearch = merged.web_search ?? 'budget';
  if (!WEB_SEARCH_MODES.includes(webSearch)) throw new UserError(`web_search must be one of ${WEB_SEARCH_MODES.join(', ')}`);
  return { claude_path: claudePath, model, web_search: webSearch };
}

function validateProfile(p, current) {
  if (!p || typeof p !== 'object') throw new UserError('budget_profile must be an object');
  const m = { ...current, ...p };
  let income = m.monthly_income_cents;
  if (has(p, 'monthly_income')) income = centsOrZero(p.monthly_income, 'monthly_income');
  income = Number(income) || 0;
  if (!Number.isInteger(income) || income < 0) throw new UserError('monthly_income must be zero or more');
  const text = (v, field, max) => {
    const s = String(v ?? '').trim();
    if (s.length > max) throw new UserError(`${field} is too long (max ${max} characters)`);
    return s;
  };
  return {
    location: text(m.location, 'location', 200),
    monthly_income_cents: income,
    household: text(m.household, 'household', 1000),
    notes: text(m.notes, 'notes', 4000),
  };
}

/**
 * The map folder: a full path ("~/" allowed), not the home folder or the top
 * of a drive. A missing folder is created if its parent exists, so a typo in
 * the parent is caught instead of creating a chain of folders.
 */
export function checkMapFolder(raw) {
  let s = String(raw ?? '').trim();
  if (!s) return '';
  if (s.length > 1000) throw new UserError('The map folder path is too long');
  if (s === '~' || s.startsWith('~/') || s.startsWith('~\\')) s = path.join(os.homedir(), s.slice(1));
  if (!path.isAbsolute(s)) {
    throw new UserError('The map folder must be a full path, like ~/Notes/About me or C:\\Users\\you\\Notes\\About me');
  }
  const folder = path.resolve(s);
  const same = (a, b) => (process.platform === 'linux' ? a === b : a.toLowerCase() === b.toLowerCase());
  if (same(folder, path.parse(folder).root) || same(folder, path.resolve(os.homedir()))) {
    throw new UserError('Pick a folder of its own for the map, not your home folder or the top of a drive');
  }
  let stat = null;
  try {
    stat = fs.statSync(folder);
  } catch {
    /* missing: created below */
  }
  if (stat && !stat.isDirectory()) throw new UserError(`${folder} is a file, not a folder`);
  if (!stat) {
    const parent = path.dirname(folder);
    if (!fs.existsSync(parent)) throw new UserError(`${parent} does not exist. Pick a folder that exists, or one inside it.`);
    try {
      fs.mkdirSync(folder);
    } catch (err) {
      throw new UserError(`Could not create ${folder}: ${err.message}`);
    }
  }
  return folder;
}

/**
 * The second backup folder: a full path to a folder that exists and can be
 * written to, away from the planner itself. Copies go into a "Compass backups"
 * folder inside it, so the top of a USB stick is fine.
 */
export function checkBackupFolder(raw, dbFile) {
  // Windows puts quotes around a path it copies.
  let s = String(raw ?? '').trim().replace(/^"(.*)"$/, '$1').trim();
  if (!s) return '';
  if (s.length > 1000) throw new UserError('The backup folder path is too long');
  if (s === '~' || s.startsWith('~/') || s.startsWith('~\\')) s = path.join(os.homedir(), s.slice(1));
  if (!path.isAbsolute(s)) throw new UserError('The backup folder must be a full path, like E:\\ or ~/OneDrive');
  const folder = path.resolve(s);
  if (!fs.statSync(folder, { throwIfNoEntry: false })?.isDirectory()) {
    throw new UserError(`${folder} is not there. Plug the drive in, or pick a folder that exists.`);
  }
  if (dbFile && dbFile !== ':memory:') {
    const home = path.dirname(path.resolve(dbFile));
    const same = (p) => (process.platform === 'linux' ? p : p.toLowerCase());
    if (same(folder) === same(home) || same(folder).startsWith(same(home) + path.sep)) {
      throw new UserError('Your planner is already in that folder. Pick one on another drive or in a cloud folder, so one accident cannot take both.');
    }
  }
  try {
    fs.mkdirSync(path.join(folder, BACKUP_HOME), { recursive: true });
    fs.accessSync(path.join(folder, BACKUP_HOME), fs.constants.W_OK);
  } catch (err) {
    throw new UserError(`Compass cannot write to ${folder}: ${err.message}`);
  }
  return folder;
}

/** Partially updates settings. Unknown keys are rejected. */
export function updateSettings(db, patch) {
  if (!patch || typeof patch !== 'object') throw new UserError('settings update must be an object');
  const current = getSettings(db);
  const next = {};
  let changedBanner = false;
  for (const [key, value] of Object.entries(patch)) {
    switch (key) {
      case 'availability':
        next.availability = validateAvailability(value);
        break;
      case 'planning':
        next.planning = validatePlanning(value, current.planning);
        if (next.planning.min_session_minutes > next.planning.max_session_minutes) {
          throw new UserError('min_session_minutes cannot exceed max_session_minutes');
        }
        break;
      case 'week_start':
        if (value !== 'sun' && value !== 'mon') throw new UserError('week_start must be "sun" or "mon"');
        next.week_start = value;
        break;
      case 'currency':
        if (!/^[A-Z]{3}$/.test(String(value))) throw new UserError('currency must be a 3-letter code like USD');
        next.currency = value;
        break;
      case 'assistant':
        next.assistant = validateAssistant(value, current.assistant);
        break;
      case 'budget_profile':
        next.budget_profile = validateProfile(value, current.budget_profile);
        break;
      case 'appearance': {
        const a = { ...current.appearance, ...(value ?? {}) };
        if (!THEMES.includes(a.theme)) throw new UserError(`theme must be one of ${THEMES.join(', ')}`);
        next.appearance = { theme: a.theme, effects: !!a.effects, banner: a.banner === current.appearance.banner ? a.banner : checkImageRef(db, a.banner, 'banner') };
        changedBanner = next.appearance.banner !== current.appearance.banner;
        break;
      }
      case 'sound': {
        if (!value || typeof value !== 'object' || Array.isArray(value)) throw new UserError('sound must be an object');
        const s = { ...current.sound, ...value };
        for (const k of ['ambience', 'effects']) {
          if (!Number.isInteger(s[k]) || s[k] < 0 || s[k] > 100) throw new UserError(`sound.${k} must be a whole number from 0 to 100`);
        }
        next.sound = { on: !!s.on, ambience: s.ambience, effects: s.effects, away: !!s.away };
        break;
      }
      case 'reminders': {
        if (!value || typeof value !== 'object' || Array.isArray(value)) throw new UserError('reminders must be an object');
        const r = { ...current.reminders, ...value };
        next.reminders = { start: !!r.start, due: !!r.due, bills: !!r.bills };
        break;
      }
      case 'backup': {
        if (!value || typeof value !== 'object' || Array.isArray(value)) throw new UserError('backup must be an object');
        const folder = checkBackupFolder(value.folder, db.file);
        next.backup = { folder, copied_at: folder === current.backup.folder ? current.backup.copied_at : '' };
        break;
      }
      case 'profile': {
        if (!value || typeof value !== 'object' || Array.isArray(value)) throw new UserError('profile must be an object');
        const name = String({ ...current.profile, ...value }.name ?? '').trim();
        if (name.length > 60) throw new UserError('name can be up to 60 characters');
        next.profile = { name };
        break;
      }
      case 'calendar': {
        if (!value || typeof value !== 'object' || Array.isArray(value)) throw new UserError('calendar must be an object');
        const c = { ...current.calendar, ...value };
        if (typeof c.show_spending !== 'boolean') throw new UserError('calendar.show_spending must be true or false');
        next.calendar = { show_spending: c.show_spending };
        break;
      }
      case 'map': {
        if (!value || typeof value !== 'object' || Array.isArray(value)) throw new UserError('map must be an object');
        next.map = { folder: checkMapFolder({ ...current.map, ...value }.folder) };
        break;
      }
      default:
        throw new UserError(`unknown setting "${key}"`);
    }
  }
  const upsert = db.prepare(
    'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
  );
  for (const [key, value] of Object.entries(next)) upsert.run(key, JSON.stringify(value));
  if (changedBanner) pruneImages(db);
  return getSettings(db);
}
