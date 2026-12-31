// Reads iCalendar files (RFC 5545), the format calendars are published in. Only
// what a feed of due dates needs: the events and their plain properties.

import { formatDateTime } from './time.js';

/** Splits "NAME;PARAM=x:value" at the first colon that is not inside quotes. */
function property(line) {
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    if (line[i] === '"') quoted = !quoted;
    else if (line[i] === ':' && !quoted) {
      const [name, ...params] = line.slice(0, i).split(';');
      const of = {};
      for (const p of params) {
        const at = p.indexOf('=');
        if (at > 0) of[p.slice(0, at).toUpperCase()] = p.slice(at + 1).replace(/^"|"$/g, '');
      }
      return { name: name.toUpperCase(), params: of, value: line.slice(i + 1) };
    }
  }
  return null;
}

const UNESCAPED = { n: '\n', N: '\n' };
/** Text as it was before it was written into the file. */
export const plainText = (value) => String(value ?? '').replace(/\\([\s\S])/g, (_, c) => UNESCAPED[c] ?? c);

/** The events of a calendar, each as { NAME: { params, value } }. Null when the text is not a calendar. */
export function readCalendar(text) {
  if (!/^\uFEFF?\s*BEGIN:VCALENDAR/i.test(text)) return null;
  // A long line goes on in the next one, which then starts with a space or a tab.
  const lines = text.replace(/\r\n?/g, '\n').replace(/\n[ \t]/g, '').split('\n');
  const events = [];
  let event = null;
  let inside = 0; // an alarm or the like within the event
  for (const line of lines) {
    const p = property(line);
    if (!p) continue;
    if (p.name === 'BEGIN') {
      if (event) inside += 1;
      else if (p.value.toUpperCase() === 'VEVENT') event = {};
    } else if (p.name === 'END') {
      if (inside) inside -= 1;
      else if (event) {
        events.push(event);
        event = null;
      }
    } else if (event && !inside) event[p.name] ??= p;
  }
  return events;
}

/** Milliseconds a zone is ahead of UTC at a moment. */
function offsetOf(zone, ms) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: zone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric',
  }).formatToParts(new Date(ms));
  const n = Object.fromEntries(parts.map((x) => [x.type, Number(x.value)]));
  return Date.UTC(n.year, n.month - 1, n.day, n.hour, n.minute, n.second) - ms;
}

/**
 * A DTSTART as { date, time } on this computer's clock. `time` is null for a
 * whole day. Returns null when it cannot be read.
 */
export function momentOf(p) {
  const m = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})\d{0,2}(Z?))?$/.exec(p?.value.trim() ?? '');
  if (!m) return null;
  const [y, mo, d, hh, mm] = m.slice(1, 6).map((x) => (x === undefined ? undefined : Number(x)));
  if (mo < 1 || mo > 12 || d < 1 || d > 31 || hh > 23 || mm > 59) return null;
  if (hh === undefined) return { date: `${m[1]}-${m[2]}-${m[3]}`, time: null };
  const zone = p.params.TZID;
  let at = Date.UTC(y, mo - 1, d, hh, mm);
  if (!m[6] && !/^(etc\/)?utc$/i.test(zone ?? '')) {
    let there;
    try {
      there = zone ? offsetOf(zone, at) : null;
    } catch {
      there = null; // a zone this computer does not know: take the time as it is written
    }
    if (there === null) return { date: `${m[1]}-${m[2]}-${m[3]}`, time: `${m[4]}:${m[5]}` };
    at -= there;
    at += there - offsetOf(zone, at); // the guess can sit on the other side of a clock change
  }
  const local = formatDateTime(new Date(at));
  return { date: local.slice(0, 10), time: local.slice(11) };
}
