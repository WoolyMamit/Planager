#!/usr/bin/env node
// Compass web app: serves the UI and a JSON API on 127.0.0.1 only.

import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { matchRoute } from './api.js';
import { Assistant } from './assistant.js';
import { createChores } from './chores.js';
import { createCanvas } from './core/canvas.js';
import { UserError } from './core/errors.js';
import { MAX_FILE_BYTES, getTaskFile } from './core/files.js';
import { imageFile } from './core/images.js';
import { getSettings } from './core/settings.js';
import { openDb, transaction } from './db.js';

const PUBLIC_DIR = fileURLToPath(new URL('../public/', import.meta.url));
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.webm': 'video/webm',
  '.ogg': 'audio/ogg',
  '.ico': 'image/x-icon',
  '.json': 'application/json',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
};
const MAX_BODY = 1024 * 1024;

function send(res, status, data, headers = {}) {
  const body = typeof data === 'string' || Buffer.isBuffer(data) ? data : JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    ...headers,
  });
  res.end(body);
}

class TooLarge extends UserError {}

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const tooLarge = () => new TooLarge(`request body too large (limit ${Math.round(limit / 1024 / 1024)} MB)`);
    // Refuse on the declared size before reading, so the client still gets an answer.
    if (Number(req.headers['content-length']) > limit) return reject(tooLarge());
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) {
        reject(tooLarge());
        req.destroy();
      } else chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

async function readJson(req) {
  const text = (await readBody(req, MAX_BODY)).toString('utf8');
  if (!text) return {};
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    throw new UserError('request body is not valid JSON');
  }
  // Handlers read fields off the body, so null, arrays and bare values are refused here.
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new UserError('request body must be a JSON object');
  return body;
}

/** decodeURIComponent that answers 400 instead of throwing a URIError on "%E0" and the like. */
function decodePath(part) {
  try {
    return decodeURIComponent(part);
  } catch {
    throw new UserError('malformed %-escape in the URL');
  }
}

/**
 * Sends an attachment back as a download. Never rendered inline from our own
 * origin: an uploaded HTML file could otherwise run script against the API.
 */
function sendFile(res, db, id) {
  const f = getTaskFile(db, id);
  fs.readFile(f.path, (err, data) => {
    if (err) return send(res, 404, { error: `${f.name} is missing from disk` });
    const image = /^image\/(png|jpeg|gif|webp)$/.test(f.mime);
    res.writeHead(200, {
      'Content-Type': image ? f.mime : 'application/octet-stream',
      'Content-Disposition': `${image ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(f.name)}`,
      'Content-Security-Policy': "default-src 'none'; sandbox",
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'no-store',
    });
    res.end(data);
  });
}

/**
 * Sends a stored banner or project picture. Only the four checked image
 * types are ever stored, and the fixed type, nosniff and sandbox keep the
 * browser from treating one as anything else. Names are content hashes, so
 * a name always means the same bytes.
 */
function sendImage(res, db, name) {
  const { file, type } = imageFile(db, name);
  fs.readFile(file, (err, data) => {
    if (err) return send(res, 404, { error: 'no such image' });
    res.writeHead(200, {
      'Content-Type': type,
      'Content-Security-Policy': "default-src 'none'; sandbox",
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'private, max-age=31536000, immutable',
    });
    res.end(data);
  });
}

/**
 * A localhost server can still be reached by web pages you visit (via DNS
 * rebinding or cross-site form posts). Only accept requests addressed to
 * localhost, from our own origin, and JSON for anything that writes.
 */
function allowed(req, port) {
  const hosts = new Set([`127.0.0.1:${port}`, `localhost:${port}`, `[::1]:${port}`]);
  if (!hosts.has(req.headers.host)) return 'bad host';
  const origin = req.headers.origin;
  if (origin && !hosts.has(origin.replace(/^https?:\/\//, ''))) return 'bad origin';
  return null;
}

/**
 * Writes must use a content type a cross-site form cannot send without a
 * CORS preflight (which this server never approves): JSON, or raw bytes for
 * file uploads.
 */
function badWrite(req, route) {
  if (['GET', 'HEAD'].includes(req.method)) return null;
  const type = req.headers['content-type'] ?? '';
  if (route?.raw) return /^application\/octet-stream\b/.test(type) ? null : 'uploads must be application/octet-stream';
  return /^application\/json\b/.test(type) ? null : 'writes must be application/json';
}

/** The page arrives in the saved theme, so a light one never opens with a flash of dark. */
function inTheme(page, db) {
  try {
    const { theme, effects } = getSettings(db).appearance;
    return page.toString('utf8').replace(/data-theme="\w+" data-effects="\w+"/, `data-theme="${theme}" data-effects="${effects ? 'on' : 'off'}"`);
  } catch {
    return page; // A planner that cannot be read still needs its page, to say so.
  }
}

function serveStatic(req, res, pathname, db) {
  const rel = pathname === '/' ? 'index.html' : decodePath(pathname).replace(/^\/+/, '');
  if (rel.includes('\0')) return send(res, 400, { error: 'bad path' });
  const file = path.resolve(PUBLIC_DIR, rel);
  if (!file.startsWith(PUBLIC_DIR)) return send(res, 403, { error: 'forbidden' });
  fs.readFile(file, (err, data) => {
    if (err) {
      // Unknown paths fall back to the app shell (hash routing makes this rare).
      if (!path.extname(rel)) return serveStatic(req, res, '/', db);
      return send(res, 404, { error: 'not found' });
    }
    const headers = {
      'Content-Type': MIME[path.extname(file)] ?? 'application/octet-stream',
      'Cache-Control': 'no-cache',
      'Content-Security-Policy': "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'",
    };
    if (rel === 'index.html') return send(res, 200, inTheme(data, db), headers);
    // Pictures, film and fonts are asked for again on every visit, and are only sent if an update changed them.
    headers.ETag = `"${crypto.createHash('sha1').update(data).digest('base64url')}"`;
    headers['Accept-Ranges'] = 'bytes';
    if (req.headers['if-none-match'] === headers.ETag) {
      res.writeHead(304, headers);
      return res.end();
    }
    // A film is read in pieces, and rewound by asking for its beginning again.
    const range = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range ?? '');
    if (range && Number(range[1]) < data.length) {
      const from = Number(range[1]);
      const to = Math.min(range[2] ? Number(range[2]) : Infinity, data.length - 1);
      if (to >= from) return send(res, 206, data.subarray(from, to + 1), { ...headers, 'Content-Range': `bytes ${from}-${to}/${data.length}` });
    }
    send(res, 200, data, headers);
  });
}

/**
 * `desktop` is the desktop app's side of things (electron/desktop.js), absent in
 * a browser. `logged` tells where an error's details went. `fetch` is how to
 * reach Canvas, the only thing Compass itself asks the internet for.
 */
export function createServer(db, port, {
  assistant = new Assistant(db), fetch, canvas = createCanvas(db, { fetch }), chores = createChores(db, { canvas }), desktop = null, logged = 'the terminal running Compass',
} = {}) {
  const server = http.createServer(async (req, res) => {
    // Everything runs inside the try: an exception that escaped this async handler
    // would be an unhandled rejection, which ends the whole process.
    try {
      const blocked = allowed(req, port);
      if (blocked) return send(res, 403, { error: blocked });
      const url = new URL(req.url, `http://${req.headers.host}`);
      if (!url.pathname.startsWith('/api/')) return serveStatic(req, res, url.pathname, db);

      const fileMatch = req.method === 'GET' && /^\/api\/files\/(\d+)$/.exec(url.pathname);
      const imageMatch = req.method === 'GET' && /^\/api\/images\/([^/]+)$/.exec(url.pathname);
      const route = fileMatch || imageMatch ? null : matchRoute(req.method, url.pathname);
      if (!route && !fileMatch && !imageMatch) return send(res, 404, { error: `no route for ${req.method} ${url.pathname}` });
      const bad = badWrite(req, route);
      if (bad) return send(res, 403, { error: bad });
      if (fileMatch) return sendFile(res, db, fileMatch[1]);
      if (imageMatch) return sendImage(res, db, imageMatch[1]);
      const writes = ['POST', 'PATCH', 'PUT'].includes(req.method);
      const raw = writes && route.raw ? await readBody(req, MAX_FILE_BYTES + 1) : null;
      const body = writes && !route.raw ? await readJson(req) : {};
      const query = Object.fromEntries(url.searchParams);
      const run = () => route.handler(db, { params: route.params, query, body, raw, headers: req.headers, assistant, chores, canvas, desktop });
      // A change runs whole or not at all, and under the write lock, so Claude
      // writing from another process cannot slip in between its read and write.
      const result = await (req.method === 'GET' || route.free ? run() : transaction(db, run));
      send(res, 200, result ?? { ok: true });
    } catch (err) {
      if (res.headersSent) return res.destroy();
      if (err instanceof TooLarge) return send(res, 413, { error: err.message }, { Connection: 'close' });
      if (err instanceof UserError) return send(res, err.name === 'NotFoundError' ? 404 : 400, { error: err.message, details: err.details });
      console.error(err);
      send(res, 500, { error: `Something went wrong inside Compass. The details are in ${logged}.` });
    }
  });
  server.assistant = assistant;
  server.chores = chores;
  server.on('close', () => {
    assistant.shutdown();
    chores.stop();
  });
  return server;
}

function openBrowser(url) {
  const [cmd, args] =
    process.platform === 'darwin' ? ['open', [url]]
    : process.platform === 'win32' ? ['cmd', ['/c', 'start', '', url]]
    : ['xdg-open', [url]];
  try {
    spawn(cmd, args, { stdio: 'ignore', detached: true }).on('error', () => {}).unref();
  } catch {
    /* no browser available; the URL is printed anyway */
  }
}

async function alreadyRunning(port) {
  try {
    const r = await fetch(`http://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(1000) });
    return ['compass', 'planager'].includes((await r.json()).app);
  } catch {
    return false;
  }
}

async function main() {
  const port = Number(process.env.COMPASS_PORT || process.env.PLANAGER_PORT) || 4747;
  const open = !process.argv.includes('--no-open');
  const url = `http://localhost:${port}`;
  const db = openDb();
  const server = createServer(db, port);
  server.on('error', async (err) => {
    if (err.code === 'EADDRINUSE' && (await alreadyRunning(port))) {
      console.log(`Compass is already running at ${url}`);
      if (open) openBrowser(url);
      process.exit(0);
    }
    console.error(err.code === 'EADDRINUSE' ? `Port ${port} is in use. Set COMPASS_PORT to pick another.` : err);
    process.exit(1);
  });
  server.listen(port, '127.0.0.1', () => {
    console.log(`Compass is running at ${url}`);
    console.log(`Data file: ${db.file}`);
    console.log('Press Ctrl+C to stop. The desktop app is npm start.');
    server.chores.start();
    if (open) openBrowser(url);
  });
  const stop = () => {
    server.assistant.shutdown();
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 2000).unref(); // open polling connections can hold close() up
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) main();
