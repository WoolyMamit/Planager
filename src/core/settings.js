import { UserError } from './errors.js';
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
};

const clone = (v) => JSON.parse(JSON.stringify(v));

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

/** Partially updates settings. Unknown keys are rejected. */
export function updateSettings(db, patch) {
  if (!patch || typeof patch !== 'object') throw new UserError('settings update must be an object');
  const current = getSettings(db);
  const next = {};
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
      default:
        throw new UserError(`unknown setting "${key}"`);
    }
  }
  const upsert = db.prepare(
    'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
  );
  for (const [key, value] of Object.entries(next)) upsert.run(key, JSON.stringify(value));
  return getSettings(db);
}
