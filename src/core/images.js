// Pictures for the Overview banner and project cards. Each one is either
// built-in art, drawn in the app ('art:<preset>'), or an image you chose
// ('file:<name>'). Your images are kept in an "images" folder next to the
// planner, named by a hash of their contents, so the same picture is stored
// once. Only PNG, JPEG, WebP and GIF are accepted, checked by their first
// bytes and not by the name: SVG and anything else that can carry script
// never gets in.

import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { NotFoundError, UserError } from './errors.js';

/** The built-in art. public/js/art.js draws the pictures, public/js/sea.js the banner's four times of day. */
export const ART_PRESETS = ['lighthouse', 'ship', 'compass', 'chart', 'whale', 'anchor', 'wave', 'harbor', 'stars', 'sextant', 'dawn', 'day', 'dusk', 'night'];
/** Names from before the nautical redesign. Still valid: art.js draws each one's successor. */
const OLD_PRESETS = ['planet', 'nebula', 'moon', 'constellation', 'comet', 'aurora', 'trails', 'galaxy'];
export const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
export const IMAGE_TYPES = { png: 'image/png', jpg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif' };
const NAME = /^[0-9a-f]{20}\.(png|jpg|webp|gif)$/;

/** Folder for chosen images, next to the planner like the attachments folder. */
export function imagesDir(dbFile) {
  if (!dbFile || dbFile === ':memory:') return null;
  const file = path.resolve(dbFile);
  const base = path.basename(file).replace(/\.db$/i, '');
  return path.join(path.dirname(file), base === 'compass' || base === 'planager' ? 'images' : `${base}-images`);
}

/** What kind of image the bytes are, or null. */
export function sniffImage(buf) {
  if (!buf || buf.length < 12) return null;
  if (buf[0] === 0x89 && buf.toString('latin1', 1, 4) === 'PNG') return 'png';
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpg';
  if (buf.toString('latin1', 0, 4) === 'RIFF' && buf.toString('latin1', 8, 12) === 'WEBP') return 'webp';
  if (/^GIF8[79]a$/.test(buf.toString('latin1', 0, 6))) return 'gif';
  return null;
}

function dirFor(db) {
  const dir = imagesDir(db.file);
  if (!dir) throw new UserError('this planner has no folder for images');
  return dir;
}

/** Stores an image and returns the reference to save on a project or the banner. */
export function saveImage(db, data) {
  if (!Buffer.isBuffer(data) || !data.length) throw new UserError('the image is empty');
  if (data.length > MAX_IMAGE_BYTES) throw new UserError(`images can be up to ${MAX_IMAGE_BYTES / 1024 / 1024} MB`);
  const ext = sniffImage(data);
  if (!ext) throw new UserError('pick a PNG, JPEG, WebP or GIF image');
  const dir = dirFor(db);
  fs.mkdirSync(dir, { recursive: true });
  const name = `${createHash('sha256').update(data).digest('hex').slice(0, 20)}.${ext}`;
  const file = path.join(dir, name);
  if (!fs.existsSync(file)) {
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, data);
    fs.renameSync(tmp, file);
  }
  return { ref: `file:${name}`, url: `/api/images/${name}` };
}

/** The file and content type for a stored image. Throws for any other name. */
export function imageFile(db, name) {
  if (!NAME.test(String(name))) throw new NotFoundError('Image', String(name).slice(0, 60));
  const file = path.join(dirFor(db), name);
  if (!fs.existsSync(file)) throw new NotFoundError('Image', name);
  return { file, type: IMAGE_TYPES[path.extname(name).slice(1)] };
}

/** Checks a picture reference: '' (built-in art), 'art:<preset>' or 'file:<name>' of a stored image. */
export function checkImageRef(db, ref, field = 'image') {
  const value = ref == null ? '' : String(ref);
  if (value === '') return '';
  if (value.startsWith('art:') && [...ART_PRESETS, ...OLD_PRESETS].includes(value.slice(4))) return value;
  if (value.startsWith('file:')) {
    try {
      imageFile(db, value.slice(5));
    } catch (err) {
      if (err instanceof NotFoundError) throw new UserError(`${field} names an image that is not stored. Upload it first.`);
      throw err;
    }
    return value;
  }
  throw new UserError(`${field} must be "", "art:" and one of ${ART_PRESETS.join(', ')}, or a "file:" reference from an upload`);
}

/**
 * Deletes stored images nothing uses any more. keep: references that must
 * stay even if no row names them yet (the one being saved).
 */
export function pruneImages(db, keep = []) {
  const dir = imagesDir(db.file);
  if (!dir || !fs.existsSync(dir)) return 0;
  const used = new Set(keep.filter((r) => r?.startsWith('file:')).map((r) => r.slice(5)));
  for (const { image } of db.prepare("SELECT image FROM projects WHERE image LIKE 'file:%'").all()) used.add(image.slice(5));
  const look = db.prepare("SELECT value FROM settings WHERE key = 'appearance'").get();
  const banner = look ? JSON.parse(look.value).banner : '';
  if (typeof banner === 'string' && banner.startsWith('file:')) used.add(banner.slice(5));
  let removed = 0;
  for (const name of fs.readdirSync(dir)) {
    // Uploads in flight are .tmp files and never match NAME.
    if (NAME.test(name) && !used.has(name)) {
      fs.rmSync(path.join(dir, name), { force: true });
      removed++;
    }
  }
  return removed;
}
