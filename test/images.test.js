// Pictures: only real images get stored, each once, under a name nobody can
// steer, and they are deleted when nothing uses them. Served back with headers
// that stop a browser from running anything in them.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { openDb } from '../src/db.js';
import { ART_PRESETS, checkImageRef, imagesDir, MAX_IMAGE_BYTES, pruneImages, saveImage, sniffImage } from '../src/core/images.js';
import { createProject, deleteProject, updateProject } from '../src/core/projects.js';
import { getSettings, updateSettings } from '../src/core/settings.js';
import { createServer } from '../src/server.js';

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
const JPG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(16, 1)]);
const WEBP = Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBPVP8 '), Buffer.alloc(8)]);
const GIF = Buffer.concat([Buffer.from('GIF89a'), Buffer.alloc(10)]);
const SVG = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');

const tmp = (label) => fs.mkdtempSync(path.join(os.tmpdir(), `compass-img-${label}-`));
const files = (db) => (fs.existsSync(imagesDir(db.file)) ? fs.readdirSync(imagesDir(db.file)).sort() : []);

describe('image storage', () => {
  it('knows images by their first bytes, not their name', () => {
    assert.equal(sniffImage(PNG), 'png');
    assert.equal(sniffImage(JPG), 'jpg');
    assert.equal(sniffImage(WEBP), 'webp');
    assert.equal(sniffImage(GIF), 'gif');
    assert.equal(sniffImage(SVG), null);
    assert.equal(sniffImage(Buffer.from('hello world, not an image')), null);
    assert.equal(sniffImage(Buffer.alloc(3)), null);
  });

  it('keeps images next to the planner', () => {
    assert.equal(imagesDir('/x/compass.db'), path.resolve('/x/images'));
    assert.equal(imagesDir('/x/planager.db'), path.resolve('/x/images'));
    assert.equal(imagesDir('/x/work.db'), path.resolve('/x/work-images'));
    assert.equal(imagesDir(':memory:'), null);
  });

  it('stores each image once, named by its contents', () => {
    const dir = tmp('save');
    const db = openDb(path.join(dir, 'compass.db'));
    try {
      const a = saveImage(db, PNG);
      const b = saveImage(db, PNG);
      assert.match(a.ref, /^file:[0-9a-f]{20}\.png$/);
      assert.equal(a.ref, b.ref);
      assert.equal(a.url, `/api/images/${a.ref.slice(5)}`);
      assert.deepEqual(files(db), [a.ref.slice(5)]);
      assert.match(saveImage(db, GIF).ref, /\.gif$/);
    } finally {
      db.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('refuses anything that is not a PNG, JPEG, WebP or GIF, and oversized images', () => {
    const dir = tmp('refuse');
    const db = openDb(path.join(dir, 'compass.db'));
    try {
      assert.throws(() => saveImage(db, SVG), /PNG, JPEG, WebP or GIF/);
      assert.throws(() => saveImage(db, Buffer.alloc(0)), /empty/);
      const big = Buffer.concat([PNG, Buffer.alloc(MAX_IMAGE_BYTES)]);
      assert.throws(() => saveImage(db, big), /up to 8 MB/);
      assert.deepEqual(files(db), []);
    } finally {
      db.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('accepts only known art, the banner skies and stored images as references', () => {
    const dir = tmp('refs');
    const db = openDb(path.join(dir, 'compass.db'));
    try {
      for (const preset of ART_PRESETS) assert.equal(checkImageRef(db, `art:${preset}`), `art:${preset}`);
      assert.ok(ART_PRESETS.includes('dusk'));
      assert.equal(checkImageRef(db, ''), '');
      assert.equal(checkImageRef(db, null), '');
      const { ref } = saveImage(db, PNG);
      assert.equal(checkImageRef(db, ref), ref);
      for (const bad of ['art:sunflower', 'file:0000000000000000000a.png', 'file:../compass.db', 'file:/etc/passwd', 'https://example.com/a.png', 'planet']) {
        assert.throws(() => checkImageRef(db, bad), undefined, bad);
      }
    } finally {
      db.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('deletes an image once no project or banner uses it', () => {
    const dir = tmp('prune');
    const db = openDb(path.join(dir, 'compass.db'));
    try {
      const png = saveImage(db, PNG).ref;
      const gif = saveImage(db, GIF).ref;
      const jpg = saveImage(db, JPG).ref;
      const p = createProject(db, { title: 'Robotics club', image: png });
      updateSettings(db, { appearance: { banner: gif } });
      // The JPEG was uploaded but never used: the banner change pruned it.
      assert.deepEqual(files(db), [gif.slice(5), png.slice(5)].sort());
      assert.notEqual(jpg, png);

      // Two projects share the PNG: it stays until both let go.
      const q = createProject(db, { title: 'Study abroad', image: png });
      updateProject(db, p.id, { image: 'art:comet' });
      assert.ok(files(db).includes(png.slice(5)));
      deleteProject(db, q.id);
      assert.ok(!files(db).includes(png.slice(5)));

      updateSettings(db, { appearance: { banner: '' } });
      assert.deepEqual(files(db), []);
      assert.equal(getSettings(db).appearance.banner, '');
      assert.equal(pruneImages(db), 0);
    } finally {
      db.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('keeps an image a caller is about to save', () => {
    const dir = tmp('keep');
    const db = openDb(path.join(dir, 'compass.db'));
    try {
      const { ref } = saveImage(db, PNG);
      assert.equal(pruneImages(db, [ref]), 0);
      assert.equal(pruneImages(db), 1);
    } finally {
      db.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('image upload and serving', () => {
  let server;
  let port;
  let db;
  const dir = tmp('http');

  const request = (method, urlPath, { headers = {}, body } = {}) =>
    new Promise((resolve, reject) => {
      const req = http.request({ host: '127.0.0.1', port, method, path: urlPath, headers: { host: `127.0.0.1:${port}`, ...headers } }, (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const buf = Buffer.concat(chunks);
          resolve({ status: res.statusCode, headers: res.headers, buf, json: /json/.test(res.headers['content-type'] ?? '') ? JSON.parse(buf) : null });
        });
      });
      req.on('error', reject);
      if (body !== undefined) req.write(body);
      req.end();
    });
  const upload = (data, type = 'application/octet-stream') => request('POST', '/api/images', { headers: { 'content-type': type }, body: data });

  before(async () => {
    port = await new Promise((resolve, reject) => {
      const s = net.createServer().listen(0, '127.0.0.1', () => {
        const p = s.address().port;
        s.close(() => resolve(p));
      });
      s.on('error', reject);
    });
    db = openDb(path.join(dir, 'compass.db'));
    server = createServer(db, port);
    await new Promise((resolve) => server.listen(port, '127.0.0.1', resolve));
  });

  after(async () => {
    await new Promise((resolve) => server.close(resolve));
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('stores an upload and serves it with locked-down headers', async () => {
    const up = await upload(PNG);
    assert.equal(up.status, 200);
    assert.match(up.json.ref, /^file:[0-9a-f]{20}\.png$/);
    const got = await request('GET', up.json.url);
    assert.equal(got.status, 200);
    assert.equal(got.headers['content-type'], 'image/png');
    assert.equal(got.headers['x-content-type-options'], 'nosniff');
    assert.match(got.headers['content-security-policy'], /sandbox/);
    assert.match(got.headers['content-security-policy'], /default-src 'none'/);
    assert.ok(got.buf.equals(PNG));
  });

  it('refuses uploads a web page could send, and non-images', async () => {
    assert.equal((await upload(PNG, 'text/plain')).status, 403);
    const svg = await upload(SVG);
    assert.equal(svg.status, 400);
    assert.match(svg.json.error, /PNG, JPEG, WebP or GIF/);
  });

  it('answers 404 for unknown or crafted names', async () => {
    for (const name of ['0000000000000000000a.png', '..%2Fcompass.db', 'compass.db', '%2e%2e%2f%2e%2e%2fetc%2fpasswd', 'x.svg']) {
      const r = await request('GET', `/api/images/${name}`);
      assert.equal(r.status, 404, name);
    }
  });

  it('saves a project picture through the API', async () => {
    const { json: up } = await upload(GIF);
    const p = await request('POST', '/api/projects', { headers: { 'content-type': 'application/json' }, body: JSON.stringify({ title: 'Seville', image: up.ref }) });
    assert.equal(p.status, 200);
    assert.equal(p.json.image, up.ref);
    const bad = await request('PATCH', `/api/projects/${p.json.id}`, { headers: { 'content-type': 'application/json' }, body: JSON.stringify({ image: 'file:../../compass.db' }) });
    assert.equal(bad.status, 400);
  });
});
