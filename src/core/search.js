// One search across the whole planner: tasks (with their plans and file
// names), projects (with their check-ins), the calendar, money and the map of
// you. Case and accents are ignored ("senor" finds "Señor"), and every
// word typed must appear somewhere in the item. Items whose title holds the
// words rank first, then open and upcoming things, then the ones nearest to
// today. Results come back in fixed groups, with the ranges to highlight.

import path from 'node:path';
import { UserError } from './errors.js';
import { listNotes, readNotes } from './map.js';
import { describeRule } from './recurring.js';
import { todayLocal } from './time.js';

export const SEARCH_GROUPS = ['tasks', 'projects', 'calendar', 'money', 'map'];
export const MIN_QUERY = 2;
export const MAX_QUERY = 200;
const SNIPPET = 110;
const MAX_MARKS = 12;

/**
 * Lowercase, accents removed. map[i] is the index in the original text of
 * the character that folded character i came from.
 */
function fold(text) {
  const s = String(text ?? '');
  let out = '';
  const map = [];
  let i = 0;
  for (const ch of s) {
    const f = ch < '\x80' ? ch.toLowerCase() : ch.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replaceAll('ς', 'σ');
    for (let k = 0; k < f.length; k++) map.push(i);
    out += f;
    i += ch.length;
  }
  map.push(s.length);
  return { text: out, map };
}

/**
 * The same folding without the map, for finding matches. Every search reads
 * every item, so the common case (plain ASCII) only lowercases.
 */
function foldText(text) {
  const s = String(text ?? '');
  if (/^[\x00-\x7f]*$/.test(s)) return s.toLowerCase();
  return s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replaceAll('ς', 'σ');
}

/** The words of a query. "$1,200.50" is searched as "1200.50", to match amounts. */
export function queryTerms(query) {
  return foldText(query)
    .split(/\s+/)
    .map((t) => (/^[$€£¥]?[\d,]+(\.\d+)?$/.test(t) ? t.replace(/[$€£¥,]/g, '') : t))
    .filter(Boolean);
}

/** Where each word appears in `text`, as [start, end] pairs in the original string. */
export function markRanges(text, terms) {
  const { text: f, map } = fold(text);
  const ranges = [];
  for (const term of terms) {
    let at = f.indexOf(term);
    while (at !== -1 && ranges.length < MAX_MARKS) {
      ranges.push([map[at], map[at + term.length]]);
      at = f.indexOf(term, at + term.length);
    }
  }
  ranges.sort((a, b) => a[0] - b[0] || b[1] - a[1]);
  // Merge overlaps, so "spa" and "spanish" highlight once.
  const merged = [];
  for (const r of ranges) {
    const last = merged[merged.length - 1];
    if (last && r[0] <= last[1]) last[1] = Math.max(last[1], r[1]);
    else merged.push([...r]);
  }
  return merged;
}

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Patterns for "this word starts a word", kept for the words of recent searches.
const wordStarts = new Map();
function wordStart(w) {
  let re = wordStarts.get(w);
  if (!re) {
    if (wordStarts.size > 50) wordStarts.clear();
    re = new RegExp(`(^|[^\\p{L}\\p{N}])${escapeRe(w)}`, 'u');
    wordStarts.set(w, re);
  }
  return re;
}

/** How well a folded title matches. Higher is better. */
function titleScore(t, terms) {
  const q = terms.join(' ');
  if (t === q) return 100;
  if (t.startsWith(q)) return 85;
  if (terms.every((w) => t.includes(w))) return terms.every((w) => wordStart(w).test(t)) ? 70 : 55;
  return terms.some((w) => t.includes(w)) ? 30 : 15;
}

/** A short piece of `text` around the first word found in it, on one line. */
function snippetOf(text, terms) {
  const flat = String(text).replace(/\s+/g, ' ').trim();
  const f = fold(flat);
  let at = -1;
  for (const w of terms) {
    const i = f.text.indexOf(w);
    if (i !== -1 && (at === -1 || i < at)) at = i;
  }
  if (at === -1) return flat.length > SNIPPET ? `${flat.slice(0, SNIPPET - 1).trimEnd()}…` : flat;
  const pos = f.map[at];
  let start = Math.max(0, pos - 36);
  if (start > 0) {
    const space = flat.indexOf(' ', start);
    if (space !== -1 && space < pos) start = space + 1;
  }
  let end = Math.min(flat.length, start + SNIPPET);
  if (end < flat.length) {
    const space = flat.lastIndexOf(' ', end);
    if (space > pos) end = space;
  }
  return `${start > 0 ? '…' : ''}${flat.slice(start, end)}${end < flat.length ? '…' : ''}`;
}

/**
 * Checks one candidate. fields: [{ text, label, date }] after the title, in
 * the order to look for a snippet. Returns null when a word is missing.
 * Snippets and highlights cost more than matching and only a few results are
 * shown, so `present` adds them once the best ones are picked.
 */
function match(title, fields, terms) {
  const t = foldText(title);
  const missing = terms.filter((w) => !t.includes(w));
  if (!missing.length) return { title, score: titleScore(t, terms), from: null };
  // Usually one field settles it. Look at all of them only while words are missing.
  let left = missing;
  let best = null;
  let bestCount = 0;
  for (const field of fields) {
    if (!field.text) continue;
    const ft = foldText(field.text);
    const here = missing.filter((w) => ft.includes(w));
    if (!here.length) continue;
    if (here.length > bestCount) {
      best = field;
      bestCount = here.length;
    }
    left = left.filter((w) => !here.includes(w));
    if (bestCount === missing.length) break;
  }
  if (left.length) return null;
  return { title, score: titleScore(t, terms), from: best };
}

/** Adds what a shown result needs: where the words are, and a line around them. */
function present({ score: _score, live: _live, from, ...item }, terms) {
  const out = { ...item, title_marks: markRanges(item.title, terms) };
  if (from) {
    out.snippet = snippetOf(from.text, terms);
    out.snippet_marks = markRanges(out.snippet, terms);
    out.snippet_label = from.label;
    if (from.date) out.snippet_date = from.date;
  }
  return out;
}

const amountText = (cents) => (cents / 100).toFixed(2);

function searchTasks(db, terms) {
  const files = new Map();
  for (const f of db.prepare('SELECT task_id, name FROM task_files ORDER BY id').all()) {
    if (!files.has(f.task_id)) files.set(f.task_id, []);
    files.get(f.task_id).push(f.name);
  }
  const rows = db
    .prepare(
      `SELECT t.id, t.title, t.description, t.plan, t.status, t.due_date, t.priority, t.project_id, p.title AS project_title
       FROM tasks t LEFT JOIN projects p ON p.id = t.project_id`,
    )
    .all();
  const out = [];
  for (const t of rows) {
    const m = match(
      t.title,
      [
        { text: t.description, label: 'Description' },
        { text: t.plan, label: 'Plan' },
        ...(files.get(t.id) ?? []).map((name) => ({ text: name, label: 'File' })),
        { text: t.project_title ?? '', label: 'Project' },
      ],
      terms,
    );
    if (!m) continue;
    out.push({
      kind: 'task', id: t.id, ...m, status: t.status, due_date: t.due_date, priority: t.priority,
      project_id: t.project_id, project_title: t.project_title,
      live: t.status === 'open', date: t.due_date,
    });
  }
  return out;
}

function searchProjects(db, terms) {
  const checkins = new Map();
  for (const c of db.prepare('SELECT project_id, date, note FROM project_checkins ORDER BY date DESC, id DESC').all()) {
    if (!checkins.has(c.project_id)) checkins.set(c.project_id, []);
    checkins.get(c.project_id).push(c);
  }
  const out = [];
  for (const p of db.prepare('SELECT id, title, description, status, target_date, image FROM projects').all()) {
    const m = match(
      p.title,
      [{ text: p.description, label: 'Description' }, ...(checkins.get(p.id) ?? []).map((c) => ({ text: c.note, label: 'Check-in', date: c.date }))],
      terms,
    );
    if (!m) continue;
    out.push({ kind: 'project', id: p.id, ...m, status: p.status, target_date: p.target_date, image: p.image, live: p.status === 'active', date: p.target_date });
  }
  return out;
}

function searchCalendar(db, terms, today) {
  const out = [];
  for (const b of db.prepare("SELECT id, title, notes, start_at, end_at FROM blocks WHERE kind = 'event'").all()) {
    const m = match(b.title, [{ text: b.notes, label: 'Notes' }], terms);
    if (m) out.push({ kind: 'event', id: b.id, ...m, start: b.start_at, end: b.end_at, live: b.end_at.slice(0, 10) >= today, date: b.start_at.slice(0, 10) });
  }
  for (const r of db.prepare('SELECT * FROM recurring_events').all()) {
    const m = match(r.title, [{ text: r.notes, label: 'Notes' }], terms);
    if (!m) continue;
    out.push({ kind: 'repeat', id: r.id, ...m, summary: describeRule(r), end_date: r.end_date, live: !r.end_date || r.end_date >= today, date: null });
  }
  // Work sessions are found by their own notes. Their task's title is the
  // task's result, so it is not searched again here.
  const sessions = db
    .prepare(
      `SELECT b.id, b.task_id, b.notes, b.start_at, b.end_at, b.status, t.title AS task_title
       FROM blocks b JOIN tasks t ON t.id = b.task_id WHERE b.kind = 'task' AND b.notes != ''`,
    )
    .all();
  for (const s of sessions) {
    const notes = foldText(s.notes);
    if (!terms.every((w) => notes.includes(w))) continue;
    out.push({
      kind: 'session', id: s.id, title: s.task_title, score: titleScore(foldText(s.task_title), terms) - 20, from: { text: s.notes, label: 'Session notes' }, task_id: s.task_id, start: s.start_at, end: s.end_at, status: s.status,
      live: s.status === 'planned' && s.end_at.slice(0, 10) >= today, date: s.start_at.slice(0, 10),
    });
  }
  return out;
}

function searchMoney(db, terms) {
  const out = [];
  for (const b of db.prepare('SELECT id, name, amount_cents, due_day, active FROM bills').all()) {
    const m = match(b.name, [{ text: amountText(b.amount_cents), label: 'Amount' }], terms);
    if (m) out.push({ kind: 'bill', id: b.id, ...m, amount_cents: b.amount_cents, due_day: b.due_day, active: !!b.active, live: !!b.active, date: null });
  }
  const txs = db
    .prepare(
      `SELECT x.id, x.date, x.kind AS direction, x.amount_cents, x.description, c.name AS category
       FROM transactions x LEFT JOIN budget_categories c ON c.id = x.category_id`,
    )
    .all();
  for (const x of txs) {
    const title = x.description || (x.direction === 'income' ? 'Income' : 'Spending');
    const m = match(title, [{ text: amountText(x.amount_cents), label: 'Amount' }, { text: x.category ?? '', label: 'Category' }], terms);
    if (!m) continue;
    // A word found only in the category ("groceries") is a weaker match than one in the description.
    if (m.from?.label === 'Category') m.score -= 10;
    out.push({
      kind: 'transaction', id: x.id, ...m, description: x.description, direction: x.direction, amount_cents: x.amount_cents, category: x.category,
      month: x.date.slice(0, 7), live: false, date: x.date,
    });
  }
  return out;
}

function searchMap(db, terms) {
  let listing;
  try {
    listing = listNotes(db);
  } catch (err) {
    if (err instanceof UserError) return []; // no map folder set up
    throw err;
  }
  const out = [];
  const paths = listing.notes.map((n) => n.path);
  for (let i = 0; i < paths.length; i += 20) {
    for (const note of readNotes(db, paths.slice(i, i + 20))) {
      if (note.error) continue;
      const name = note.path.replace(/\.md$/i, '');
      // Properties at the top of a note (between --- lines) are not prose.
      // Markdown marks (headings, bullets, [[links]]) are left out of the text shown.
      const body = note.content
        .replace(/^---\r?\n[\s\S]*?\r?\n---(\r?\n|$)/, '')
        .replace(/^#{1,6}\s+/gm, '')
        .replace(/^\s*[-*+]\s+/gm, '')
        .replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, '$2')
        .replace(/\[\[([^\]]+)\]\]/g, '$1')
        // One line per thought in a note: end each with a stop, so a snippet reads as sentences.
        .replace(/([^\s.!?:,])[ \t]*\r?\n\s*(?=\S)/g, '$1. ');
      const m = match(name, [{ text: body, label: 'Note' }], terms);
      if (!m) continue;
      out.push({ kind: 'note', id: note.path, ...m, path: note.path, full_path: path.join(listing.folder, ...note.path.split('/')), live: false, date: null });
    }
  }
  return out;
}

const dayNumber = (date) => Date.UTC(+date.slice(0, 4), +date.slice(5, 7) - 1, +date.slice(8, 10)) / 86400000;
const byTitle = new Intl.Collator();

/** Best first: score, then open or upcoming things, then nearest to today. */
function rank(items, today) {
  const now = dayNumber(today);
  // Worked out once per item: a broad search sorts thousands.
  const far = new Map(items.map((it) => [it, it.date ? Math.abs(dayNumber(it.date) - now) : 100000]));
  return items.sort((a, b) => b.score - a.score || Number(b.live) - Number(a.live) || far.get(a) - far.get(b) || byTitle.compare(a.title, b.title));
}

/**
 * Searches everything. limit: results kept per group (the total is always
 * counted). Returns { query, terms, total, groups: [{ group, total, items }] }
 * with only the groups that found something, in SEARCH_GROUPS order.
 */
export function search(db, query, { limit = 5, clock } = {}) {
  const q = String(query ?? '').trim();
  if (q.length > MAX_QUERY) throw new UserError(`search for at most ${MAX_QUERY} characters`);
  const n = Number(limit ?? 5);
  if (!Number.isInteger(n) || n < 1 || n > 100) throw new UserError('limit must be a whole number from 1 to 100');
  const terms = queryTerms(q);
  if (terms.join(' ').length < MIN_QUERY) return { query: q, terms, total: 0, too_short: true, groups: [] };
  const today = todayLocal(clock);
  const found = {
    tasks: searchTasks(db, terms),
    projects: searchProjects(db, terms),
    calendar: searchCalendar(db, terms, today),
    money: searchMoney(db, terms),
    map: searchMap(db, terms),
  };
  const groups = SEARCH_GROUPS.filter((g) => found[g].length).map((g) => ({
    group: g,
    total: found[g].length,
    items: rank(found[g], today)
      .slice(0, n)
      .map((item) => present(item, terms)),
  }));
  return { query: q, terms, total: groups.reduce((sum, g) => sum + g.total, 0), groups };
}
