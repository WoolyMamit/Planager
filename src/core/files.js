// Files attached to tasks. Stored as copies under <data folder>/files/<task id>/
// so they survive the originals being moved or deleted.

import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { NotFoundError, UserError } from './errors.js';
import { nowLocal } from './time.js';
import { int } from './validate.js';

export const MAX_FILE_BYTES = 25 * 1024 * 1024;
export const MAX_FILES_PER_TASK = 20;

const MIME = {
  '.txt': 'text/plain', '.md': 'text/markdown', '.csv': 'text/csv', '.json': 'application/json', '.html': 'text/html',
  '.xml': 'application/xml', '.yaml': 'text/yaml', '.yml': 'text/yaml', '.log': 'text/plain', '.rtf': 'application/rtf',
  '.pdf': 'application/pdf', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
};
const TEXT_EXT = new Set(['.txt', '.md', '.csv', '.json', '.html', '.xml', '.yaml', '.yml', '.log', '.js', '.ts', '.py', '.java', '.c', '.cpp', '.h', '.cs', '.go', '.rs', '.rb', '.php', '.sql', '.sh', '.css', '.tex', '.ini', '.toml']);
const IMAGE_EXT = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp']);

/** How Claude can use a file: 'text', 'image', 'pdf', or 'unsupported' (name only). */
export function readableAs(name) {
  const ext = path.extname(name).toLowerCase();
  if (TEXT_EXT.has(ext)) return 'text';
  if (IMAGE_EXT.has(ext)) return 'image';
  if (ext === '.pdf') return 'pdf';
  return 'unsupported';
}

function root(db) {
  if (!db.filesDir) throw new UserError('attachments need a database file (not an in-memory database)');
  return db.filesDir;
}

const taskDir = (db, taskId) => path.join(root(db), String(taskId));

function shape(db, r) {
  return { ...r, readable_as: readableAs(r.name), path: path.join(taskDir(db, r.task_id), r.stored_name) };
}

export function listTaskFiles(db, taskId) {
  const rows = db.prepare('SELECT * FROM task_files WHERE task_id = ? ORDER BY id').all(int(taskId, 'task id'));
  return db.filesDir ? rows.map((r) => shape(db, r)) : rows.map((r) => ({ ...r, readable_as: readableAs(r.name), path: null }));
}

export function getTaskFile(db, id) {
  const r = db.prepare('SELECT * FROM task_files WHERE id = ?').get(int(id, 'file id'));
  if (!r) throw new NotFoundError('File', id);
  return shape(db, r);
}

/**
 * Keeps the original name readable but safe on every OS. Direction-override
 * characters go too: "\u202Egnp.exe" would otherwise display as "exe.png".
 */
function safeName(name) {
  const base = path.basename(String(name ?? '')).normalize('NFC');
  const cleaned = base
    .replace(/[<>:"/\\|?*\u0000-\u001f\u007f]/g, '_')
    .replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '')
    .replace(/^\.+/, '')
    .trim();
  return Array.from(cleaned).slice(-150).join('') || 'file';
}

/**
 * Disks limit a name to 255 bytes, not characters: 150 Japanese characters are
 * 450 bytes. Shortens the part before the extension until the name fits.
 */
function fitBytes(name, max) {
  if (Buffer.byteLength(name) <= max) return name;
  const ext = path.extname(name);
  const keepExt = Buffer.byteLength(ext) <= 20 ? ext : '';
  const chars = Array.from(keepExt ? name.slice(0, -ext.length) : name);
  while (chars.length && Buffer.byteLength(chars.join('') + keepExt) > max) chars.pop();
  return (chars.join('') || 'file') + keepExt;
}

export function addTaskFile(db, taskId, { name, data, mime }, { clock } = {}) {
  const id = int(taskId, 'task id');
  if (!db.prepare('SELECT 1 FROM tasks WHERE id = ?').get(id)) throw new NotFoundError('Task', id);
  if (!Buffer.isBuffer(data) || data.length === 0) throw new UserError('the file is empty');
  if (data.length > MAX_FILE_BYTES) throw new UserError(`files are limited to ${MAX_FILE_BYTES / 1024 / 1024} MB`);
  const { n } = db.prepare('SELECT COUNT(*) AS n FROM task_files WHERE task_id = ?').get(id);
  if (n >= MAX_FILES_PER_TASK) throw new UserError(`a task can have at most ${MAX_FILES_PER_TASK} files`);
  const display = safeName(name);
  const dir = taskDir(db, id);
  fs.mkdirSync(dir, { recursive: true });
  // The random prefix keeps two files with the same name apart, even when uploaded in the same millisecond.
  const stored = `${Date.now().toString(36)}${randomBytes(4).toString('hex')}-${fitBytes(display, 180)}`;
  fs.writeFileSync(path.join(dir, stored), data, { flag: 'wx' });
  const type = mime && /^[\w.+-]+\/[\w.+-]+$/.test(mime) ? mime : MIME[path.extname(display).toLowerCase()] ?? 'application/octet-stream';
  const { lastInsertRowid } = db
    .prepare('INSERT INTO task_files (task_id, name, stored_name, mime, size, created_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run(id, display, stored, type, data.length, nowLocal(clock));
  return getTaskFile(db, Number(lastInsertRowid));
}

export function deleteTaskFile(db, id) {
  const f = getTaskFile(db, id);
  db.prepare('DELETE FROM task_files WHERE id = ?').run(f.id);
  fs.rmSync(f.path, { force: true });
  return { deleted: true };
}

/** Removes a deleted task's folder. Safe to call when it has none. */
export function removeTaskFolder(db, taskId) {
  if (!db.filesDir) return;
  fs.rmSync(taskDir(db, int(taskId, 'task id')), { recursive: true, force: true });
}

const MAX_TEXT = 200_000;

/** File contents for Claude: text, or an image as base64. PDFs and other types report how to use them. */
export function readTaskFile(db, id) {
  const f = getTaskFile(db, id);
  if (!fs.existsSync(f.path)) throw new UserError(`${f.name} is missing from disk (${f.path})`);
  const kind = f.readable_as;
  if (kind === 'text') {
    let text = fs.readFileSync(f.path, 'utf8');
    const truncated = text.length > MAX_TEXT;
    if (truncated) text = text.slice(0, MAX_TEXT);
    return { file: f, kind, text, truncated };
  }
  if (kind === 'image') return { file: f, kind, base64: fs.readFileSync(f.path).toString('base64') };
  return { file: f, kind };
}
