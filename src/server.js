#!/usr/bin/env node
// Planager web app: serves the UI and a JSON API on 127.0.0.1 only.

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { matchRoute } from './api.js';
import { Assistant } from './assistant.js';
import { UserError } from './core/errors.js';
import { openDb } from './db.js';

const PUBLIC_DIR = fileURLToPath(new URL('../public/', import.meta.url));
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.json': 'application/json',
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

function readJson(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_BODY) {
        reject(new UserError('request body too large'));
        req.destroy();
      } else chunks.push(c);
    });
    req.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8');
      if (!text) return resolve({});
      try {
        resolve(JSON.parse(text));
      } catch {
        reject(new UserError('request body is not valid JSON'));
      }
    });
    req.on('error', reject);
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
  if (!['GET', 'HEAD'].includes(req.method) && !/^application\/json\b/.test(req.headers['content-type'] ?? '')) {
    return 'writes must be application/json';
  }
  return null;
}

function serveStatic(req, res, pathname) {
  const rel = pathname === '/' ? 'index.html' : decodeURIComponent(pathname).replace(/^\/+/, '');
  const file = path.resolve(PUBLIC_DIR, rel);
  if (!file.startsWith(PUBLIC_DIR)) return send(res, 403, { error: 'forbidden' });
  fs.readFile(file, (err, data) => {
    if (err) {
      // Unknown paths fall back to the app shell (hash routing makes this rare).
      if (!path.extname(rel)) return serveStatic(req, res, '/');
      return send(res, 404, { error: 'not found' });
    }
    send(res, 200, data, {
      'Content-Type': MIME[path.extname(file)] ?? 'application/octet-stream',
      'Cache-Control': 'no-cache',
      'Content-Security-Policy': "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'",
    });
  });
}

export function createServer(db, port, { assistant = new Assistant(db) } = {}) {
  const server = http.createServer(async (req, res) => {
    const blocked = allowed(req, port);
    if (blocked) return send(res, 403, { error: blocked });
    const url = new URL(req.url, `http://${req.headers.host}`);
    if (!url.pathname.startsWith('/api/')) return serveStatic(req, res, url.pathname);

    const route = matchRoute(req.method, url.pathname);
    if (!route) return send(res, 404, { error: `no route for ${req.method} ${url.pathname}` });
    try {
      const body = ['POST', 'PATCH', 'PUT'].includes(req.method) ? await readJson(req) : {};
      const query = Object.fromEntries(url.searchParams);
      const result = await route.handler(db, { params: route.params, query, body, assistant });
      send(res, 200, result ?? { ok: true });
    } catch (err) {
      if (err instanceof UserError) return send(res, err.name === 'NotFoundError' ? 404 : 400, { error: err.message, details: err.details });
      console.error(err);
      send(res, 500, { error: 'internal error, see the terminal running Planager' });
    }
  });
  server.assistant = assistant;
  server.on('close', () => assistant.shutdown());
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
    return (await r.json()).app === 'planager';
  } catch {
    return false;
  }
}

async function main() {
  const port = Number(process.env.PLANAGER_PORT) || 4747;
  const open = !process.argv.includes('--no-open');
  const url = `http://localhost:${port}`;
  const db = openDb();
  const server = createServer(db, port);
  server.on('error', async (err) => {
    if (err.code === 'EADDRINUSE' && (await alreadyRunning(port))) {
      console.log(`Planager is already running at ${url}`);
      if (open) openBrowser(url);
      process.exit(0);
    }
    console.error(err.code === 'EADDRINUSE' ? `Port ${port} is in use. Set PLANAGER_PORT to pick another.` : err);
    process.exit(1);
  });
  server.listen(port, '127.0.0.1', () => {
    console.log(`Planager is running at ${url}`);
    console.log(`Data file: ${db.file}`);
    console.log('Press Ctrl+C to stop.');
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
