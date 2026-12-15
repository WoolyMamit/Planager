// The local HTTP server: request checks, raw file uploads and how files are served back.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { openDb } from '../src/db.js';
import { createServer } from '../src/server.js';

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

let server;
let port;
let db;
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'planager-http-'));

function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer().listen(0, '127.0.0.1', () => {
      const { port: p } = s.address();
      s.close(() => resolve(p));
    });
    s.on('error', reject);
  });
}

/** Plain http.request so the test can set Host and send raw bodies. */
function request(method, urlPath, { headers = {}, body, host } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { host: '127.0.0.1', port, method, path: urlPath, headers: { host: host ?? `127.0.0.1:${port}`, ...headers } },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const buf = Buffer.concat(chunks);
          const isJson = /json/.test(res.headers['content-type'] ?? '');
          resolve({ status: res.statusCode, headers: res.headers, buf, json: isJson && buf.length ? JSON.parse(buf) : null });
        });
      },
    );
    req.on('error', reject);
    if (body !== undefined) req.write(body);
    req.end();
  });
}

const json = (method, urlPath, data) =>
  request(method, urlPath, { headers: { 'content-type': 'application/json' }, body: JSON.stringify(data) });

const upload = (taskId, name, data, type) =>
  request('POST', `/api/tasks/${taskId}/files?name=${encodeURIComponent(name)}`, {
    headers: { 'content-type': 'application/octet-stream', ...(type ? { 'x-file-type': type } : {}) },
    body: data,
  });

before(async () => {
  port = await freePort();
  db = openDb(path.join(dir, 'test.db'));
  server = createServer(db, port);
  await new Promise((resolve) => server.listen(port, '127.0.0.1', resolve));
});

after(async () => {
  await new Promise((resolve) => server.close(resolve));
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('request checks', () => {
  it('refuses a foreign Host header (DNS rebinding)', async () => {
    const r = await request('GET', '/api/health', { host: `evil.example:${port}` });
    assert.equal(r.status, 403);
  });

  it('refuses a cross-site Origin', async () => {
    const r = await request('GET', '/api/health', { headers: { origin: 'https://evil.example' } });
    assert.equal(r.status, 403);
    const ok = await request('GET', '/api/health', { headers: { origin: `http://localhost:${port}` } });
    assert.equal(ok.status, 200);
    assert.equal(ok.json.app, 'planager');
  });

  it('refuses writes that a cross-site form could send', async () => {
    const r = await request('POST', '/api/tasks', { headers: { 'content-type': 'text/plain' }, body: '{"title":"x"}' });
    assert.equal(r.status, 403);
  });

  it('keeps static paths inside the public folder', async () => {
    const r = await request('GET', '/..%2fsrc%2fdb.js');
    assert.equal(r.status, 403);
  });

  it('serves the vendored fonts with the right types', async () => {
    const css = await request('GET', '/fonts/fonts.css');
    assert.equal(css.status, 200);
    assert.match(css.headers['content-type'], /^text\/css/);
    const files = [...css.buf.toString().matchAll(/url\('?(?:\.\/)?([^')]+\.woff2)'?\)/g)].map((m) => m[1]);
    assert.ok(files.length >= 8, 'fonts.css should reference every vendored face');
    for (const file of files) {
      const woff = await request('GET', `/fonts/${file}`);
      assert.equal(woff.status, 200, file);
      assert.equal(woff.headers['content-type'], 'font/woff2');
    }
  });
});

describe('task files over HTTP', () => {
  let task;
  before(async () => {
    task = (await json('POST', '/api/tasks', { title: 'Write the report' })).json;
  });

  it('only accepts uploads sent as raw bytes', async () => {
    const r = await request('POST', `/api/tasks/${task.id}/files?name=a.txt`, { headers: { 'content-type': 'application/json' }, body: '{}' });
    assert.equal(r.status, 403);
    assert.match(r.json.error, /octet-stream/);
  });

  it('stores a text file and serves it back as a download, never inline', async () => {
    const up = await upload(task.id, '../../notes.html', Buffer.from('<script>alert(1)</script>'), 'text/html');
    assert.equal(up.status, 200);
    assert.equal(up.json.name, 'notes.html');
    assert.ok(up.json.path.startsWith(db.filesDir), 'stored inside the files folder');

    const list = await request('GET', `/api/tasks/${task.id}/files`);
    assert.deepEqual(list.json.map((f) => f.name), ['notes.html']);

    const r = await request('GET', `/api/files/${up.json.id}`);
    assert.equal(r.status, 200);
    assert.equal(r.headers['content-type'], 'application/octet-stream');
    assert.match(r.headers['content-disposition'], /^attachment;/);
    assert.match(r.headers['content-security-policy'], /sandbox/);
    assert.equal(r.headers['x-content-type-options'], 'nosniff');
    assert.equal(r.buf.toString(), '<script>alert(1)</script>');
  });

  it('shows images inline', async () => {
    const up = await upload(task.id, 'shot.png', PNG, 'image/png');
    const r = await request('GET', `/api/files/${up.json.id}`);
    assert.equal(r.headers['content-type'], 'image/png');
    assert.match(r.headers['content-disposition'], /^inline;/);
    assert.deepEqual(r.buf, PNG);
  });

  it('rejects empty files and answers oversized ones with 413', async () => {
    const empty = await upload(task.id, 'empty.txt', Buffer.alloc(0));
    assert.equal(empty.status, 400);
    assert.match(empty.json.error, /empty/);

    const big = await request('POST', `/api/tasks/${task.id}/files?name=big.bin`, {
      headers: { 'content-type': 'application/octet-stream', 'content-length': String(30 * 1024 * 1024) },
      body: Buffer.alloc(1024),
    }).catch((err) => ({ err }));
    assert.equal(big.err, undefined, 'the client gets an answer, not a dropped connection');
    assert.equal(big.status, 413);
    assert.match(big.json.error, /too large/);
  });

  it('deletes a file from disk', async () => {
    const up = await upload(task.id, 'gone.txt', Buffer.from('bye'));
    const del = await request('DELETE', `/api/files/${up.json.id}`, { headers: { 'content-type': 'application/json' } });
    assert.equal(del.status, 200);
    assert.equal(fs.existsSync(up.json.path), false);
    assert.equal((await request('GET', `/api/files/${up.json.id}`)).status, 404);
  });
});
