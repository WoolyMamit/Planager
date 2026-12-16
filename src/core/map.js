// The map of you: a folder of Markdown notes that Claude keeps about the user
// and reads when it plans. The folder is meant to sit in an Obsidian vault, so
// the user can browse and edit the notes there.
//
// Claude reaches the folder only through these functions (via the MCP tools).
// They stay inside the chosen folder, touch only .md files outside hidden
// folders, refuse links that could lead elsewhere, and record every change
// with the text before and after, so the user can see it and undo it.

import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { transaction } from '../db.js';
import { NotFoundError, UserError } from './errors.js';
import { getSettings } from './settings.js';
import { nowLocal } from './time.js';
import { int } from './validate.js';

export const MAX_NOTE_BYTES = 64 * 1024;
export const MAX_NOTES = 500;
const MAX_PARTS = 3; // folder/folder/note.md
const MAX_SCAN = 5000; // directory entries looked at when listing
const KEEP_CHANGES = 500;
const RESERVED = /^(con|prn|aux|nul|com\d|lpt\d)(\..*)?$/i;
// Characters Windows or Obsidian links cannot take, control characters, and
// direction overrides that would disguise a name.
const BAD_CHARS = /[<>:"|?*#^[\]\\\u0000-\u001f\u007f‎‏‪-‮⁦-⁩]/;

const hash = (text) => createHash('sha256').update(text).digest('hex').slice(0, 12);
const withNewline = (text) => (text.endsWith('\n') ? text : `${text}\n`);
const clip = (s, n) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** The folder the user picked, or null when the map is not set up. */
export function mapFolder(db) {
  return getSettings(db).map.folder || null;
}

function requireRoot(db) {
  const folder = mapFolder(db);
  if (!folder) {
    throw new UserError('The map of the user is not set up. The user picks its folder in Planager under Settings, Map of you.');
  }
  let real;
  try {
    real = fs.realpathSync(folder);
  } catch {
    throw new UserError(`The map folder ${folder} is missing. The user can pick it again in Planager under Settings, Map of you.`);
  }
  if (!fs.statSync(real).isDirectory()) throw new UserError(`The map folder ${folder} is not a folder`);
  return { folder, real };
}

/**
 * A note's path relative to the map folder, with forward slashes and a .md
 * ending. Refuses anything that could leave the folder, hidden files and
 * folders (Obsidian's settings live in .obsidian), and names that break on
 * Windows or in Obsidian links.
 */
export function cleanNotePath(input) {
  let p = String(input ?? '').trim().replace(/\\/g, '/');
  if (!p) throw new UserError('path is required, like "Energy.md" or "Work/Focus.md"');
  if (p.startsWith('/') || /^[a-z]:/i.test(p)) throw new UserError(`path "${clip(p, 80)}" must be relative to the map folder, like "Work/Focus.md"`);
  if (!/\.md$/i.test(p)) p += '.md';
  if (p.length > 240) throw new UserError('path is too long');
  const parts = p.split('/');
  if (parts.length > MAX_PARTS) throw new UserError(`path "${clip(p, 80)}" is too deep: use at most ${MAX_PARTS - 1} folders`);
  for (const part of parts) {
    if (!part || part === '.' || part === '..') throw new UserError(`path "${clip(p, 80)}" has an empty, "." or ".." part`);
    if (part.startsWith('.')) throw new UserError(`path "${clip(p, 80)}" names a hidden file or folder`);
    if (BAD_CHARS.test(part)) throw new UserError(`path "${clip(p, 80)}" has a character notes cannot use (one of < > : " | ? * # ^ [ ] \\)`);
    if (/[. ]$/.test(part.replace(/\.md$/i, '')) || part.trim() !== part) {
      throw new UserError(`path "${clip(p, 80)}" has a part that starts or ends with a space or ends with a dot`);
    }
    if (RESERVED.test(part.replace(/\.md$/i, ''))) throw new UserError(`"${part}" is a reserved name on Windows`);
    if (part.length > 120) throw new UserError('a part of the path is too long');
  }
  return parts.join('/');
}

/** The note's full path. Refuses links anywhere between the folder and the note. */
function resolveNote(root, rel) {
  const parts = rel.split('/');
  const full = path.join(root.real, ...parts);
  const back = path.relative(root.real, full);
  if (!back || back.startsWith('..') || path.isAbsolute(back)) throw new UserError('path leaves the map folder');
  let cur = root.real;
  for (const part of parts) {
    cur = path.join(cur, part);
    let st;
    try {
      st = fs.lstatSync(cur);
    } catch (err) {
      if (err.code === 'ENOENT') break;
      throw err;
    }
    if (st.isSymbolicLink()) throw new UserError(`${rel} goes through a link, which the map does not follow`);
  }
  return full;
}

/** The note's text, or null when it does not exist. */
function readText(full, rel) {
  let st;
  try {
    st = fs.lstatSync(full);
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw err;
  }
  if (!st.isFile()) throw new UserError(`${rel} is not a note`);
  if (st.size > MAX_NOTE_BYTES) throw new UserError(`${rel} is over ${MAX_NOTE_BYTES / 1024} KB, too large to read. Ask the user to split it.`);
  return fs.readFileSync(full, 'utf8');
}

function mustRead(full, rel, verb) {
  const text = readText(full, rel);
  if (text === null) throw new UserError(`${rel} does not exist${verb ? `, so there is nothing to ${verb}` : ''}. list_map_notes shows the notes there are.`);
  return text;
}

function checkContent(text, field) {
  if (typeof text !== 'string') throw new UserError(`${field} must be text`);
  if (text.includes('\u0000')) throw new UserError(`${field} contains a NUL character`);
  if (Buffer.byteLength(text) > MAX_NOTE_BYTES) {
    throw new UserError(`The note would be over ${MAX_NOTE_BYTES / 1024} KB. Split it into smaller notes and link them.`);
  }
  return text;
}

function cleanReason(reason) {
  const r = String(reason ?? '').trim().replace(/\s+/g, ' ');
  if (!r) throw new UserError('reason is required: one short sentence the user will see next to the change');
  return clip(r, 300);
}

/** Write through a temporary file so a crash never leaves half a note. */
function writeAtomic(full, text) {
  fs.mkdirSync(path.dirname(full), { recursive: true });
  const tmp = path.join(path.dirname(full), `.planager-${randomBytes(6).toString('hex')}.tmp`);
  fs.writeFileSync(tmp, text, { flag: 'wx' });
  try {
    fs.renameSync(tmp, full);
  } catch (err) {
    fs.rmSync(tmp, { force: true });
    throw err;
  }
}

function record(db, root, rel, action, before, after, reason, undoOf = null) {
  const r = db
    .prepare('INSERT INTO map_changes (at, folder, path, action, before, after, reason, undo_of) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .run(nowLocal(), root.folder, rel, action, before, after, reason, undoOf);
  const id = Number(r.lastInsertRowid);
  db.prepare('DELETE FROM map_changes WHERE id <= ?').run(id - KEEP_CHANGES);
  return id;
}

// Each change records first and touches the file last, inside one
// transaction: if the write fails, the record is rolled back with it.
function change(db, fn) {
  return transaction(db, () => {
    const root = requireRoot(db);
    return fn(root);
  });
}

// ---------------- reading ----------------

/** A note's one-line summary: its description property, else its first line. */
export function noteDescription(text) {
  const lines = String(text).split(/\r?\n/);
  let start = 0;
  if (lines[0]?.trim() === '---') {
    for (let i = 1; i < Math.min(lines.length, 60); i++) {
      if (lines[i].trim() === '---') {
        start = i + 1;
        break;
      }
      const m = /^description:\s*(.*)$/i.exec(lines[i]);
      if (m) {
        const v = m[1].trim().replace(/^(["'])(.*)\1$/, '$2').trim();
        if (v) return clip(v, 160);
      }
    }
  }
  for (const line of lines.slice(start)) {
    const t = line.replace(/^\s*(#+|[-*+]|\d+\.)\s*/, '').trim();
    if (t) return clip(t, 160);
  }
  return '';
}

function readHead(full) {
  const fd = fs.openSync(full, 'r');
  try {
    const buf = Buffer.alloc(4096);
    const n = fs.readSync(fd, buf, 0, buf.length, 0);
    return buf.subarray(0, n).toString('utf8');
  } finally {
    fs.closeSync(fd);
  }
}

/** Every note: path, description, last change and size. Hidden folders and links are skipped. */
export function listNotes(db) {
  const root = requireRoot(db);
  const notes = [];
  let seen = 0;
  let truncated = false;
  const walk = (dir, relDir, depth) => {
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const e of entries) {
      if (++seen > MAX_SCAN || notes.length >= MAX_NOTES) {
        truncated = true;
        return;
      }
      if (e.name.startsWith('.') || e.isSymbolicLink()) continue;
      const rel = relDir ? `${relDir}/${e.name}` : e.name;
      const full = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (depth + 1 < MAX_PARTS) walk(full, rel, depth + 1);
      } else if (e.isFile() && /\.md$/i.test(e.name)) {
        try {
          const st = fs.statSync(full);
          notes.push({ path: rel, description: noteDescription(readHead(full)), updated: nowLocal(st.mtime), bytes: st.size });
        } catch {
          /* vanished while listing */
        }
      }
    }
  };
  walk(root.real, '', 0);
  return { folder: root.folder, notes, truncated };
}

/** Up to 20 notes in full. version is what rewrite_map_note needs. */
export function readNotes(db, paths) {
  const root = requireRoot(db);
  const list = Array.isArray(paths) ? paths : [paths];
  if (!list.length) throw new UserError('paths is required');
  if (list.length > 20) throw new UserError('read at most 20 notes at a time');
  return list.map((p) => {
    try {
      const rel = cleanNotePath(p);
      const text = readText(resolveNote(root, rel), rel);
      if (text === null) return { path: rel, error: 'not found' };
      return { path: rel, version: hash(text), content: text };
    } catch (err) {
      if (err instanceof UserError) return { path: String(p), error: err.message };
      throw err;
    }
  });
}

/** Notes holding every word of the query (in the text or the path), with up to 3 matching lines each. */
export function searchNotes(db, query) {
  const words = String(query ?? '').toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length || words.join(' ').length < 2) throw new UserError('query needs at least 2 characters');
  const root = requireRoot(db);
  const out = [];
  for (const n of listNotes(db).notes) {
    let text;
    try {
      text = readText(resolveNote(root, n.path), n.path) ?? '';
    } catch {
      continue;
    }
    const hay = `${n.path}\n${text}`.toLowerCase();
    if (!words.every((w) => hay.includes(w))) continue;
    const lines = text.split(/\r?\n/).filter((l) => words.some((w) => l.toLowerCase().includes(w)));
    out.push({ path: n.path, description: n.description, lines: lines.slice(0, 3).map((l) => clip(l.trim(), 200)) });
    if (out.length >= 30) break;
  }
  return out;
}

// ---------------- changing ----------------

export function createNote(db, { path: p, content, reason }) {
  const rel = cleanNotePath(p);
  const why = cleanReason(reason);
  const text = checkContent(withNewline(String(content ?? '')), 'content');
  if (!text.trim()) throw new UserError('content is empty');
  return change(db, (root) => {
    const full = resolveNote(root, rel);
    if (readText(full, rel) !== null) throw new UserError(`${rel} already exists. Read it, then use append_to_map_note or replace_in_map_note.`);
    const { notes, truncated } = listNotes(db);
    if (truncated || notes.length >= MAX_NOTES) throw new UserError(`The map has ${MAX_NOTES} notes already. Merge or remove some first.`);
    // Obsidian links ignore case, and Mac and Windows treat the names as one file.
    const twin = notes.find((n) => n.path.toLowerCase() === rel.toLowerCase());
    if (twin) throw new UserError(`${twin.path} already exists. Read it, then use append_to_map_note or replace_in_map_note.`);
    const id = record(db, root, rel, 'create', null, text, why);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, text, { flag: 'wx' });
    return { path: rel, version: hash(text), change_id: id };
  });
}

export function appendToNote(db, { path: p, text, reason }) {
  const rel = cleanNotePath(p);
  const why = cleanReason(reason);
  const add = String(text ?? '');
  if (!add.trim()) throw new UserError('text is empty');
  return change(db, (root) => {
    const full = resolveNote(root, rel);
    const before = mustRead(full, rel, 'append to');
    const after = checkContent(before + (before === '' || before.endsWith('\n') ? '' : '\n') + withNewline(add), 'text');
    const id = record(db, root, rel, 'append', before, after, why);
    writeAtomic(full, after);
    return { path: rel, version: hash(after), change_id: id };
  });
}

const occurrences = (text, part) => {
  let n = 0;
  for (let i = text.indexOf(part); i !== -1; i = text.indexOf(part, i + part.length)) n++;
  return n;
};

/** Replaces text that occurs exactly once. An empty new_text removes it. */
export function replaceInNote(db, { path: p, old_text: oldText, new_text: newText, reason }) {
  const rel = cleanNotePath(p);
  const why = cleanReason(reason);
  let find = String(oldText ?? '');
  let put = String(newText ?? '');
  if (!find) throw new UserError('old_text is required: copy it exactly from the note');
  return change(db, (root) => {
    const full = resolveNote(root, rel);
    const before = mustRead(full, rel, 'change');
    // A note saved on Windows may use CRLF while Claude sends LF.
    if (!before.includes(find) && before.includes('\r\n')) {
      find = find.replace(/\r?\n/g, '\r\n');
      put = put.replace(/\r?\n/g, '\r\n');
    }
    const count = occurrences(before, find);
    if (count === 0) throw new UserError(`old_text is not in ${rel}. Read the note again: the user may have edited it in Obsidian.`);
    if (count > 1) throw new UserError(`old_text appears ${count} times in ${rel}. Include more of the text around it so it matches once.`);
    const after = checkContent(before.replace(find, () => put), 'new_text');
    const id = record(db, root, rel, 'replace', before, after, why);
    writeAtomic(full, after);
    return { path: rel, version: hash(after), change_id: id };
  });
}

/** Replaces the whole note. version must match the note as last read, so an edit made since is never lost. */
export function rewriteNote(db, { path: p, content, version, reason }) {
  const rel = cleanNotePath(p);
  const why = cleanReason(reason);
  const text = checkContent(withNewline(String(content ?? '')), 'content');
  if (!text.trim()) throw new UserError('content is empty. To remove the note, use delete_map_note.');
  if (!version) throw new UserError('version is required: read the note with read_map_notes first and pass its version');
  return change(db, (root) => {
    const full = resolveNote(root, rel);
    const before = mustRead(full, rel, 'rewrite');
    if (hash(before) !== String(version)) {
      throw new UserError(`${rel} changed since you read it (the user may have edited it in Obsidian). Read it again and redo the change.`);
    }
    const id = record(db, root, rel, 'rewrite', before, text, why);
    writeAtomic(full, text);
    return { path: rel, version: hash(text), change_id: id };
  });
}

export function deleteNote(db, { path: p, reason }) {
  const rel = cleanNotePath(p);
  const why = cleanReason(reason);
  return change(db, (root) => {
    const full = resolveNote(root, rel);
    const before = mustRead(full, rel, 'delete');
    const id = record(db, root, rel, 'delete', before, null, why);
    fs.unlinkSync(full);
    return { path: rel, deleted: true, change_id: id };
  });
}

// ---------------- history ----------------

const VERB = { create: 'Created', append: 'Added to', replace: 'Edited', rewrite: 'Rewrote', delete: 'Deleted', undo: 'Undid a change to' };

/**
 * Recent changes, newest first. A change can be undone while the note still
 * reads exactly as that change left it, so for each note only the latest
 * change is undoable, and undoing it makes the one before undoable.
 */
export function listChanges(db, { limit = 20 } = {}) {
  const n = int(limit, 'limit', { min: 1, max: 200 });
  const folder = mapFolder(db);
  if (!folder) return [];
  // Changes made in an earlier map folder are not shown: they cannot be undone here.
  const rows = db.prepare('SELECT * FROM map_changes WHERE folder = ? ORDER BY id DESC LIMIT ?').all(folder, n);
  let root = null;
  try {
    root = requireRoot(db);
  } catch {
    /* not set up or missing: nothing is undoable */
  }
  const current = new Map();
  const now = (rel) => {
    if (!current.has(rel)) {
      let text;
      try {
        text = readText(resolveNote(root, rel), rel);
      } catch {
        text = undefined;
      }
      current.set(rel, text);
    }
    return current.get(rel);
  };
  return rows.map((r) => ({
    id: r.id,
    at: r.at,
    path: r.path,
    action: r.action,
    label: `${VERB[r.action]} ${r.path}`,
    reason: r.reason,
    undone: !!r.undone,
    undoable: !!root && r.action !== 'undo' && !r.undone && r.folder === root.folder && now(r.path) === r.after,
    full_path: root && r.folder === root.folder ? path.join(root.folder, ...r.path.split('/')) : null,
  }));
}

/** One change with the text before and after. */
export function getChange(db, id) {
  const r = db.prepare('SELECT * FROM map_changes WHERE id = ?').get(int(id, 'change id'));
  if (!r) throw new NotFoundError('Change', id);
  return { ...r, undone: !!r.undone, label: `${VERB[r.action]} ${r.path}` };
}

/** Puts a note back the way it was before a change. Only the user does this, from the app. */
export function undoChange(db, id) {
  return change(db, (root) => {
    const r = getChange(db, id);
    if (r.action === 'undo') throw new UserError('An undo cannot itself be undone here. Edit the note in Obsidian instead.');
    if (r.undone) throw new UserError('This change was already undone');
    if (r.folder !== root.folder) throw new UserError('This change was made in a different map folder');
    const full = resolveNote(root, r.path);
    const now = readText(full, r.path);
    if (now !== r.after) {
      throw new UserError(`${r.path} has changed since. Undo the later changes to it first, or fix the note in Obsidian.`);
    }
    record(db, root, r.path, 'undo', now, r.before, clip(`Undid: ${r.reason}`, 300), r.id);
    db.prepare('UPDATE map_changes SET undone = 1 WHERE id = ?').run(r.id);
    if (r.before === null) fs.unlinkSync(full);
    else writeAtomic(full, r.before);
    return { path: r.path, restored: r.before !== null, deleted: r.before === null };
  });
}

/**
 * What Claude sees at the start of a planning conversation: the notes with
 * their descriptions, and what the user undid lately (so Claude does not put
 * it straight back).
 */
export function mapContext(db) {
  if (!mapFolder(db)) return { set_up: false };
  try {
    const { notes, truncated } = listNotes(db);
    const undone = db
      .prepare(`SELECT o.path, o.action, o.reason FROM map_changes u JOIN map_changes o ON o.id = u.undo_of
        WHERE u.action = 'undo' AND u.folder = ? ORDER BY u.id DESC LIMIT 5`)
      .all(mapFolder(db));
    return {
      set_up: true,
      notes: notes.map((n) => ({ path: n.path, description: n.description })),
      truncated: truncated || undefined,
      undone_by_user: undone.length ? undone.map((u) => ({ change: `${VERB[u.action]} ${u.path}`, your_reason_was: u.reason })) : undefined,
    };
  } catch (err) {
    if (err instanceof UserError) return { set_up: true, error: err.message };
    throw err;
  }
}

/** What the app shows: the folder, its notes and Claude's recent changes. */
export function mapStatus(db) {
  const folder = mapFolder(db);
  const changes = listChanges(db, { limit: 15 });
  if (!folder) return { folder: '', notes: [], changes };
  try {
    const { notes, truncated } = listNotes(db);
    return { folder, notes: notes.map((n) => ({ ...n, full_path: path.join(folder, ...n.path.split('/')) })), truncated, changes };
  } catch (err) {
    if (err instanceof UserError) return { folder, error: err.message, notes: [], changes };
    throw err;
  }
}
