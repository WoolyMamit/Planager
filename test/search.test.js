// Search: every word must appear, case and accents do not matter, titles rank
// first, and each kind of item is found by the fields people remember.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { openDb } from '../src/db.js';
import { addTransaction, createBill } from '../src/core/budget.js';
import { addTaskFile } from '../src/core/files.js';
import { addCheckin, createProject } from '../src/core/projects.js';
import { createRecurring } from '../src/core/recurring.js';
import { createBlock } from '../src/core/schedule.js';
import { markRanges, queryTerms, search } from '../src/core/search.js';
import { updateSettings } from '../src/core/settings.js';
import { createTask, updateTask } from '../src/core/tasks.js';
import { createServer } from '../src/server.js';

const clock = new Date('2026-12-18T09:00:00');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'compass-search-'));
let db;
const ids = {};

const groupOf = (result, name) => result.groups.find((g) => g.group === name);
const titles = (result, name) => (groupOf(result, name)?.items ?? []).map((i) => i.title);

before(() => {
  db = openDb(path.join(dir, 'compass.db'));
  const chem = createProject(db, { title: 'CHEM 101 General Chemistry', description: 'Lab reports lose points on graphs.' }, { clock });
  const abroad = createProject(db, { title: 'Study abroad in Sevilla', description: 'Summer program.' }, { clock });
  addCheckin(db, abroad.id, { note: 'Sent the scholarship form to Señora Ortiz.', date: '2026-12-10' }, { clock });
  ids.chem = chem.id;
  ids.abroad = abroad.id;

  ids.lab = createTask(db, { title: 'CHEM 101 Lab 4 report', description: 'Titration curve first.', due_date: '2026-12-23', project_id: chem.id }, { clock }).id;
  ids.prelab = createTask(db, { title: 'Prelab 5', description: 'Read the chem lab manual, pages 40 to 52.', project_id: chem.id }, { clock }).id;
  ids.essay = createTask(db, { title: 'Scholarship essay', plan: '1. Outline the café story\n2. Draft', due_date: '2027-01-08', project_id: abroad.id }, { clock }).id;
  ids.old = createTask(db, { title: 'CHEM 101 Lab 3 report', due_date: '2026-12-01' }, { clock }).id;
  updateTask(db, ids.old, { status: 'done' }, { clock });
  addTaskFile(db, ids.lab, { name: 'Lab4_Titration_Data.csv', data: Buffer.from('ml,ph\n0,2.1\n'), mime: 'text/csv' });

  createBlock(db, { kind: 'event', title: 'Dentist', notes: 'Bring the insurance card', start: '2026-12-27T08:30', end: '2026-12-27T09:30' });
  createBlock(db, { kind: 'task', task_id: ids.lab, notes: 'Graph the titration curve', start: '2026-12-19T10:00', end: '2026-12-19T11:00' });
  createRecurring(db, { title: 'CHEM 101 lecture', freq: 'weekly', weekdays: ['tue', 'thu'], start_time: '09:30', end_time: '10:45', start_date: '2026-09-01' });

  createBill(db, { name: 'Renters insurance', amount: 11, due_day: 12 }, { clock });
  addTransaction(db, { description: 'UBER EATS', amount: 23.18, category: 'Dining out', date: '2026-12-11' }, { clock });
  addTransaction(db, { description: 'Tuition deposit', amount: 1200.5, date: '2026-12-02' }, { clock });
  addTransaction(db, { description: 'Corner market', amount: 41.2, category: 'Groceries', date: '2026-12-05' }, { clock });
});

after(() => {
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('search matching', () => {
  it('ignores case and accents in both directions', () => {
    assert.deepEqual(titles(search(db, 'SEVILLA', { clock }), 'projects'), ['Study abroad in Sevilla']);
    // "senora" finds "Señora" in a check-in, and the snippet says where.
    const r = search(db, 'senora ortiz', { clock });
    const hit = groupOf(r, 'projects').items[0];
    assert.equal(hit.id, ids.abroad);
    assert.equal(hit.snippet_label, 'Check-in');
    assert.equal(hit.snippet_date, '2026-12-10');
    assert.match(hit.snippet, /Señora Ortiz/);
    // "cafe" finds "café" in a plan.
    assert.deepEqual(titles(search(db, 'cafe', { clock }), 'tasks'), ['Scholarship essay']);
  });

  it('needs every word, in any order', () => {
    assert.deepEqual(titles(search(db, 'report lab chem 4', { clock }), 'tasks'), ['CHEM 101 Lab 4 report']);
    assert.equal(search(db, 'chem dentist', { clock }).total, 0);
  });

  it('ranks title matches first, open before finished, then nearest date', () => {
    const r = search(db, 'chem lab', { clock, limit: 10 });
    assert.deepEqual(titles(r, 'tasks'), ['CHEM 101 Lab 4 report', 'CHEM 101 Lab 3 report', 'Prelab 5']);
    // Prelab 5 matched through its description and its project, and shows the description.
    const prelab = groupOf(r, 'tasks').items[2];
    assert.equal(prelab.snippet_label, 'Description');
    assert.match(prelab.snippet, /chem lab manual/);
  });

  it('finds tasks by file name and by their project', () => {
    const byFile = groupOf(search(db, 'titration data', { clock }), 'tasks').items[0];
    assert.equal(byFile.id, ids.lab);
    assert.equal(byFile.snippet_label, 'File');
    assert.equal(byFile.snippet, 'Lab4_Titration_Data.csv');
    const byProject = titles(search(db, 'sevilla', { clock }), 'tasks');
    assert.deepEqual(byProject, ['Scholarship essay']);
  });

  it('finds events, repeating events and work sessions by their notes', () => {
    const dentist = groupOf(search(db, 'insurance card', { clock }), 'calendar').items[0];
    assert.equal(dentist.kind, 'event');
    assert.equal(dentist.title, 'Dentist');
    assert.equal(dentist.start, '2026-12-27T08:30');

    const cal = groupOf(search(db, 'titration curve', { clock }), 'calendar');
    assert.equal(cal.items[0].kind, 'session');
    assert.equal(cal.items[0].task_id, ids.lab);
    assert.equal(cal.items[0].snippet_label, 'Session notes');

    const lecture = groupOf(search(db, 'lecture', { clock }), 'calendar').items[0];
    assert.equal(lecture.kind, 'repeat');
    assert.match(lecture.summary, /Tue, Thu/);
  });

  it('a session is not listed again just because its task title matches', () => {
    const cal = groupOf(search(db, 'chem 101 lab 4', { clock }), 'calendar');
    assert.equal(cal, undefined);
  });

  it('finds money by words, amounts and category, the category weakest', () => {
    assert.deepEqual(titles(search(db, '23.18', { clock }), 'money'), ['UBER EATS']);
    assert.deepEqual(titles(search(db, '$1,200.50', { clock }), 'money'), ['Tuition deposit']);
    const insurance = search(db, 'insurance', { clock });
    assert.equal(groupOf(insurance, 'money').items[0].kind, 'bill');
    const groceries = groupOf(search(db, 'groceries', { clock }), 'money').items[0];
    assert.equal(groceries.title, 'Corner market');
    assert.equal(groceries.snippet_label, 'Category');
    assert.equal(groceries.month, '2026-12');
    assert.equal(groceries.description, 'Corner market');
  });

  it('returns groups in a fixed order, counts past the limit, and highlights', () => {
    const r = search(db, 'chem', { clock, limit: 1 });
    assert.deepEqual(r.groups.map((g) => g.group), ['tasks', 'projects', 'calendar']);
    assert.equal(groupOf(r, 'tasks').items.length, 1);
    assert.ok(groupOf(r, 'tasks').total >= 3);
    assert.equal(r.total, r.groups.reduce((n, g) => n + g.total, 0));
    const top = groupOf(r, 'tasks').items[0];
    assert.deepEqual(top.title_marks, [[0, 4]]);
    assert.equal('score' in top, false);
  });

  it('marks the original text even when accents change its length', () => {
    assert.deepEqual(markRanges('Señora Ortiz', queryTerms('senora')), [[0, 6]]);
    assert.deepEqual(markRanges('Spanish and spa', queryTerms('spa spanish')), [[0, 7], [12, 15]]);
    assert.deepEqual(markRanges('Nothing here', ['zzz']), []);
  });

  it('turns short or bad queries away safely', () => {
    assert.equal(search(db, 'a', { clock }).too_short, true);
    assert.equal(search(db, '   ', { clock }).total, 0);
    assert.throws(() => search(db, 'x'.repeat(201), { clock }), /at most 200/);
    assert.throws(() => search(db, 'chem', { clock, limit: 0 }), /limit/);
    assert.throws(() => search(db, 'chem', { clock, limit: 'lots' }), /limit/);
    // Characters with meaning in SQL LIKE or regular expressions are plain text here.
    for (const q of ['%%', '__', '.*', '(chem', '[a]', '\\']) assert.doesNotThrow(() => search(db, q, { clock }), q);
    assert.equal(search(db, '%%', { clock }).total, 0);
  });
});

describe('search in the map of you', () => {
  it('is skipped when no map folder is set up', () => {
    assert.equal(groupOf(search(db, 'energy', { clock }), 'map'), undefined);
  });

  it('finds notes by name and text, without their properties or Markdown marks', () => {
    const folder = path.join(dir, 'Map of you');
    fs.mkdirSync(path.join(folder, 'Work'), { recursive: true });
    fs.writeFileSync(path.join(folder, 'Energy.md'), '---\ndescription: energy secret-property\n---\n# Energy\n- Best focus before noon\n- See [[Work/Focus|focus notes]]\n');
    fs.writeFileSync(path.join(folder, 'Work', 'Focus.md'), 'Fifty minute blocks work best.\n');
    updateSettings(db, { map: { folder } });
    try {
      const byText = groupOf(search(db, 'before noon', { clock }), 'map').items[0];
      assert.equal(byText.path, 'Energy.md');
      assert.equal(byText.title, 'Energy');
      assert.equal(byText.full_path, path.join(folder, 'Energy.md'));
      assert.equal(byText.snippet_label, 'Note');
      assert.doesNotMatch(byText.snippet, /[#[\]]|^-/);
      assert.match(byText.snippet, /Energy\. Best focus before noon/);
      assert.deepEqual(titles(search(db, 'focus', { clock }), 'map'), ['Work/Focus', 'Energy']);
      // Properties are not searched.
      assert.equal(groupOf(search(db, 'secret-property', { clock }), 'map'), undefined);
    } finally {
      updateSettings(db, { map: { folder: '' } });
    }
  });
});

describe('search over HTTP', () => {
  let server;
  let port;

  const get = (urlPath) =>
    new Promise((resolve, reject) => {
      http
        .get({ host: '127.0.0.1', port, path: urlPath, headers: { host: `127.0.0.1:${port}` } }, (res) => {
          let body = '';
          res.on('data', (c) => (body += c));
          res.on('end', () => resolve({ status: res.statusCode, json: JSON.parse(body) }));
        })
        .on('error', reject);
    });

  before(async () => {
    port = await new Promise((resolve, reject) => {
      const s = net.createServer().listen(0, '127.0.0.1', () => {
        const p = s.address().port;
        s.close(() => resolve(p));
      });
      s.on('error', reject);
    });
    server = createServer(db, port);
    await new Promise((resolve) => server.listen(port, '127.0.0.1', resolve));
  });

  after(() => new Promise((resolve) => server.close(resolve)));

  it('answers with grouped results', async () => {
    const r = await get(`/api/search?q=${encodeURIComponent('uber eats')}&limit=3`);
    assert.equal(r.status, 200);
    assert.equal(r.json.groups[0].group, 'money');
    assert.equal(r.json.groups[0].items[0].title, 'UBER EATS');
  });

  it('refuses a bad limit and an overlong query', async () => {
    assert.equal((await get('/api/search?q=chem&limit=abc')).status, 400);
    assert.equal((await get(`/api/search?q=${'y'.repeat(201)}`)).status, 400);
    assert.equal((await get('/api/search?q=c')).json.too_short, true);
  });
});
