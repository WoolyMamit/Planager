// End-to-end: start the real MCP server over stdio, the way Claude Code does.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { addTaskFile } from '../src/core/files.js';
import { openDb } from '../src/db.js';

// A 1x1 PNG.
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'planager-mcp-'));
const dbFile = path.join(dir, 'test.db');
const serverPath = fileURLToPath(new URL('../src/mcp.js', import.meta.url));
let client;

const call = async (name, args = {}) => {
  const res = await client.callTool({ name, arguments: args });
  const text = res.content[0].text;
  return { isError: !!res.isError, text, data: res.isError ? null : JSON.parse(text) };
};

// A day far enough ahead that "now" never matters, on a weekday with availability.
const future = new Date();
future.setDate(future.getDate() + 14);
while (future.getDay() !== 6) future.setDate(future.getDate() + 1); // Saturday
const day = `${future.getFullYear()}-${String(future.getMonth() + 1).padStart(2, '0')}-${String(future.getDate()).padStart(2, '0')}`;

describe('MCP server', () => {
  before(async () => {
    client = new Client({ name: 'test', version: '1.0.0' });
    await client.connect(
      new StdioClientTransport({ command: process.execPath, args: [serverPath], env: { ...process.env, COMPASS_DB: dbFile }, stderr: 'pipe' }),
    );
  });

  after(async () => {
    await client?.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('lists the tools and sends its instructions', async () => {
    const { tools } = await client.listTools();
    const names = tools.map((t) => t.name).sort();
    assert.deepEqual(names, [
      'add_event', 'add_project_checkin', 'add_recurring_event', 'add_transaction', 'append_to_map_note', 'categorize_transactions',
      'create_map_note', 'create_project', 'create_task', 'delete_map_note', 'find_free_slots', 'get_budget_summary',
      'get_estimation_history', 'get_planner_context', 'get_project', 'get_schedule', 'get_spending_history', 'get_task',
      'list_map_notes', 'list_projects', 'list_recurring_events', 'list_tasks', 'list_transactions', 'read_map_notes',
      'read_task_file', 'remove_blocks', 'replace_in_map_note', 'rewrite_map_note', 'schedule_sessions', 'search_map', 'search_planner',
      'set_budget_estimates', 'skip_recurring_occurrence', 'update_block', 'update_budget_profile', 'update_project', 'update_task',
    ]);
    assert.match(client.getInstructions(), /The map of the user is a folder of Markdown notes/);
  });

  it('finds items by name for Claude, without screen-only fields', async () => {
    const t = await call('create_task', { title: 'Call the café about the deposit' });
    const r = await call('search_planner', { query: 'cafe deposit' });
    assert.equal(r.isError, false);
    const hit = r.data.groups.find((g) => g.group === 'tasks').items[0];
    assert.equal(hit.id, t.data.id);
    assert.equal('title_marks' in hit, false);
    const short = await call('search_planner', { query: 'x' });
    assert.equal(short.isError, true);
    assert.match(client.getInstructions(), /search_planner/);
  });

  it('leaves nothing half done when a tool call fails partway', async () => {
    const g = await call('create_project', { title: 'Swim', target_value: 20, unit: 'km' });
    // The add succeeds, then the empty title is refused. A retry must not count the add twice.
    const res = await call('update_project', { project_id: g.data.id, add: 5, title: '' });
    assert.equal(res.isError, true);
    const after = await call('get_project', { id: g.data.id });
    assert.equal(after.data.current_value, 0);
    assert.equal(after.data.title, 'Swim');
  });

  it('runs a planning round trip', async () => {
    const ctx = await call('get_planner_context');
    assert.ok(ctx.data.availability.sat.length > 0);

    const task = await call('create_task', { title: 'Draft blog post', estimate_minutes: 120, due_date: day });
    assert.equal(task.data.needs_scheduling, true);

    const free = await call('find_free_slots', { start_date: day, end_date: day });
    const slot = free.data.days[0].free_slots[0];
    assert.ok(slot.minutes >= 120, 'default Saturday availability has a 3h morning window');

    const bad = await call('schedule_sessions', {
      sessions: [{ task_id: task.data.id, start: `${day}T07:00`, end: `${day}T08:00` }],
    });
    assert.equal(bad.isError, true);
    assert.match(bad.text, /outside availability/);

    const startH = Number(slot.start.slice(11, 13));
    const at = (h, m = '00') => `${day}T${String(h).padStart(2, '0')}:${m}`;
    const good = await call('schedule_sessions', {
      sessions: [
        { task_id: task.data.id, start: at(startH), end: at(startH + 1), notes: 'Outline' },
        { task_id: task.data.id, start: at(startH + 1, '15'), end: at(startH + 2, '15'), notes: 'Draft' },
      ],
    });
    assert.equal(good.isError, false, good.text);
    assert.equal(good.data.created.length, 2);
    const dow = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][new Date(`${day}T12:00`).getDay()];
    assert.ok(good.data.created[0].when.startsWith(`${dow} ${Number(day.slice(8))} `), good.data.created[0].when);

    const updated = await call('update_task', { id: task.data.id, plan: '1. Outline\n2. Draft' });
    assert.equal(updated.data.remaining_minutes, 0);
    assert.equal(updated.data.has_plan, true);

    const rec = await call('add_recurring_event', {
      title: 'Choir', freq: 'weekly', weekdays: ['sat'], start_time: '19:00', end_time: '21:00',
    });
    assert.equal(rec.isError, false, rec.text);
    const sched = await call('get_schedule', { start_date: day, end_date: day });
    assert.equal(sched.data.length, 3);
    assert.equal(sched.data[0].source, 'claude');
    assert.equal(sched.data.at(-1).kind, 'recurring');
    assert.match(sched.data.at(-1).when, /^Sat \d+ \w{3} 19:00-21:00$/);

    const cleared = await call('remove_blocks', { start_date: day, end_date: day });
    assert.equal(cleared.data.removed.length, 2);
  });

  it('logs money and reports a budget', async () => {
    const t = await call('add_transaction', { amount: '18.25', category: 'dining out', description: 'Lunch' });
    assert.equal(t.data.amount_cents, 1825);
    const unknown = await call('add_transaction', { amount: 5, category: 'Coffee' });
    assert.equal(unknown.isError, true);
    await call('update_budget_profile', { location: 'Leeds, UK', monthly_income: 3000 });
    const est = await call('set_budget_estimates', { estimates: [{ category: 'Groceries', amount: 250, note: 'One adult' }] });
    assert.equal(est.isError, false, est.text);
    const s = await call('get_budget_summary');
    assert.equal(s.data.actual.expense_cents, 1825);
    assert.equal(s.data.plan.income_cents, 300000);
    assert.equal(s.data.plan.estimated_cents, 25000);
    assert.equal(s.data.daily, undefined);
  });

  it('reads attached files back to Claude', async () => {
    const task = await call('create_task', { title: 'Review brief', description: 'Read the attached notes' });
    // Attach files the way the app does, through the same data file.
    const db = openDb(dbFile);
    try {
      addTaskFile(db, task.data.id, { name: 'notes.md', data: Buffer.from('# Brief\nShip by Friday'), mime: 'text/markdown' });
      addTaskFile(db, task.data.id, { name: 'dot.png', data: PNG, mime: 'image/png' });
      addTaskFile(db, task.data.id, { name: 'spec.pdf', data: Buffer.from('%PDF-1.4'), mime: 'application/pdf' });
    } finally {
      db.close();
    }
    const full = await call('get_task', { id: task.data.id });
    assert.deepEqual(full.data.files.map((f) => f.readable_as), ['text', 'image', 'pdf']);
    const [md, png, pdf] = full.data.files;
    const text = await client.callTool({ name: 'read_task_file', arguments: { file_id: md.id } });
    assert.match(text.content[0].text, /Ship by Friday/);
    const img = await client.callTool({ name: 'read_task_file', arguments: { file_id: png.id } });
    assert.equal(img.content[1].type, 'image');
    assert.equal(img.content[1].mimeType, 'image/png');
    const doc = await client.callTool({ name: 'read_task_file', arguments: { file_id: pdf.id } });
    assert.match(doc.content[0].text, /Read tool/);
    assert.ok(doc.content[0].text.includes(pdf.path));
  });
  it('keeps the map of the user inside its folder, with every change recorded', async () => {
    let ctx = (await call('get_planner_context')).data;
    assert.deepEqual(ctx.map_of_user, { set_up: false });
    const off = await call('create_map_note', { path: 'Energy.md', content: 'x', reason: 'r' });
    assert.ok(off.isError);
    assert.match(off.text, /not set up/);

    // Only the app chooses the folder. Claude's one settings tool cannot reach it.
    const folder = path.join(dir, 'Vault', 'About me');
    fs.mkdirSync(path.join(dir, 'Vault'));
    fs.writeFileSync(path.join(dir, 'Vault', 'Private.md'), 'mine');
    const app = openDb(dbFile);
    const { updateSettings, getSettings } = await import('../src/core/settings.js');
    updateSettings(app, { map: { folder } });
    await call('update_budget_profile', { location: 'Columbus, OH', map: { folder: dir } });
    assert.equal(getSettings(app).map.folder, folder);

    const made = await call('create_map_note', {
      path: 'Energy', content: '---\ndescription: When the user has energy\n---\n- Stated: slow mornings', reason: 'User said so',
    });
    assert.equal(made.data.path, 'Energy.md');
    const edit = await call('replace_in_map_note', { path: 'Energy.md', old_text: 'slow mornings', new_text: 'nothing hard before 10:00', reason: 'Clarified' });
    assert.ok(!edit.isError, edit.text);
    const escape = await call('create_map_note', { path: '../Private.md', content: 'gone', reason: 'r' });
    assert.ok(escape.isError);
    assert.equal(fs.readFileSync(path.join(dir, 'Vault', 'Private.md'), 'utf8'), 'mine');

    ctx = (await call('get_planner_context')).data;
    assert.deepEqual(ctx.map_of_user.notes, [{ path: 'Energy.md', description: 'When the user has energy' }]);
    const [note] = (await call('read_map_notes', { paths: ['Energy.md'] })).data;
    assert.match(note.content, /nothing hard before 10:00/);
    const stale = await call('rewrite_map_note', { path: 'Energy.md', content: 'new', version: 'nope', reason: 'r' });
    assert.match(stale.text, /changed since you read it/);

    const { listChanges } = await import('../src/core/map.js');
    assert.deepEqual(listChanges(app).map((c) => [c.label, c.reason, c.undoable]), [
      ['Edited Energy.md', 'Clarified', true],
      ['Created Energy.md', 'User said so', false],
    ]);
    app.close();
  });

  it('never shows Claude the address of the Canvas calendar', async () => {
    const app = openDb(dbFile);
    const secret = 'user_Xy12AbCdEfGh34567890';
    app.prepare("INSERT INTO settings (key, value) VALUES ('canvas', ?)").run(JSON.stringify({ address: `https://school.instructure.com/feeds/calendars/${secret}.ics`, host: 'school.instructure.com' }));
    app.close();
    await call('create_task', { title: 'Something to find' });
    const args = { query: 'something', id: 1, file_id: 1, start_date: day, end_date: day, paths: ['Energy.md'] };
    const { tools } = await client.listTools();
    const reading = tools.filter((t) => t.annotations?.readOnlyHint);
    assert.ok(reading.length >= 15);
    for (const t of reading) {
      const answer = await client.callTool({ name: t.name, arguments: Object.fromEntries((t.inputSchema.required ?? []).map((k) => [k, args[k]])) });
      assert.ok(!JSON.stringify(answer).includes(secret), t.name);
    }
  });

  it('keeps a semester from Canvas short', async () => {
    const app = openDb(dbFile);
    const far = new Date();
    far.setDate(far.getDate() + 60);
    const due = `${far.getFullYear()}-${String(far.getMonth() + 1).padStart(2, '0')}-${String(far.getDate()).padStart(2, '0')}`;
    app.prepare("INSERT INTO canvas_courses (id, code, created_at) VALUES ('9', 'MATH 221', '')").run();
    const ids = [due, day].map((date, i) => {
      const id = Number(app.prepare("INSERT INTO tasks (title, description, due_date, created_at) VALUES (?, 'Section 4.1', ?, '')").run(`Homework ${i}`, date).lastInsertRowid);
      app.prepare("INSERT INTO canvas_items (key, course_id, task_id, title, due_date) VALUES (?, '9', ?, ?, ?)").run(`k${i}`, id, `Homework ${i}`, date);
      return id;
    });
    app.close();
    const { data } = await call('list_tasks');
    const [later, soon] = ids.map((id) => data.find((t) => t.id === id));
    assert.deepEqual([later.description, later.needs_scheduling, later.from_canvas], [undefined, false, true], 'due in two months: no text, no time needed yet');
    assert.deepEqual([soon.description, soon.needs_scheduling, soon.your_estimate_minutes], ['Section 4.1', true, undefined]);
    const waiting = (await call('list_tasks', { unscheduled_only: true })).data.map((t) => t.id);
    assert.deepEqual([waiting.includes(ids[0]), waiting.includes(ids[1])], [false, true]);
  });

  it('spends no plan limits on indentation: one record per line', async () => {
    await call('create_task', { title: 'First of two' });
    await call('create_task', { title: 'Second of two' });
    const { text, data } = await call('list_tasks');
    assert.ok(data.length >= 2);
    assert.equal(text.split('\n').length, data.length + 2);
    assert.doesNotMatch((await call('get_planner_context')).text, /\n/);
  });
});
